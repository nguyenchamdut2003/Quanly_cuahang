const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const { spawn } = require('node:child_process');
const mongoosePackage = require('mongoose');

// Never loads .env. This runner owns its random port, replica set, database,
// process and disposable dbpath. No application's database URI is reachable.
const sleep = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));
async function freePort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  const port = server.address().port; await new Promise(resolve => server.close(resolve)); return port;
}

async function main() {
  const tempRoot = path.resolve(os.tmpdir());
  const tempDir = fs.mkdtempSync(path.join(tempRoot, 'fifo-integration-'));
  const port = await freePort(), replicaSet = 'fifoIntegrationTest', database = 'codex_fifo_isolated_test';
  const binary = process.env.MONGOD_BINARY || (process.platform === 'win32' ? 'C:/Program Files/MongoDB/Server/8.2/bin/mongod.exe' : 'mongod');
  const child = spawn(binary, ['--dbpath', tempDir, '--bind_ip', '127.0.0.1', '--port', String(port), '--replSet', replicaSet,
    '--oplogSize', '128', '--logpath', path.join(tempDir, 'mongod.log'), '--quiet'], { windowsHide: true, stdio: 'ignore' });
  let spawnError, admin, passed = 0;
  child.once('error', error => { spawnError = error; });
  const isolated = new mongoosePackage.Mongoose();
  const failures = [];
  try {
    admin = new mongoosePackage.mongo.MongoClient(`mongodb://127.0.0.1:${port}/?directConnection=true`, { serverSelectionTimeoutMS: 15000 });
    await admin.connect(); if (spawnError) throw spawnError;
    await admin.db('admin').command({ replSetInitiate: { _id: replicaSet, members: [{ _id: 0, host: `127.0.0.1:${port}` }] } });
    const deadline = Date.now() + 30000;
    while (!(await admin.db('admin').command({ hello: 1 })).isWritablePrimary) {
      if (Date.now() > deadline) throw new Error('Temporary replica set failed to elect a primary.'); await sleep(100);
    }
    await admin.close(); admin = null;
    // Stock modules import mongoose directly; all modules in this isolated
    // process must use the same instance as the registered models.
    require.cache[require.resolve('mongoose')].exports = isolated;
    const dbPath = require.resolve('../../models/db.model');
    require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: { mongoose: isolated } };
    const guard = require('../../services/warehouseWriteGuard.service');
    isolated.set('strictQuery', true); isolated.plugin(guard.warehouseWriteGuardPlugin);
    const models = require('../../models/kiot.model');
    const fifoModels = require('../../models/fifo.model');
    const stock = require('../../services/kho.service');
    const fifo = require('../../services/fifoSource.service');
    const classification = require('../../services/phanLoaiHang.service');
    const reconciliation = require('../../services/fifoReconciliation.service');
    const stockRequests = require('../../services/stockRequest.service');
    const purchaseService = require('../../services/purchase.service');
    const purchaseGroups = require('../../services/purchaseGroup.service');
    // Purchase payment dependencies register payroll models whose preexisting
    // attendance indexes conflict. Payroll is outside this runner's scope.
    for (const model of Object.values(require('../../models/chamcong.model'))) model.schema.set('autoIndex', false);
    for (const listener of isolated.connection.listeners('open')) {
      if (listener.name === 'migrateBangLuongIndexesAndDefaults') isolated.connection.removeListener('open', listener);
    }
    await isolated.connect(`mongodb://127.0.0.1:${port}/${database}?replicaSet=${replicaSet}`, { serverSelectionTimeoutMS: 10000 });
    await Promise.all(Object.values(isolated.models).map(model => model.init()));
    const store = await models.CuaHang.create({ ma_cua_hang: 'FIFO_TEST', ten_cua_hang: 'FIFO isolated test' });
    const unit = await models.DonViTinh.create({ cua_hang_id: store._id, ma_don_vi: 'FIFO_KG', ten_don_vi: 'kg' });
    const user = new isolated.Types.ObjectId();
    let sequence = 0;
    async function test(name, work) {
      try { await work(); passed++; console.log('PASS ' + name); }
      catch (error) { failures.push({ name, error }); console.error('FAIL ' + name + ': ' + error.stack); }
    }
    async function fresh({ lot = false } = {}) {
      const number = ++sequence;
      const warehouse = await models.Kho.create({ cua_hang_id: store._id, ma_kho: 'FIFO_KHO_' + number, ten_kho: 'FIFO test warehouse' });
      const product = await models.HangHoa.create({ cua_hang_id: store._id, ma_hang: 'FIFO_HH_' + number, ten_hang: 'Cà chua', don_vi_tinh_id: unit._id,
        quan_ly_theo_lo: lot, gia_von: 20, trang_thai: 'active' });
      return { cua_hang_id: store._id, kho_id: warehouse._id, hang_hoa_id: product._id, product, warehouse };
    }
    const params = scope => ({ cua_hang_id: scope.cua_hang_id, kho_id: scope.kho_id, hang_hoa_id: scope.hang_hoa_id });
    async function receive(scope, amount, options = {}) {
      const number = ++sequence, code = 'FIFO_PN_' + number;
      const purchase = await models.PhieuNhap.create({ cua_hang_id: store._id, kho_id: scope.kho_id, ma_phieu_nhap: code, trang_thai: 'completed', ngay_nhap: options.date });
      const line = await models.CTPhieuNhap.create({ phieu_nhap_id: purchase._id, hang_hoa_id: scope.hang_hoa_id, so_luong: amount, don_gia_nhap: options.cost || 20 });
      await stock.congTonKho({ ...params(scope), so_luong: amount, gia_von: options.cost || 20, ten_quy_cach: options.variant || 'Chưa phân loại',
        loai_phieu: 'nhap_hang', ma_phieu: code, fifo_line_id: line._id, fifo_document_id: purchase._id,
        fifo_source: { phieu_nhap_id: purchase._id, ct_phieu_nhap_id: line._id }, ngay: options.date });
      return { purchase, line };
    }
    const summary = (scope, receipt) => fifo.getPurchaseSourceSummary({ ...params(scope), phieu_nhap_id: receipt.purchase._id, ct_phieu_nhap_id: receipt.line._id });
    const issue = (scope, amount, options = {}) => stock.truTonKho({ ...params(scope), so_luong: amount, loai_phieu: 'ban_hang', ma_phieu: 'FIFO_HD_' + (++sequence),
      ten_quy_cach: 'Chưa phân loại', ...options });
    const total = async scope => (await models.TonKho.findOne(params(scope)).lean())?.so_luong || 0;
    const sourceQty = (source, name) => source.quy_cach.find(row => row.ten_quy_cach === name)?.so_luong || 0;
    const classify = (scope, amount, options = {}) => classification.classifyStock({ ...params(scope), lo_hang_id: null,
      nguoi_thuc_hien_id: user, nguon_thao_tac: 'ton_kho', request_key: 'fifo-classify-' + (++sequence),
      nguon: { ten_quy_cach: 'Chưa phân loại' }, dich: [{ ten_quy_cach: 'Nhỏ', so_luong: amount }], ...options });
    async function reserve(scope, owner, amount, lineId = 'line') {
      await isolated.connection.transaction(async session => {
        await stock.lockStockScope({ ...params(scope), session });
        await fifo.syncDocumentReservations({ cua_hang_id: store._id, kho_id: scope.kho_id, owner, session,
          lines: [{ line_id: lineId, hang_hoa_id: scope.hang_hoa_id, ten_quy_cach: 'Chưa phân loại', so_luong: amount }] });
      });
    }
    async function release(scope, owner) {
      await isolated.connection.transaction(async session => {
        await stock.lockStockScope({ ...params(scope), session }); await fifo.releaseDocumentReservations({ owner, session });
      });
    }
    async function reconciled(scope) { const state = await fifo.reconcileScope(params(scope)); assert.equal(state.reconciled, true); return state; }

    await test('PN001 +1000, PN002 +100, sale 10 => PN001 990 and PN002 100; PN context capped', async () => {
      const scope = await fresh(), a = await receive(scope, 1000), b = await receive(scope, 100);
      await issue(scope, 10); assert.equal((await summary(scope, a)).so_luong_con_lai, 990); assert.equal((await summary(scope, b)).so_luong_con_lai, 100);
      const context = await classification.getClassificationContext({ ...params(scope), nguon_thao_tac: 'phieu_nhap', phieu_nhap_id: b.purchase._id, ct_phieu_nhap_id: b.line._id });
      assert.equal(context.source_summary.so_luong_con_lai, 100); assert.equal(context.quy_cach[0].so_luong_kha_dung, 100); assert.equal(await total(scope), 1090);
      await reconciled(scope);
    });
    await test('sale 1050 leaves only 50 on PN002 and rejects classifying 51', async () => {
      const scope = await fresh(), a = await receive(scope, 1000), b = await receive(scope, 100); await issue(scope, 1050);
      assert.equal((await summary(scope, a)).so_luong_con_lai, 0); assert.equal((await summary(scope, b)).so_luong_kha_dung, 50);
      await assert.rejects(classify(scope, 51, { nguon_thao_tac: 'phieu_nhap', phieu_nhap_id: b.purchase._id, ct_phieu_nhap_id: b.line._id }));
      await classify(scope, 50, { nguon_thao_tac: 'phieu_nhap', phieu_nhap_id: b.purchase._id, ct_phieu_nhap_id: b.line._id });
      assert.equal(await total(scope), 50); await reconciled(scope);
    });
    await test('PN classification 60 small +40 large preserves quantity/value; sale follows small sources', async () => {
      const scope = await fresh(), a = await receive(scope, 1000), b = await receive(scope, 100);
      const beforeValue = (await models.TonKhoLoQuyCach.find(params(scope)).lean()).reduce((sum, row) => sum + row.so_luong * row.gia_von, 0);
      await classify(scope, 100, { nguon_thao_tac: 'phieu_nhap', phieu_nhap_id: b.purchase._id, ct_phieu_nhap_id: b.line._id,
        dich: [{ ten_quy_cach: 'Nhỏ', so_luong: 60 }, { ten_quy_cach: 'To', so_luong: 40 }] });
      let remaining = await summary(scope, b); assert.equal(sourceQty(remaining, 'Chưa phân loại'), 0); assert.equal(sourceQty(remaining, 'Nhỏ'), 60); assert.equal(sourceQty(remaining, 'To'), 40);
      const afterValue = (await models.TonKhoLoQuyCach.find(params(scope)).lean()).reduce((sum, row) => sum + row.so_luong * row.gia_von, 0); assert.equal(afterValue, beforeValue);
      await issue(scope, 10, { ten_quy_cach: 'Nhỏ' }); remaining = await summary(scope, b); assert.equal(sourceQty(remaining, 'Nhỏ'), 50); assert.equal((await summary(scope, a)).so_luong_con_lai, 1000);
      assert.equal(await total(scope), 1090); await reconciled(scope);
    });
    await test('warehouse classification crosses sources then PN can classify remaining variant', async () => {
      const scope = await fresh(), a = await receive(scope, 50), b = await receive(scope, 100); await classify(scope, 100);
      assert.equal(sourceQty(await summary(scope, a), 'Nhỏ'), 50); assert.equal(sourceQty(await summary(scope, b), 'Nhỏ'), 50);
      assert.equal(sourceQty(await summary(scope, b), 'Chưa phân loại'), 50);
      await classify(scope, 20, { nguon_thao_tac: 'phieu_nhap', phieu_nhap_id: b.purchase._id, ct_phieu_nhap_id: b.line._id, dich: [{ ten_quy_cach: 'To', so_luong: 20 }] });
      assert.equal(sourceQty(await summary(scope, b), 'Chưa phân loại'), 30); assert.equal(await total(scope), 150); await reconciled(scope);
    });
    await test('source reservations block classification; cancellation releases the exact held source', async () => {
      const scope = await fresh(), a = await receive(scope, 100); await reserve(scope, 'order:reserved', 80);
      assert.equal((await summary(scope, a)).so_luong_dang_giu, 80); assert.equal((await summary(scope, a)).so_luong_kha_dung, 20);
      await assert.rejects(classify(scope, 21)); await classify(scope, 20);
      await release(scope, 'order:reserved'); assert.equal((await summary(scope, a)).so_luong_dang_giu, 0); await reconciled(scope);
    });
    await test('reservation -> partial deliveries consume only delivered quantities and replay only once', async () => {
      const scope = await fresh(), receipt = await receive(scope, 100); await reserve(scope, 'order:partial', 100);
      await issue(scope, 30, { fifo_movement_key: 'delivery:first', fifo_reservation_owner: 'order:partial' });
      await issue(scope, 30, { fifo_movement_key: 'delivery:first', fifo_reservation_owner: 'order:partial' });
      assert.equal(await total(scope), 70); assert.equal((await summary(scope, receipt)).so_luong_dang_giu, 70);
      await issue(scope, 40, { fifo_movement_key: 'delivery:second', fifo_reservation_owner: 'order:partial' });
      assert.equal(await total(scope), 30); assert.equal((await summary(scope, receipt)).so_luong_da_xuat, 70); assert.equal((await summary(scope, receipt)).so_luong_dang_giu, 30);
      await release(scope, 'order:partial'); await reconciled(scope);
    });
    await test('invoice cancellation and sale return restore the original allocations', async () => {
      const scope = await fresh(), a = await receive(scope, 100), b = await receive(scope, 50);
      await issue(scope, 110, { fifo_movement_key: 'sale:restore', fifo_line_id: 'original-sale' });
      await stock.congTonKho({ ...params(scope), so_luong: 105, gia_von: 20, ten_quy_cach: 'Chưa phân loại', loai_phieu: 'huy_hoa_don', ma_phieu: 'CANCEL',
        fifo_movement_key: 'cancel:restore', fifo_restore_key: 'sale:restore', fifo_require_original: true });
      assert.equal((await summary(scope, a)).so_luong_con_lai, 100); assert.equal((await summary(scope, b)).so_luong_con_lai, 45);
      await stock.congTonKho({ ...params(scope), so_luong: 5, gia_von: 20, loai_phieu: 'tra_hang', ma_phieu: 'RETURN', ten_quy_cach: 'Chưa phân loại',
        fifo_movement_key: 'return:restore', fifo_restore_line_id: 'original-sale' });
      assert.equal((await summary(scope, b)).so_luong_con_lai, 50); assert.equal(await total(scope), 150); await reconciled(scope);
    });
    await test('purchase return targets the specified PN rather than another older source', async () => {
      const scope = await fresh(), a = await receive(scope, 1000), b = await receive(scope, 100);
      await issue(scope, 20, { loai_phieu: 'tra_hang_nhap', fifo_source: { phieu_nhap_id: b.purchase._id, ct_phieu_nhap_id: b.line._id } });
      assert.equal((await summary(scope, a)).so_luong_con_lai, 1000); assert.equal((await summary(scope, b)).so_luong_con_lai, 80); await reconciled(scope);
    });
    await test('internal disposal and stock-count adjustments use quantity FIFO and explicit adjustment sources', async () => {
      const scope = await fresh(), receipt = await receive(scope, 100);
      await issue(scope, 10, { loai_phieu: 'xuat_noi_bo' }); await issue(scope, 5, { loai_phieu: 'xuat_huy' });
      await stock.congTonKho({ ...params(scope), so_luong: 7, gia_von: 20, loai_phieu: 'kiem_kho', ma_phieu: 'FIFO_COUNT' });
      assert.equal((await summary(scope, receipt)).so_luong_con_lai, 85); assert.equal(await total(scope), 92);
      assert.equal(await fifoModels.FifoSource.countDocuments({ ...params(scope), source_type: 'adjustment' }), 1); await reconciled(scope);
    });
    await test('old unverified stock permits warehouse classification without claiming a PN', async () => {
      const scope = await fresh(); await models.TonKho.create({ ...params(scope), so_luong: 100 });
      await classify(scope, 60); assert.equal(await total(scope), 100);
      const source = await fifoModels.FifoSource.findOne(params(scope)).lean(); assert.equal(source.verified, false); assert.equal(source.phieu_nhap_id, undefined);
      assert.equal(source.source_type, 'legacy_unverified'); await reconciled(scope);
    });
    await test('different purchase prices retain existing moving cost behavior during quantity allocation', async () => {
      const scope = await fresh(); await receive(scope, 100, { cost: 10 }); await receive(scope, 100, { cost: 30 });
      const before = await models.TonKhoLoQuyCach.findOne(params(scope)).lean(); assert.equal(before.gia_von, 20);
      await issue(scope, 50); const after = await models.TonKhoLoQuyCach.findOne(params(scope)).lean(); assert.equal(after.gia_von, 20);
      assert.equal((await models.HangHoa.findById(scope.hang_hoa_id)).gia_von, scope.product.gia_von); await reconciled(scope);
    });
    await test('two concurrent classification requests cannot overdraw the same source', async () => {
      const scope = await fresh(); await receive(scope, 100);
      const outcomes = await Promise.allSettled([classify(scope, 80), classify(scope, 80)]);
      assert.equal(outcomes.filter(row => row.status === 'fulfilled').length, 1); assert.equal(await total(scope), 100);
      const source = await fifoModels.FifoSource.findOne(params(scope)).lean(); assert.equal(source.variants.find(row => row.ten_quy_cach === 'Nhỏ').so_luong, 80); await reconciled(scope);
    });
    await test('concurrent sale and classification serialize on the same physical/source balance', async () => {
      const scope = await fresh(); await receive(scope, 100);
      const outcomes = await Promise.allSettled([issue(scope, 80), classify(scope, 80)]);
      assert.equal(outcomes.filter(row => row.status === 'fulfilled').length, 1);
      const inventory = await total(scope); assert.ok([20, 100].includes(inventory));
      const unclassified = await models.TonKhoLoQuyCach.findOne({ ...params(scope), ten_quy_cach: 'Chưa phân loại' }).lean(); assert.equal(unclassified.so_luong, 20);
      await reconciled(scope);
    });
    await test('concurrent hold and sale cannot commit allocations beyond the available stock', async () => {
      const scope = await fresh(); const receipt = await receive(scope, 100);
      const outcomes = await Promise.allSettled([reserve(scope, 'concurrent:hold:' + sequence, 80), issue(scope, 80)]);
      assert.equal(outcomes.filter(row => row.status === 'fulfilled').length, 1);
      const result = await summary(scope, receipt); assert.ok(result.so_luong_dang_giu <= result.so_luong_con_lai);
      assert.equal(result.so_luong_kha_dung, 20); await reconciled(scope);
    });
    await test('StockRequest serializes duplicate document requests, rejects changed content and rolls back failed requests', async () => {
      const scope = await fresh(); const receipt = await receive(scope, 100); const key = 'stock-request:' + (++sequence);
      const documentId = String(new isolated.Types.ObjectId());
      async function requested(amount, options = {}) {
        let result;
        await isolated.connection.transaction(async session => {
          const request = { storeId: store._id, operation: 'fifo-integration:document', key: options.key || key, payload: { amount }, session };
          const previous = await stockRequests.beginStockRequest(request);
          if (previous.replay) { result = previous.documentId; return; }
          await issue(scope, amount, { session, fifo_movement_key: 'requested:' + (options.key || key) });
          if (options.fail) throw new Error('Deliberate later document step failure');
          await stockRequests.finishStockRequest({ ...request, documentId, result: { complete: true } }); result = documentId;
        });
        return result;
      }
      const results = await Promise.all([requested(30), requested(30)]); assert.deepEqual(results, [documentId, documentId]);
      assert.equal(await total(scope), 70); await assert.rejects(requested(31), error => error.code === 'STOCK_REQUEST_CONFLICT');
      const failedKey = key + ':failed'; await assert.rejects(requested(10, { key: failedKey, fail: true }));
      assert.equal(await fifoModels.StockRequest.countDocuments({ cua_hang_id: store._id, request_key: failedKey }), 0);
      assert.equal(await fifoModels.FifoMovement.countDocuments({ ...params(scope), movement_key: 'requested:' + failedKey }), 0);
      assert.equal((await summary(scope, receipt)).so_luong_con_lai, 70); await reconciled(scope);
    });
    await test('same classification request is idempotent and rejects changed payload', async () => {
      const scope = await fresh(); await receive(scope, 100); const options = { request_key: 'same-request:' + (++sequence) };
      const first = await classify(scope, 60, options), second = await classify(scope, 60, options);
      assert.equal(String(first._id), String(second._id)); await assert.rejects(classify(scope, 50, options));
      assert.equal((await models.TonKhoLoQuyCach.findOne({ ...params(scope), ten_quy_cach: 'Nhỏ' })).so_luong, 60); await reconciled(scope);
    });
    await test('stock failure rolls back both physical stock and source allocations', async () => {
      const scope = await fresh(); const receipt = await receive(scope, 100);
      await assert.rejects(issue(scope, 101)); assert.equal(await total(scope), 100); assert.equal((await summary(scope, receipt)).so_luong_con_lai, 100);
      assert.equal(await fifoModels.FifoMovement.countDocuments({ ...params(scope), kind: 'issue' }), 0); await reconciled(scope);
    });
    await test('draft and cancelled PN cannot create receipt attribution', async () => {
      for (const status of ['draft', 'cancelled']) {
        const scope = await fresh(); const purchase = await models.PhieuNhap.create({ cua_hang_id: store._id, kho_id: scope.kho_id,
          ma_phieu_nhap: 'INVALID_PN_' + (++sequence), trang_thai: status });
        const line = await models.CTPhieuNhap.create({ phieu_nhap_id: purchase._id, hang_hoa_id: scope.hang_hoa_id, so_luong: 10 });
        await assert.rejects(stock.congTonKho({ ...params(scope), so_luong: 10, loai_phieu: 'nhap_hang', ma_phieu: purchase.ma_phieu_nhap,
          fifo_source: { phieu_nhap_id: purchase._id, ct_phieu_nhap_id: line._id } })); assert.equal(await total(scope), 0);
      }
    });
    await test('backdated document date does not reorder existing allocations', async () => {
      const scope = await fresh(), a = await receive(scope, 100); await issue(scope, 50);
      const b = await receive(scope, 100, { date: new Date('2000-01-01') }); await issue(scope, 60);
      assert.equal((await summary(scope, a)).so_luong_con_lai, 0); assert.equal((await summary(scope, b)).so_luong_con_lai, 90); await reconciled(scope);
    });
    await test('historical dry-run and apply reconstruct provable PN balances without changing stock/cost/history', async () => {
      const scope = await fresh(); const a = await receive(scope, 100), b = await receive(scope, 30); await issue(scope, 15);
      // Simulate a database before FIFO existed while retaining real stock
      // writes and immutable warehouse histories as migration evidence.
      await fifoModels.FifoSource.deleteMany(params(scope)); await fifoModels.FifoMovement.deleteMany(params(scope));
      const stockBefore = await total(scope), productBefore = (await models.HangHoa.findById(scope.hang_hoa_id)).gia_von;
      const historyBefore = await models.LichSuKho.countDocuments(params(scope));
      const plan = await reconciliation.inspectFifoHistory(params(scope)); assert.equal(plan.safe_to_apply, true);
      assert.equal(await fifoModels.FifoSource.countDocuments(params(scope)), 0);
      await reconciliation.applyFifoHistory(params(scope), { expectedDigest: plan.digest });
      assert.equal((await summary(scope, a)).so_luong_con_lai, 85); assert.equal((await summary(scope, b)).so_luong_con_lai, 30);
      assert.equal(await total(scope), stockBefore); assert.equal((await models.HangHoa.findById(scope.hang_hoa_id)).gia_von, productBefore);
      assert.equal(await models.LichSuKho.countDocuments(params(scope)), historyBefore); await reconciled(scope);
    });
    await test('actual purchase create records its line source and duplicate code cannot duplicate stock', async () => {
      const scope = await fresh(); const code = 'ACTUAL_PN_' + (++sequence);
      const data = { cua_hang_id: store._id, kho_id: scope.kho_id, nguoi_tao_id: user, ma_phieu_nhap: code, submitMode: 'completed',
        tinh_vao_cong_no: false, items: [{ hang_hoa_id: scope.hang_hoa_id, so_luong: 100, don_gia_nhap: 10 }] };
      const purchase = await purchaseService.createPurchase(data);
      const line = await models.CTPhieuNhap.findOne({ phieu_nhap_id: purchase._id }).lean();
      const result = await summary(scope, { purchase, line }); assert.equal(result.so_luong_nhap, 100); assert.equal(result.so_luong_con_lai, 100);
      await assert.rejects(purchaseService.createPurchase(data)); assert.equal(await total(scope), 100); await reconciled(scope);
    });
    await test('actual purchase create request key replays concurrently and rejects changed content', async () => {
      const scope = await fresh(); const key = 'purchase-create:' + (++sequence);
      const data = { cua_hang_id: store._id, kho_id: scope.kho_id, nguoi_tao_id: user, submitMode: 'completed',
        stock_request_key: key, tinh_vao_cong_no: false, items: [{ hang_hoa_id: scope.hang_hoa_id, so_luong: 100, don_gia_nhap: 10 }] };
      const results = await Promise.all([purchaseService.createPurchase(data), purchaseService.createPurchase(data)]);
      assert.equal(String(results[0]._id), String(results[1]._id)); assert.equal(await total(scope), 100);
      assert.equal(await models.PhieuNhap.countDocuments({ kho_id: scope.kho_id }), 1); assert.equal(await fifoModels.FifoSource.countDocuments(params(scope)), 1);
      await assert.rejects(purchaseService.createPurchase({ ...data, items: [{ ...data.items[0], so_luong: 90 }] }), error => error.code === 'STOCK_REQUEST_CONFLICT');
      const badKey = key + ':invalid';
      await assert.rejects(purchaseService.createPurchase({ ...data, stock_request_key: badKey,
        items: [{ ...data.items[0], hang_hoa_id: new isolated.Types.ObjectId() }] }));
      assert.equal(await fifoModels.StockRequest.countDocuments({ cua_hang_id: store._id, operation: 'create_purchase', request_key: badKey }), 0);
      assert.equal(await total(scope), 100); await reconciled(scope);
    });
    await test('actual draft completion creates source once and cancellation reverses its original receipt', async () => {
      const scope = await fresh(); const purchase = await purchaseService.createPurchase({ cua_hang_id: store._id, kho_id: scope.kho_id,
        nguoi_tao_id: user, submitMode: 'draft', tinh_vao_cong_no: false,
        items: [{ hang_hoa_id: scope.hang_hoa_id, so_luong: 25, don_gia_nhap: 12 }] });
      assert.equal(await total(scope), 0); assert.equal(await fifoModels.FifoSource.countDocuments(params(scope)), 0);
      await purchaseService.completePurchase(purchase._id, store._id, user, { tinh_vao_cong_no: false });
      await purchaseService.completePurchase(purchase._id, store._id, user, { tinh_vao_cong_no: false }); assert.equal(await total(scope), 25);
      await purchaseService.cancelPurchase(purchase._id, store._id, user); assert.equal(await total(scope), 0);
      const source = await fifoModels.FifoSource.findOne(params(scope)).lean(); assert.equal(source.variants[0].so_luong, 0);
      assert.equal((await models.PhieuNhap.findById(purchase._id)).trang_thai, 'cancelled'); await reconciled(scope);
    });
    await test('actual GPN summary creation/cancellation never creates or removes physical/FIFO quantities', async () => {
      const scope = await fresh(); const supplier = await models.NhaCungCap.create({ cua_hang_id: store._id, ma_ncc: 'FIFO_NCC_' + (++sequence), ten_ncc: 'FIFO NCC' });
      const receipts = [];
      for (const amount of [100, 50]) receipts.push(await purchaseService.createPurchase({ cua_hang_id: store._id, kho_id: scope.kho_id,
        nha_cung_cap_id: supplier._id, nguoi_tao_id: user, submitMode: 'completed', tinh_vao_cong_no: false,
        items: [{ hang_hoa_id: scope.hang_hoa_id, so_luong: amount, don_gia_nhap: 10 }] }));
      const count = await fifoModels.FifoSource.countDocuments(params(scope));
      const group = await purchaseGroups.createPurchaseGroup({ sourceIds: receipts.map(row => row._id), storeId: store._id, userId: user });
      assert.equal(await total(scope), 150); assert.equal(await fifoModels.FifoSource.countDocuments(params(scope)), count);
      await purchaseGroups.cancelPurchaseGroup({ groupId: group._id, storeId: store._id, userId: user });
      assert.equal(await total(scope), 150); assert.equal(await fifoModels.FifoSource.countDocuments(params(scope)), count); await reconciled(scope);
    });
    await test('lot-managed stock keeps existing lot behavior and receives no no-lot FIFO attribution', async () => {
      const scope = await fresh({ lot: true }); const lot = await models.LoHang.create({ ...params(scope), ma_lo: 'FIFO_LO_' + (++sequence),
        ngay_nhap: new Date(), so_luong_con_lai: 0, gia_von: 10, trang_thai: 'active' });
      await stock.congTonKho({ ...params(scope), lo_hang_id: lot._id, so_luong: 100, gia_von: 10, loai_phieu: 'nhap_hang', ma_phieu: 'LOT_IMPORT' });
      await stock.truTonKho({ ...params(scope), lo_hang_id: lot._id, so_luong: 25, loai_phieu: 'ban_hang', ma_phieu: 'LOT_SALE' });
      assert.equal(await total(scope), 75); assert.equal((await models.LoHang.findById(lot._id)).so_luong_con_lai, 75);
      assert.equal(await fifoModels.FifoSource.countDocuments(params(scope)), 0);
    });
    await test('historical apply initializes real outstanding order reservations in the same transaction', async () => {
      const scope = await fresh(); const receipt = await receive(scope, 100);
      const order = await models.DonHang.create({ cua_hang_id: store._id, kho_id: scope.kho_id, ma_don_hang: 'HIST_DH_' + (++sequence), trang_thai: 'draft' });
      await models.CTDonHang.create({ don_hang_id: order._id, hang_hoa_id: scope.hang_hoa_id, so_luong: 80, so_luong_dat: 80,
        so_luong_con_thieu: 80, ten_quy_cach: 'Chưa phân loại' });
      await fifoModels.FifoSource.deleteMany(params(scope)); await fifoModels.FifoMovement.deleteMany(params(scope));
      const plan = await reconciliation.inspectFifoHistory(params(scope)); assert.equal(plan.safe_to_apply, true);
      await reconciliation.applyFifoHistory(params(scope), { expectedDigest: plan.digest });
      const result = await summary(scope, receipt); assert.equal(result.so_luong_dang_giu, 80); assert.equal(result.so_luong_kha_dung, 20);
      assert.equal(await total(scope), 100); await reconciled(scope);
    });
    await test('existing FIFO report is read-only and detects a deliberate physical/source discrepancy', async () => {
      const scope = await fresh(); await receive(scope, 100);
      const before = JSON.stringify(await fifoModels.FifoSource.find(params(scope)).lean());
      let report = await reconciliation.inspectExistingFifo(params(scope)); assert.equal(report.initialized, true); assert.equal(report.reconciled, true);
      assert.equal(report.source_count, 1); assert.equal(report.movement_count, 1);
      await models.TonKho.collection.updateOne({ kho_id: scope.kho_id, hang_hoa_id: scope.hang_hoa_id }, { $inc: { so_luong: 1 } });
      report = await reconciliation.inspectExistingFifo(params(scope)); assert.equal(report.reconciled, false);
      assert.equal(JSON.stringify(await fifoModels.FifoSource.find(params(scope)).lean()), before);
      await models.TonKho.collection.updateOne({ kho_id: scope.kho_id, hang_hoa_id: scope.hang_hoa_id }, { $inc: { so_luong: -1 } });
      await fifoModels.FifoSource.collection.updateOne(params(scope), { $set: { 'variants.0.so_luong_dang_giu': 1 } });
      report = await reconciliation.inspectExistingFifo(params(scope)); assert.equal(report.reconciled, false); assert.equal(report.reservation_differences.length, 1);
    });
    await test('historical apply rejects stale digest or impossible holds without writing partial sources', async () => {
      const scope = await fresh(); await receive(scope, 100);
      await fifoModels.FifoSource.deleteMany(params(scope)); await fifoModels.FifoMovement.deleteMany(params(scope));
      await assert.rejects(reconciliation.applyFifoHistory(params(scope), { expectedDigest: 'wrong-digest' }));
      assert.equal(await fifoModels.FifoSource.countDocuments(params(scope)), 0);
      const order = await models.DonHang.create({ cua_hang_id: store._id, kho_id: scope.kho_id, ma_don_hang: 'IMPOSSIBLE_HOLD_' + (++sequence), trang_thai: 'draft' });
      await models.CTDonHang.create({ don_hang_id: order._id, hang_hoa_id: scope.hang_hoa_id, so_luong: 120, so_luong_dat: 120,
        so_luong_con_thieu: 120, ten_quy_cach: 'Chưa phân loại' });
      const plan = await reconciliation.inspectFifoHistory(params(scope)); assert.equal(plan.safe_to_apply, false);
      assert.ok(plan.issues.some(issue => issue.code === 'FIFO_RESERVATION_RECONCILIATION_REQUIRED'));
      await assert.rejects(reconciliation.applyFifoHistory(params(scope), { expectedDigest: plan.digest }));
      assert.equal(await fifoModels.FifoSource.countDocuments(params(scope)), 0); assert.equal(await total(scope), 100);
    });
    await require('./sales-integration-cases')({ test, fresh, receive, params, models, fifoModels, stock, fifo, classification, isolated, store, summary, total, issue, classify, reconciled });
    await require('./non-sales-integration-cases')({ test, models, fresh, receive, summary, total, reconciled, user, store });
    assert.equal(isolated.connection.name, database); assert.equal(isolated.connection.port, port);
    console.log(`RESULT: ${passed} FIFO integration checks passed; ${failures.length} failed. Temporary replica set only.`);
    if (failures.length) throw new Error(failures.map(row => row.name).join('; '));
  } finally {
    if (admin) await admin.close().catch(() => {}); await isolated.disconnect().catch(() => {});
    if (child.exitCode === null && !spawnError) { child.kill(); await Promise.race([new Promise(resolve => child.once('exit', resolve)), sleep(5000)]); }
    const resolved = path.resolve(tempDir);
    if (path.dirname(resolved) !== tempRoot || !path.basename(resolved).startsWith('fifo-integration-')) throw new Error('Refusing unsafe temporary-directory cleanup.');
    fs.rmSync(resolved, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
