const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const { spawn } = require('node:child_process');
const crypto = require('node:crypto');
const mongoose = require('mongoose');
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

// Own replica set only: never load dotenv, db.model.js, or the application's URI.
async function main() {
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'container-return-test-'));
  const server = net.createServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  await new Promise(resolve => server.close(resolve));
  const child = spawn(process.env.MONGOD_BINARY || 'C:/Program Files/MongoDB/Server/8.2/bin/mongod.exe', [
    '--dbpath', temporary, '--bind_ip', '127.0.0.1', '--port', String(port), '--replSet', 'containerReturnTest',
    '--oplogSize', '128', '--logpath', path.join(temporary, 'mongo.log'), '--quiet'
  ], { windowsHide: true, stdio: 'ignore' });
  let childError; child.on('error', e => { childError = e; });
  let admin;
  try {
    admin = new mongoose.mongo.MongoClient(`mongodb://127.0.0.1:${port}/?directConnection=true`, { serverSelectionTimeoutMS: 15000 });
    await admin.connect(); if (childError) throw childError;
    await admin.db('admin').command({ replSetInitiate: { _id: 'containerReturnTest', members: [{ _id: 0, host: '127.0.0.1:' + port }] } });
    while (!(await admin.db('admin').command({ hello: 1 })).isWritablePrimary) await sleep(100);
    const dbPath = require.resolve('../../models/db.model');
    require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: { mongoose } };
    mongoose.set('strictQuery', true);
    mongoose.plugin(require('../../services/warehouseWriteGuard.service').warehouseWriteGuardPlugin);
    const m = require('../../models/kiot.model');
    const svc = require('../../services/vatChuaIndependentReturn.service');
    const imports = require('../../services/vatChuaImport.service');
    const exports = require('../../services/vatChuaExport.service');
    const detail = require('../../services/vatChuaDetail.service');
    // Avoid unrelated payroll startup migrations in the ephemeral test database.
    for (const listener of mongoose.connection.listeners('open')) if (listener.name === 'migrateBangLuongIndexesAndDefaults') mongoose.connection.removeListener('open', listener);
    await mongoose.connect(`mongodb://127.0.0.1:${port}/container_return_test?replicaSet=containerReturnTest`);
    await Promise.all([m.NhapVatChua, m.XuatVatChua, m.VatChua, m.PhieuThuChi, m.SoQuy].map(Model => Model.init()));
    const store = await m.CuaHang.create({ ma_cua_hang: 'RET_TEST', ten_cua_hang: 'Test', trang_thai: 'active' });
    const warehouse = await m.Kho.create({ cua_hang_id: store._id, ma_kho: 'RET_KHO', ten_kho: 'Test' });
    const customer = await m.KhachHang.create({ cua_hang_id: store._id, ma_khach_hang: 'RET_KH', ten_khach_hang: 'Test customer', trang_thai: 'active' });
    const supplier = await m.NhaCungCap.create({ cua_hang_id: store._id, ma_ncc: 'RET_NCC', ten_ncc: 'Test supplier', trang_thai: 'active' });
    const book = await m.SoQuy.create({ ten_so_quy: 'Test cash', loai_so_quy: 'tien_mat', trang_thai: 'active' });
    let sequence = 0, passed = 0;
    async function test(name, work) { await work(); passed++; console.log('PASS ' + name); }
    async function fixture(direction = 'customer', quantity = 10) {
      const vc = await m.VatChua.create({ cua_hang_id: store._id, ma_vat_chua: 'VC_' + (++sequence), ten_vat_chua: 'Crate', so_luong_ton: direction === 'supplier' ? quantity : 0 });
      const Source = direction === 'supplier' ? m.NhapVatChua : m.XuatVatChua;
      const field = direction === 'supplier' ? 'ma_nhap_vat_chua' : 'ma_xuat_vat_chua';
      const source = await Source.create({ [field]: 'SRC_' + sequence, cua_hang_id: store._id, kho_id: warehouse._id,
        ...(direction === 'supplier' ? { loai_nhap: 'mua_moi' } : { loai_xuat: 'ban_hang' }), source_type: 'manual',
        doi_tuong_type: direction === 'supplier' ? 'nha_cung_cap' : 'khach_hang', doi_tuong_id: direction === 'supplier' ? supplier._id : customer._id,
        items: [{ vat_chua_id: vc._id, ten_vat_chua: 'Crate', so_luong: quantity, gia_von: 20, thanh_tien: quantity * 20 }], tong_so_luong: quantity, tong_tien: quantity * 20 });
      const options = { direction, partyId: String(direction === 'supplier' ? supplier._id : customer._id), storeId: String(store._id), kho_id: String(warehouse._id) };
      const data = n => ({ ...options, request_key: crypto.randomUUID(), allocations: [{ movement_id: String(source._id), vat_chua_id: String(vc._id), so_luong: n }] });
      return { vc, source, data, options, Source };
    }
    for (const direction of ['customer', 'supplier']) {
      await test(direction + ': partial, repeated, full, over-return; cash defaults OFF', async () => {
        const f = await fixture(direction), cashBefore = await m.PhieuThuChi.countDocuments();
        for (const quantity of [4, 3, 3]) await svc.createReturn(f.data(quantity));
        const result = await svc.loadBalances(f.options), row = result.rows.find(r => r.movement_id === String(f.source._id));
        assert.equal(row.remaining, 0); assert.equal(row.returned, 10); assert.equal(row.history.length, 3);
        await assert.rejects(svc.createReturn(f.data(1)));
        assert.equal((await m.VatChua.findById(f.vc._id)).so_luong_ton, direction === 'customer' ? 10 : 0);
        assert.equal(await m.PhieuThuChi.countDocuments(), cashBefore);
      });
      await test(direction + ': one document allocates several sources without FIFO', async () => {
        const f = await fixture(direction), second = await f.Source.create({ ...f.source.toObject(), _id: new mongoose.Types.ObjectId(),
          [direction === 'supplier' ? 'ma_nhap_vat_chua' : 'ma_xuat_vat_chua']: 'SRC_2_' + sequence,
          items: [{ ...f.source.items[0].toObject(), so_luong: 5 }], tong_so_luong: 5 });
        if (direction === 'supplier') await m.VatChua.updateOne({ _id: f.vc._id }, { $inc: { so_luong_ton: 5 } });
        const payload = f.data(10); payload.allocations.push({ movement_id: String(second._id), vat_chua_id: String(f.vc._id), so_luong: 2 });
        const doc = await svc.createReturn(payload); assert.equal(doc.return_allocations.length, 2); assert.equal(doc.tong_so_luong, 12);
        const { rows } = await svc.loadBalances(f.options); assert.equal(rows.find(r => r.movement_id === String(second._id)).remaining, 3);
        await assert.rejects(svc.createReturn(f.data(1)));
      });
      await test(direction + ': concurrent returns cannot exceed one source', async () => {
        const f = await fixture(direction);
        const results = await Promise.allSettled([svc.createReturn(f.data(7)), svc.createReturn(f.data(7))]);
        assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
        assert.equal((await svc.loadBalances(f.options)).rows.find(r => r.movement_id === String(f.source._id)).remaining, 3);
      });
      await test(direction + ': duplicate request and immutable request contents', async () => {
        const f = await fixture(direction), payload = f.data(4);
        const results = await Promise.all([svc.createReturn(payload), svc.createReturn(payload)]);
        assert.equal(String(results[0]._id), String(results[1]._id));
        payload.allocations[0].so_luong = 3; await assert.rejects(svc.createReturn(payload));
      });
      await test(direction + ': cancellation restores quantity and keeps trace', async () => {
        const f = await fixture(direction), doc = await svc.createReturn(f.data(4));
        await assert.rejects(svc.assertSourceUnreturned(f.source, direction === 'supplier' ? 'nhap' : 'xuat'));
        await svc.cancelReturn({ ...f.options, id: doc._id, reason: 'Test cancel' });
        await svc.cancelReturn({ ...f.options, id: doc._id, reason: 'Retry' });
        const cancelled = await (direction === 'supplier' ? m.XuatVatChua : m.NhapVatChua).findById(doc._id);
        assert.equal(cancelled.trang_thai, 'cancelled'); assert.equal(cancelled.return_allocations.length, 1);
        assert.equal((await svc.loadBalances(f.options)).rows.find(r => r.movement_id === String(f.source._id)).remaining, 10);
      });
      await test(direction + ': actual refund, payment linking, accounting and cancellation', async () => {
        const f = await fixture(direction), payload = { ...f.data(4), don_gia: 100, ghi_nhan_thu_chi: true, xac_nhan_doi_chieu: true,
          payment: { tien_mat: 150, so_quy_tien_mat_id: String(book._id) } };
        const doc = await svc.createReturn(payload), receipt = await m.PhieuThuChi.findById(doc.phieu_thu_chi_id);
        assert.equal(receipt.gia_tri, 150); assert.equal(receipt.loai_phieu, direction === 'supplier' ? 'thu' : 'chi'); assert.equal(receipt.hach_toan, false);
        const context = await detail.loadVatChuaDetailContext(f.vc._id, store._id);
        assert(context.documents.some(d => String(d._id) === String(doc._id) && d.thuc_thu_chi === 150));
        await svc.cancelReturn({ ...f.options, id: doc._id, reason: 'Refund reversal' });
        assert.equal((await m.PhieuThuChi.findById(receipt._id)).trang_thai, 'cancelled');
      });
      await test(direction + ': failed cash validation rolls back stock, document and source reservation', async () => {
        const f = await fixture(direction), before = (await m.VatChua.findById(f.vc._id)).so_luong_ton;
        const payload = { ...f.data(4), don_gia: 100, ghi_nhan_thu_chi: true, xac_nhan_doi_chieu: true, payment: { tien_mat: 50, so_quy_tien_mat_id: String(new mongoose.Types.ObjectId()) } };
        await assert.rejects(svc.createReturn(payload));
        assert.equal((await m.VatChua.findById(f.vc._id)).so_luong_ton, before);
        assert.equal(await (direction === 'supplier' ? m.XuatVatChua : m.NhapVatChua).countDocuments({ return_request_key: payload.request_key }), 0);
        assert.equal((await svc.loadBalances(f.options)).rows.find(r => r.movement_id === String(f.source._id)).remaining, 10);
      });
    }
    await test('cross-party, cross-store, cross-warehouse, duplicate allocation and invalid quantities blocked', async () => {
      const f = await fixture();
      for (const change of [{ partyId: String(supplier._id) }, { storeId: String(new mongoose.Types.ObjectId()) }, { kho_id: String(new mongoose.Types.ObjectId()) }]) await assert.rejects(svc.createReturn({ ...f.data(4), ...change }));
      for (const n of [-1, 0, 1.5, NaN, Infinity]) await assert.rejects(svc.createReturn(f.data(n)));
      const duplicate = f.data(4); duplicate.allocations.push(duplicate.allocations[0]); await assert.rejects(svc.createReturn(duplicate));
    });
    await test('legacy merchandise return reduces source balance; ambiguous history blocks returns', async () => {
      const f = await fixture('supplier');
      const root = new mongoose.Types.ObjectId();
      await m.PhieuNhap.collection.insertOne({ _id: root, cua_hang_id: store._id, kho_id: warehouse._id, trang_thai: 'completed', nha_cung_cap_id: supplier._id });
      await m.NhapVatChua.updateOne({ _id: f.source._id }, { $set: { source_type: 'phieu_nhap', source_id: root } });
      const returnRoot = new mongoose.Types.ObjectId();
      await m.PhieuTraHangNhap.collection.insertOne({ _id: returnRoot, cua_hang_id: store._id, phieu_nhap_id: root, trang_thai: 'completed' });
      await m.XuatVatChua.create({ ma_xuat_vat_chua: 'LEGACY_RET', source_type: 'phieu_tra_hang_nhap', source_id: returnRoot,
        cua_hang_id: store._id, doi_tuong_type: 'nha_cung_cap', doi_tuong_id: supplier._id, loai_xuat: 'tra_hang_nhap', items: [{ vat_chua_id: f.vc._id, so_luong: 4 }] });
      assert.equal((await svc.loadBalances(f.options)).rows.find(r => r.movement_id === String(f.source._id)).remaining, 6);
      await assert.rejects(svc.createReturn(f.data(7)));
      await m.NhapVatChua.create({ ...f.source.toObject(), _id: new mongoose.Types.ObjectId(), ma_nhap_vat_chua: 'AMBIG_SRC', source_type: 'phieu_nhap', source_id: root });
      assert.equal((await svc.loadBalances(f.options)).rows.find(r => r.movement_id === String(f.source._id)).reconciled, false);
      await assert.rejects(svc.createReturn(f.data(1)));
    });
    await test('order plans do not count; invoice adopts actual delivery without duplicate stock movement', async () => {
      const f = await fixture(), order = new mongoose.Types.ObjectId(), invoice = new mongoose.Types.ObjectId();
      await m.DonHang.collection.insertOne({ _id: order, cua_hang_id: store._id, kho_id: warehouse._id, khach_hang_id: customer._id, trang_thai: 'confirmed', vat_chua_config: { vat_chua_so_luong: 20 } });
      await m.HoaDonBanHang.collection.insertOne({ _id: invoice, ma_hoa_don: 'HD_' + invoice, don_hang_id: order, cua_hang_id: store._id, kho_id: warehouse._id, khach_hang_id: customer._id, trang_thai: 'completed' });
      await m.XuatVatChua.updateOne({ _id: f.source._id }, { $set: { source_type: 'don_hang', source_id: order, don_hang_id: order } });
      await assert.rejects(svc.createReturn(f.data(11)));
      const before = (await m.VatChua.findById(f.vc._id)).so_luong_ton;
      const doc = await exports.exportVatChuaWithInvoice({ _id: invoice, don_hang_id: order, cua_hang_id: store._id, khach_hang_id: customer._id }, { vat_chua_id: String(f.vc._id), vat_chua_so_luong: 10 });
      assert.equal(String(doc._id), String(f.source._id));
      assert.equal((await m.VatChua.findById(f.vc._id)).so_luong_ton, before);
      await svc.createReturn(f.data(4));
      await assert.rejects(exports.cancelXuatVatChuaBySource(store._id, 'don_hang', order));
      assert.equal((await svc.loadBalances(f.options)).rows.find(r => r.movement_id === String(f.source._id)).remaining, 6);
    });
    await test('backend rejects unauthenticated, unauthorized and history writes', async () => {
      const controller = require('../../controllers/vatChuaIndependentReturn.controller');
      for (const user of [null, { trang_thai: 'active', vai_tro: 'staff' }]) {
        let status;
        const res = { status(s) { status = s; return this; }, json() {} };
        await controller.create({ user, isAuthenticated: () => !!user, body: {}, session: { cua_hang_id: store._id } }, res);
        assert([401, 403].includes(status));
      }
      let status;
      await controller.create({ user: { trang_thai: 'active', vai_tro: 'super_admin' }, isAuthenticated: () => true, body: {},
        session: { cua_hang_id: store._id }, storeHistory: true }, { status(s) { status = s; return this; }, json() {} });
      assert.equal(status, 403);
    });
    await test('merchandise return services and independent returns share the same source allowance', async () => {
      for (const direction of ['customer', 'supplier']) {
        const f = await fixture(direction), root = new mongoose.Types.ObjectId(), ret = new mongoose.Types.ObjectId();
        const SourceRoot = direction === 'customer' ? m.HoaDonBanHang : m.PhieuNhap;
        await SourceRoot.collection.insertOne({ _id: root, ma_hoa_don: 'HD_' + root, ma_phieu_nhap: 'PN_' + root, cua_hang_id: store._id, kho_id: warehouse._id, trang_thai: 'completed',
          ...(direction === 'customer' ? { khach_hang_id: customer._id } : { nha_cung_cap_id: supplier._id }) });
        await f.Source.updateOne({ _id: f.source._id }, { $set: { source_type: direction === 'customer' ? 'hoa_don' : 'phieu_nhap', source_id: root,
          ...(direction === 'customer' ? { hoa_don_id: root } : {}) } });
        const ReturnRoot = direction === 'customer' ? m.PhieuTraHang : m.PhieuTraHangNhap;
        const rootData = { _id: ret, ma_phieu_tra: 'TH_' + ret, ma_phieu_tra_nhap: 'THN_' + ret, cua_hang_id: store._id, trang_thai: 'completed',
          ...(direction === 'customer' ? { hoa_don_id: root, khach_hang_id: customer._id } : { phieu_nhap_id: root, nha_cung_cap_id: supplier._id }) };
        await ReturnRoot.collection.insertOne(rootData);
        const apply = direction === 'customer' ? imports.importVatChuaWithSalesReturn : exports.exportVatChuaWithPurchaseReturn;
        const returned = await apply(rootData, { vat_chua_id: String(f.vc._id), vat_chua_so_luong: 4 });
        assert.equal(String(returned.return_allocations[0].movement_id), String(f.source._id));
        await assert.rejects(svc.createReturn(f.data(7)));
        await svc.createReturn(f.data(6));
        await assert.rejects(apply(rootData, { vat_chua_id: String(f.vc._id), vat_chua_so_luong: 5 }));
        assert.equal((await svc.loadBalances(f.options)).rows.find(r => r.movement_id === String(f.source._id)).remaining, 0);
      }
    });
    await test('manual source edit/cancel and root state changes are blocked after independent returns', async () => {
      const f = await fixture(); await svc.createReturn(f.data(4));
      await assert.rejects(exports.cancelManualXuatVatChua(f.source._id, store._id));
      const g = await fixture('supplier'); await svc.createReturn(g.data(4));
      await assert.rejects(require('../../services/vatChuaImportEdit.service').updateNhapVatChuaImport(g.source._id,
        { nha_cung_cap_id: String(supplier._id), so_luong: 5, gia_von: 20 }, store._id));
      const invoice = new mongoose.Types.ObjectId();
      await m.HoaDonBanHang.collection.insertOne({ _id: invoice, ma_hoa_don: 'HD_' + invoice, cua_hang_id: store._id, kho_id: warehouse._id, trang_thai: 'completed' });
      await m.XuatVatChua.updateOne({ _id: f.source._id }, { $set: { source_type: 'hoa_don', source_id: invoice, hoa_don_id: invoice } });
      await assert.rejects(svc.assertRootUnreturned({ storeId: store._id, sourceType: 'hoa_don', sourceId: invoice }));
    });
    await test('cancelling received containers cannot make stock negative', async () => {
      const f = await fixture(), doc = await svc.createReturn(f.data(4));
      await m.VatChua.updateOne({ _id: f.vc._id }, { $set: { so_luong_ton: 0 } });
      await assert.rejects(svc.cancelReturn({ ...f.options, id: doc._id, reason: 'Insufficient stock' }));
      assert.equal((await m.NhapVatChua.findById(doc._id)).trang_thai, 'active');
    });
    await test('refund budget includes prior refunds against recorded original payment', async () => {
      const f = await fixture(), field = 'xuat_vat_chua_id';
      await m.PhieuThuChi.create({ ma_phieu: 'ORIGINAL_DEPOSIT', loai_phieu: 'thu', gia_tri: 100, cua_hang_id: store._id,
        [field]: f.source._id, trang_thai: 'paid', hach_toan: false });
      const payload = n => ({ ...f.data(4), don_gia: 100, ghi_nhan_thu_chi: true, xac_nhan_doi_chieu: true,
        payment: { tien_mat: n, so_quy_tien_mat_id: String(book._id) } });
      await svc.createReturn(payload(100));
      await assert.rejects(svc.createReturn(payload(1)), /khoản đã thanh toán/);
    });
    await test('manual container payable is reduced and restored without changing goods debt', async () => {
      const f = await fixture('supplier');
      await m.CongNoNhaCungCap.create({ cua_hang_id: store._id, nha_cung_cap_id: supplier._id, nhap_vat_chua_id: f.source._id, loai: 'tang_no', so_tien: 200 });
      const before = Number((await m.NhaCungCap.findById(supplier._id)).tong_no || 0);
      const doc = await svc.createReturn(f.data(4));
      assert.equal((await m.NhaCungCap.findById(supplier._id)).tong_no, before - 80);
      await svc.cancelReturn({ ...f.options, id: doc._id, reason: 'Test payable reversal' });
      assert.equal((await m.NhaCungCap.findById(supplier._id)).tong_no, before);
    });
    await test('changed EJS templates compile and standalone return detail renders source links', async () => {
      const ejs = require('ejs');
      assert.equal(fs.readFileSync('views/partials/header.ejs', 'utf8').split('/javascripts/vat-chua-independent-return.js').length - 1, 1);
      for (const file of ['views/vat-chua/index.ejs', 'views/vat-chua/_document-modal.ejs', 'views/partials/header.ejs', 'views/nhap-hang/_purchase-detail.ejs',
        'views/don-hang/index.ejs', 'views/don-hang/hoa-don.ejs', 'views/khach-hang/partials/_tab-vat-chua.ejs', 'views/nha-cung-cap/partials/_tab-vat-chua.ejs']) {
        ejs.compile(fs.readFileSync(file, 'utf8'), { filename: path.resolve(file) });
      }
      const f = await fixture(), doc = await svc.createReturn(f.data(4));
      const data = await detail.loadVatChuaDocumentDetail('nhap', doc._id, store._id);
      const html = ejs.render(fs.readFileSync('views/vat-chua/_document-modal.ejs', 'utf8'), { ...data, formatDate: String });
      assert(html.includes(String(f.source._id))); assert(html.includes('Phân bổ vào chứng từ nguồn'));
    });
    await test('browser form validates per-source quantity and saves through real API with cash OFF', async () => {
      const express = require('express'), puppeteer = require('puppeteer');
      const f = await fixture();
      const app = express(); app.use(express.json());
      app.use((req, res, next) => { req.user = { _id: new mongoose.Types.ObjectId(), trang_thai: 'active', vai_tro: 'admin' }; req.session = { cua_hang_id: store._id }; req.isAuthenticated = () => true; next(); });
      const controller = require('../../controllers/vatChuaIndependentReturn.controller');
      app.get('/vat-chua/api/returns/context', controller.context); app.get('/vat-chua/api/returns/balances', controller.balances); app.post('/vat-chua/api/returns', controller.create);
      app.use(express.static(path.resolve('public')));
      app.get('/ui', (req, res) => res.send(`<!DOCTYPE html><html><head><meta charset="utf-8"><link rel="stylesheet" href="/stylesheets/style.css"></head><body>
        <button data-vc-independent-return data-direction="customer" data-party-id="${customer._id}">Receive returns</button>
        <div data-vc-return-panel data-direction="customer" data-party-id="${customer._id}"></div>
        <script src="/javascripts/vat-chua-independent-return.js" defer></script></body></html>`));
      const server = await new Promise(resolve => { const server = app.listen(0, '127.0.0.1', () => resolve(server)); });
      let browser;
      try {
        browser = await puppeteer.launch({ headless: true, timeout: 15000 });
        const page = await browser.newPage(); const errors = []; page.on('pageerror', e => errors.push(e.message));
        await page.goto('http://127.0.0.1:' + server.address().port + '/ui');
        await page.waitForSelector('[data-vc-return-panel] table', { timeout: 10000 });
        await page.click('body > button');
        await page.waitForFunction(() => document.querySelector('#vcIndependentForm [data-allocation]'));
        assert.equal(await page.$eval('[name="cashEnabled"]', e => e.checked), false);
        assert.equal(await page.$eval('[data-cash-fields]', e => e.hidden), true);
        const rowIndex = await page.evaluate(sourceId => [...document.querySelectorAll('#vcIndependentForm tbody tr')].findIndex(r => r.textContent.includes(sourceId)), f.source.ma_xuat_vat_chua);
        assert(rowIndex >= 0);
        const selector = '#vcIndependentForm [data-allocation="' + rowIndex + '"]';
        await page.$eval(selector, e => { e.value = '11'; e.dispatchEvent(new Event('input', { bubbles: true })); });
        assert.equal(await page.$eval(selector, e => e.checkValidity()), false);
        await page.$eval(selector, e => { e.value = '4'; e.dispatchEvent(new Event('input', { bubbles: true })); });
        assert.equal(await page.$eval(selector, e => e.checkValidity()), true);
        const before = await m.PhieuThuChi.countDocuments();
        await Promise.all([page.waitForNavigation({ timeout: 10000 }), page.click('[data-save-return]')]);
        assert.equal(await m.PhieuThuChi.countDocuments(), before);
        assert.equal((await svc.loadBalances(f.options)).rows.find(r => r.movement_id === String(f.source._id)).remaining, 6);
        assert.deepEqual(errors, []);
      } finally { if (browser) await browser.close(); await new Promise(resolve => server.close(resolve)); }
    });
    console.log(`RESULT: ${passed} integration checks passed. Isolated temporary replica set only.`);
  } finally {
    if (admin) await admin.close().catch(() => {});
    await mongoose.disconnect();
    if (child.exitCode === null && !childError) { child.kill(); await Promise.race([new Promise(resolve => child.once('exit', resolve)), sleep(5000)]); }
    const resolved = path.resolve(temporary);
    if (path.dirname(resolved) !== path.resolve(os.tmpdir()) || !path.basename(resolved).startsWith('container-return-test-')) throw new Error('Unsafe cleanup path.');
    fs.rmSync(resolved, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
