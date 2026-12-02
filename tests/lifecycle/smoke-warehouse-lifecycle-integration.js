const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const { spawn } = require('node:child_process');
const mongoosePackage = require('mongoose');

// This script owns its mongod, random port, replica set, database and dbpath.
// It never imports db.model.js or dotenv and cannot use the application's URI.
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const deferred = () => {
    let resolve;
    const promise = new Promise(done => { resolve = done; });
    return { promise, resolve };
};

async function freePort() {
    const server = net.createServer();
    await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
    const port = server.address().port;
    await new Promise(resolve => server.close(resolve));
    return port;
}

async function main() {
    const tempRoot = path.resolve(os.tmpdir());
    const tempDir = fs.mkdtempSync(path.join(tempRoot, 'warehouse-lifecycle-'));
    const mongodPath = process.env.MONGOD_BINARY || (process.platform === 'win32' ? 'C:/Program Files/MongoDB/Server/8.2/bin/mongod.exe' : 'mongod');
    const port = await freePort();
    const replicaSet = 'warehouseLifecycleTest';
    const dbName = 'codex_warehouse_lifecycle_test';
    const child = spawn(mongodPath, ['--dbpath', tempDir, '--bind_ip', '127.0.0.1', '--port', String(port),
        '--replSet', replicaSet, '--oplogSize', '128', '--logpath', path.join(tempDir, 'mongod.log'), '--quiet'],
    { windowsHide: true, stdio: 'ignore' });
    let spawnError;
    child.once('error', error => { spawnError = error; });
    let adminClient;
    const isolated = new mongoosePackage.Mongoose();
    let count = 0;
    const failures = [];
    try {
        adminClient = new mongoosePackage.mongo.MongoClient(`mongodb://127.0.0.1:${port}/?directConnection=true`, { serverSelectionTimeoutMS: 15000 });
        await adminClient.connect();
        if (spawnError) throw spawnError;
        await adminClient.db('admin').command({ replSetInitiate: { _id: replicaSet, members: [{ _id: 0, host: `127.0.0.1:${port}` }] } });
        const primaryDeadline = Date.now() + 30000;
        while (!(await adminClient.db('admin').command({ hello: 1 })).isWritablePrimary) {
            if (Date.now() > primaryDeadline) throw new Error('Temporary replica set did not elect a primary.');
            await sleep(100);
        }
        await adminClient.close();
        adminClient = null;

        const guard = require('../../services/warehouseWriteGuard.service');
        isolated.set('strictQuery', true);
        isolated.plugin(guard.warehouseWriteGuardPlugin);
        const dbPath = require.resolve('../../models/db.model');
        require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: { mongoose: isolated } };
        const models = require('../../models/kiot.model');
        const advanceModels = require('../../models/tamung.model');
        const payrollModels = require('../../models/chamcong.model');
        // Payroll declares an existing duplicate attendance index. This test
        // does not exercise those indexes or run its startup data migrations.
        for (const model of Object.values(payrollModels)) model.schema.set('autoIndex', false);
        for (const listener of isolated.connection.listeners('open')) {
            if (listener.name === 'migrateBangLuongIndexesAndDefaults') isolated.connection.removeListener('open', listener);
        }
        await isolated.connect(`mongodb://127.0.0.1:${port}/${dbName}?replicaSet=${replicaSet}`, { serverSelectionTimeoutMS: 10000 });
        await Promise.all(Object.values(isolated.models).map(model => model.init()));

        const inspect = require('../../services/warehouseLifecycle.service').createWarehouseLifecycleService(models).inspectWarehouseUsage;
        const mutationFactory = require('../../services/warehouseLifecycleMutation.service').createWarehouseLifecycleMutationService;
        const lock = options => guard.lockWarehouseForWrite({ ...options, connection: isolated.connection });
        const mutate = mutationFactory({ Kho: models.Kho, inspectWarehouseUsage: inspect, lockWarehouseForWrite: lock });
        const store = await models.CuaHang.create({ ma_cua_hang: 'TEMP', ten_cua_hang: 'Temporary test store' });
        const otherStore = await models.CuaHang.create({ ma_cua_hang: 'TEMP_OTHER', ten_cua_hang: 'Other temporary store' });
        const unit = await models.DonViTinh.create({ ma_don_vi: 'KG_TEMP', ten_don_vi: 'kg', cua_hang_id: store._id });
        const product = await models.HangHoa.create({ ma_hang: 'TEMP_PRODUCT', ten_hang: 'Gạo thử', don_vi_tinh_id: unit._id, cua_hang_id: null });
        let sequence = 0;
        const freshWarehouse = () => models.Kho.create({ cua_hang_id: store._id, ma_kho: `TEMP_${++sequence}`, ten_kho: 'Temporary test warehouse' });
        const remove = warehouse => mutate({ warehouseId: warehouse._id, storeId: store._id, operation: 'remove' });
        const update = (warehouse, payload) => mutate({ warehouseId: warehouse._id, storeId: store._id, operation: 'update', payload });
        const purchase = (warehouse, status = 'completed', options) => models.PhieuNhap.create([{
            ma_phieu_nhap: `TEMP_PN_${++sequence}`, cua_hang_id: store._id, kho_id: warehouse._id, trang_thai: status
        }], options).then(list => list[0]);
        const orderData = warehouse => ({ ma_don_hang: `TEMP_DH_${++sequence}`, cua_hang_id: store._id, kho_id: warehouse._id, trang_thai: 'draft' });
        const stockData = (warehouse, quantity = 0) => ({ cua_hang_id: store._id, kho_id: warehouse._id, hang_hoa_id: product._id, so_luong: quantity });
        async function test(name, work) {
            try { await work(); count++; console.log(`PASS ${name}`); }
            catch (error) { failures.push({ name, error }); console.error(`FAIL ${name}: ${error.stack}`); }
        }
        const blocked = promise => assert.rejects(promise, error => error.code === 'warehouse_blocked');
        const unavailable = promise => assert.rejects(promise, error => ['WAREHOUSE_UNAVAILABLE', 'WAREHOUSE_INACTIVE'].includes(error.code));

        await test('unused warehouse is permanently removed', async () => {
            const warehouse = await freshWarehouse();
            assert.equal((await remove(warehouse)).action, 'delete');
            assert.equal(await models.Kho.findById(warehouse._id), null);
        });
        await test('completed history deactivates and retains source links', async () => {
            const warehouse = await freshWarehouse();
            const doc = await purchase(warehouse);
            assert.equal((await remove(warehouse)).action, 'deactivate');
            assert.equal((await models.Kho.findById(warehouse._id)).trang_thai, 'inactive');
            const historical = await models.PhieuNhap.findById(doc._id).populate('kho_id');
            assert.equal(historical.kho_id.trang_thai, 'inactive');
            assert.equal((await remove(warehouse)).action, 'deactivate');
            assert.ok(await models.Kho.exists({ _id: warehouse._id }));
        });
        await test('goods block both remove and direct inactive update', async () => {
            const warehouse = await freshWarehouse();
            await models.TonKho.create(stockData(warehouse, 500));
            await blocked(remove(warehouse));
            await blocked(update(warehouse, { trang_thai: 'inactive' }));
            const usage = await inspect({ warehouseId: warehouse._id, storeId: store._id });
            assert.match(usage.message, /500 kg Gạo thử/);
            assert.equal((await models.Kho.findById(warehouse._id)).trang_thai, 'active');
        });
        await test('zero balance dependent rows prohibit permanent removal', async () => {
            const warehouse = await freshWarehouse();
            await models.TonKho.create(stockData(warehouse));
            assert.equal((await remove(warehouse)).action, 'deactivate');
            assert.equal(await models.TonKho.countDocuments({ kho_id: warehouse._id }), 1);
        });
        await test('lot inventory blocks independently', async () => {
            const warehouse = await freshWarehouse();
            const lot = await models.LoHang.create({ cua_hang_id: store._id, kho_id: warehouse._id, hang_hoa_id: product._id, ma_lo: `TEMP_LO_${++sequence}` });
            await models.TonKhoLo.create({ ...stockData(warehouse, 2), lo_hang_id: lot._id });
            await blocked(remove(warehouse));
        });
        await test('specification inventory and opposite balances cannot cancel', async () => {
            const warehouse = await freshWarehouse();
            await models.TonKhoLoQuyCach.insertMany([
                { ...stockData(warehouse, 3), ten_quy_cach: 'A' }, { ...stockData(warehouse, -3), ten_quy_cach: 'B' }
            ]);
            await blocked(remove(warehouse));
        });
        await test('undelivered order and draft voucher block', async () => {
            const warehouse = await freshWarehouse();
            await models.DonHang.create(orderData(warehouse));
            await purchase(warehouse, 'draft');
            const usage = await inspect({ warehouseId: warehouse._id, storeId: store._id });
            assert.ok(usage.blockers.some(row => row.code === 'orders_pending'));
            assert.ok(usage.blockers.some(row => row.code === 'purchase_pending'));
            await blocked(remove(warehouse));
        });
        await test('indirect pending delivery blocks completed history', async () => {
            const warehouse = await freshWarehouse();
            const order = await models.DonHang.create({ ...orderData(warehouse), trang_thai: 'completed', trang_thai_giao_hang: 'giao_du' });
            await models.VanDon.create({ ma_van_don: `TEMP_VD_${++sequence}`, cua_hang_id: store._id, don_hang_id: order._id, trang_thai: 'shipping' });
            await blocked(remove(warehouse));
        });
        await test('linked shared container stock blocks while unrelated stock permits unused removal', async () => {
            const container = await models.VatChua.create({ ma_vat_chua: `TEMP_VC_${++sequence}`, ten_vat_chua: 'Bao thử', cua_hang_id: store._id, so_luong_ton: 20 });
            const warehouse = await freshWarehouse();
            const doc = await purchase(warehouse);
            await models.NhapVatChua.create({ ma_nhap_vat_chua: `TEMP_NVC_${++sequence}`, cua_hang_id: store._id,
                loai_nhap: 'kem_phieu_nhap_hang', source_type: 'phieu_nhap', source_id: doc._id, items: [{ vat_chua_id: container._id, so_luong: 20 }] });
            await blocked(remove(warehouse));
            const unused = await freshWarehouse();
            assert.equal((await remove(unused)).action, 'delete');
        });
        await test('other store cannot mutate warehouse', async () => {
            const warehouse = await freshWarehouse();
            await assert.rejects(mutate({ warehouseId: warehouse._id, storeId: otherStore._id, operation: 'remove' }), error => error.status === 404);
            assert.ok(await models.Kho.exists({ _id: warehouse._id }));
        });
        await test('reactivation remains available', async () => {
            const warehouse = await freshWarehouse();
            await update(warehouse, { trang_thai: 'inactive' });
            assert.equal((await update(warehouse, { trang_thai: 'active' })).data.trang_thai, 'active');
        });

        const inactive = await freshWarehouse();
        const inactiveHistory = await purchase(inactive);
        const inactiveStock = await models.TonKho.create(stockData(inactive));
        const inactiveOrder = await models.DonHang.create({ ...orderData(inactive), trang_thai: 'completed', trang_thai_giao_hang: 'giao_du' });
        await remove(inactive);
        await test('inactive warehouse rejects new order create', () => unavailable(models.DonHang.create(orderData(inactive))));
        await test('inactive warehouse rejects stock increment', () => unavailable(models.TonKho.updateOne({ _id: inactiveStock._id }, { $inc: { so_luong: 1 } })));
        await test('inactive warehouse rejects pending status update', () => unavailable(models.DonHang.updateOne({ _id: inactiveOrder._id }, { $set: { trang_thai: 'draft' } })));
        await test('inactive warehouse rejects indirect detail creation', () => unavailable(models.CTPhieuNhap.create({ phieu_nhap_id: inactiveHistory._id, hang_hoa_id: product._id, so_luong: 1 })));
        await test('inactive warehouse rejects indirect delivery creation', () => unavailable(models.VanDon.create({ ma_van_don: `TEMP_VD_${++sequence}`, don_hang_id: inactiveOrder._id, cua_hang_id: store._id, trang_thai: 'shipping' })));
        await test('inactive warehouse rejects insertMany and bulkWrite', async () => {
            await unavailable(models.DonHang.insertMany([orderData(inactive)]));
            await unavailable(models.DonHang.bulkWrite([{ insertOne: { document: orderData(inactive) } }]));
        });
        await test('existing voucher warehouse cannot be changed', async () => {
            const warehouse = await freshWarehouse();
            await assert.rejects(models.DonHang.updateOne({ _id: inactiveOrder._id }, { $set: { kho_id: warehouse._id } }), error => error.code === 'WAREHOUSE_REFERENCE_IMMUTABLE');
        });

        await test('writer first: lifecycle retries and sees pending voucher', async () => {
            const warehouse = await freshWarehouse();
            const entered = deferred(), release = deferred();
            let docId;
            const writer = isolated.connection.transaction(async session => {
                const [doc] = await models.DonHang.create([orderData(warehouse)], { session });
                docId = doc._id;
                entered.resolve();
                await release.promise;
            });
            await entered.promise;
            const lifecycle = remove(warehouse);
            await sleep(80);
            release.resolve();
            await writer;
            await blocked(lifecycle);
            assert.ok(await models.DonHang.exists({ _id: docId }));
            assert.equal((await models.Kho.findById(warehouse._id)).trang_thai, 'active');
        });
        await test('writer first: stock increment prevents lifecycle commit', async () => {
            const warehouse = await freshWarehouse();
            const stock = await models.TonKho.create(stockData(warehouse));
            const entered = deferred(), release = deferred();
            const writer = isolated.connection.transaction(async session => {
                await models.TonKho.updateOne({ _id: stock._id }, { $inc: { so_luong: 5 } }, { session });
                entered.resolve(); await release.promise;
            });
            await entered.promise;
            const lifecycle = remove(warehouse);
            await sleep(80); release.resolve();
            await writer; await blocked(lifecycle);
            assert.equal((await models.TonKho.findById(stock._id)).so_luong, 5);
        });

        for (const mode of ['delete', 'deactivate']) {
            await test(`lifecycle first: concurrent new document cannot follow ${mode}`, async () => {
                const warehouse = await freshWarehouse();
                if (mode === 'deactivate') await purchase(warehouse);
                const entered = deferred(), release = deferred();
                const pausedMutate = mutationFactory({ Kho: models.Kho, lockWarehouseForWrite: lock,
                    inspectWarehouseUsage: async options => { entered.resolve(); await release.promise; return inspect(options); } });
                const lifecycle = pausedMutate({ warehouseId: warehouse._id, storeId: store._id, operation: 'remove' });
                await entered.promise;
                const data = orderData(warehouse);
                const writer = models.DonHang.create(data).then(value => ({ value }), error => ({ error }));
                await sleep(80); release.resolve();
                assert.equal((await lifecycle).action, mode);
                const result = await writer;
                assert.ok(result.error, 'concurrent writer must fail');
                assert.equal(await models.DonHang.countDocuments({ ma_don_hang: data.ma_don_hang }), 0);
            });
        }

        const storeService = require('../../services/storeLifecycle.service').createStoreLifecycleService(isolated.models, {
            loadPurchaseSourceBalances: require('../../services/purchaseGroupQuery.service').loadPurchaseSourceBalances,
            remainingSupplierReturn: require('../../services/purchaseReturnGroupList.service').remaining,
            serializePayroll: require('../../controllers/chamcongcontroller/chamcong.helpers').serializeBangLuong,
            getDocumentRemaining: require('../../services/cashbookRelatedDocument.service').getDocumentRemaining,
            loadContainerPaymentTotals: require('../../services/vatChuaPaymentTotals.service').loadNhapVatChuaPaymentTotals,
            loadContainerReturnTotals: require('../../services/vatChuaPaymentTotals.service').loadNhapVatChuaReturnTotals
        });
        const freshStore = () => models.CuaHang.create({ ma_cua_hang: 'STORE_' + (++sequence), ten_cua_hang: 'Store lifecycle fixture' });
        const storeRemove = row => storeService.mutateStore({ storeId: row._id });
        const storeInspect = row => storeService.inspectStoreUsage({ storeId: row._id });
        const storeBlocked = promise => assert.rejects(promise, error => error.code === 'store_blocked');
        const addStoreWarehouse = row => models.Kho.create({ cua_hang_id: row._id, ma_kho: 'STORE_KHO_' + (++sequence), ten_kho: 'Kho A' });
        await test('store: completely unused store deletes only its own record', async () => {
            const row = await freshStore();
            assert.equal((await storeRemove(row)).action, 'delete');
            assert.equal(await models.CuaHang.findById(row._id), null);
            assert.ok(await models.CuaHang.exists({ _id: otherStore._id }));
        });
        await test('store: empty inactive warehouse prevents hard delete but permits deactivation', async () => {
            const row = await freshStore(); const warehouse = await addStoreWarehouse(row);
            await models.Kho.updateOne({ _id: warehouse._id }, { $set: { trang_thai: 'inactive' } });
            assert.equal((await storeRemove(row)).action, 'deactivate');
            assert.ok(await models.Kho.exists({ _id: warehouse._id }));
        });
        await test('store: account and inactive master data preserve history', async () => {
            const row = await freshStore();
            await models.NguoiDung.create({ email: 'fixture_' + (++sequence) + '@test.invalid', cua_hang_id: row._id });
            await models.KhachHang.create({ ma_khach_hang: 'KH_' + (++sequence), cua_hang_id: row._id, trang_thai: 'inactive' });
            const usage = await storeInspect(row);
            assert.equal(usage.action, 'deactivate'); assert.ok(usage.dependencies.some(dep => dep.model === 'NguoiDung'));
            await storeRemove(row); assert.equal(await models.KhachHang.countDocuments({ cua_hang_id: row._id }), 1);
        });
        for (const [name, field] of [['TonKho', 'so_luong'], ['TonKhoLo', 'so_luong'], ['TonKhoLoQuyCach', 'so_luong']]) {
            await test('store: ' + name + ' blocks even when warehouse is inactive', async () => {
                const row = await freshStore(); const warehouse = await addStoreWarehouse(row);
                await models[name].create({ cua_hang_id: row._id, kho_id: warehouse._id, hang_hoa_id: product._id,
                    [field]: 12, lo_hang_id: name === 'TonKhoLo' ? new isolated.Types.ObjectId() : null, ten_quy_cach: 'test' });
                // Simulate legacy inconsistent inactive kho without changing its stock.
                await models.Kho.collection.updateOne({ _id: warehouse._id }, { $set: { trang_thai: 'inactive' } });
                await storeBlocked(storeRemove(row));
                assert.match((await storeInspect(row)).message, /Kho A/);
            });
        }
        await test('store: manual container inventory blocks without warehouse links', async () => {
            const row = await freshStore();
            await models.VatChua.create({ cua_hang_id: row._id, ma_vat_chua: 'VC_' + (++sequence), ten_vat_chua: 'Sọt', so_luong_ton: 20 });
            await storeBlocked(storeRemove(row)); assert.match((await storeInspect(row)).message, /20 Sọt/);
        });
        await test('store: order and draft voucher without kho_id still block', async () => {
            const row = await freshStore();
            await models.DonHang.create({ cua_hang_id: row._id, ma_don_hang: 'DH_' + (++sequence), trang_thai: 'draft' });
            await models.PhieuXuatHuy.create({ cua_hang_id: row._id, ma_xuat_huy: 'XH_' + (++sequence), trang_thai: 'draft', ly_do_huy: 'Test' });
            const usage = await storeInspect(row);
            assert.ok(usage.blockers.some(item => item.code === 'orders_pending'));
            assert.ok(usage.blockers.some(item => item.code === 'destruction_pending'));
            await storeBlocked(storeRemove(row));
        });
        for (const name of ['KhachHang', 'NhaCungCap']) await test('store: canonical ' + name + ' debt blocks', async () => {
            const row = await freshStore();
            await models[name].create({ cua_hang_id: row._id, tong_no: 5000000, ma_khach_hang: 'DEBTKH_' + (++sequence), ma_ncc: 'DEBTNCC_' + (++sequence) });
            await storeBlocked(storeRemove(row)); assert.match((await storeInspect(row)).message, /5\.000\.000đ/);
        });
        await test('store: advances, supplier refund, COD and waiting receipt block', async () => {
            const row = await freshStore(); const warehouse = await addStoreWarehouse(row);
            await advanceModels.PhieuTamUng.create({ cua_hang_id: row._id, ma_phieu: 'TU_' + (++sequence), loai_doi_tuong: 'khach_hang',
                khach_hang_id: new isolated.Types.ObjectId(), so_tien: 1000 });
            await models.PhieuTraHangNhap.create({ cua_hang_id: row._id, kho_id: warehouse._id, ma_phieu_tra_nhap: 'TH_' + (++sequence),
                trang_thai: 'completed', ncc_can_tra: 100, ncc_con_phai_tra: 100 });
            const order = await models.DonHang.create({ cua_hang_id: row._id, kho_id: warehouse._id, ma_don_hang: 'COD_' + (++sequence), trang_thai: 'completed', trang_thai_giao_hang: 'giao_du' });
            await models.VanDon.create({ cua_hang_id: row._id, don_hang_id: order._id, ma_van_don: 'VD_' + (++sequence), trang_thai: 'completed', cod_enabled: true, cod_amount: 500, trang_thai_cod: 'da_thu' });
            await models.PhieuThuChi.create({ cua_hang_id: row._id, ma_phieu: 'PTC_' + (++sequence), trang_thai: 'pending', gia_tri: 200 });
            const usage = await storeInspect(row);
            for (const code of ['advances_pending', 'supplier_refund', 'shipment_cod_pending', 'receipts_pending']) assert.ok(usage.blockers.some(item => item.code === code), code);
            await storeBlocked(storeRemove(row));
        });
        await test('store: salary and employee advance obligations block', async () => {
            const row = await freshStore(); const employee = new isolated.Types.ObjectId();
            await payrollModels.TamUngNhanVien.create({ cua_hang_id: row._id, nhan_vien_id: employee, ngay_tam_ung: new Date(), so_tien: 100 });
            await payrollModels.BangLuong.create({ cua_hang_id: row._id, nhan_vien_id: employee, ma_bang_luong: 'BL_' + (++sequence),
                thang: 1, nam: 2026, luong_thang: 100, so_ngay_cong_trong_thang: 26, thuc_nhan: 100, con_phai_tra: 100 });
            const usage = await storeInspect(row);
            assert.ok(usage.blockers.some(item => item.code === 'payroll_pending'));
            assert.ok(usage.blockers.some(item => item.code === 'employee_advances')); await storeBlocked(storeRemove(row));
        });
        await test('store: inactive store rejects new docs even at active kho and permits history reads/reactivation', async () => {
            const row = await freshStore(); const warehouse = await addStoreWarehouse(row);
            const history = await models.PhieuXuatHuy.create({ cua_hang_id: row._id, kho_id: warehouse._id, ma_xuat_huy: 'HIST_' + (++sequence), trang_thai: 'completed', ly_do_huy: 'Test' });
            await storeRemove(row);
            await assert.rejects(models.DonHang.create({ cua_hang_id: row._id, kho_id: warehouse._id, ma_don_hang: 'REJECT_' + (++sequence) }), { code: 'STORE_UNAVAILABLE' });
            await assert.rejects(models.PhieuThuChi.create({ cua_hang_id: row._id, ma_phieu: 'REJECT_' + (++sequence) }), { code: 'STORE_UNAVAILABLE' });
            assert.equal((await models.PhieuXuatHuy.findById(history._id).populate('kho_id')).kho_id.ten_kho, 'Kho A');
            await storeService.mutateStore({ storeId: row._id, operation: 'update', payload: { trang_thai: 'active' } });
            await models.PhieuThuChi.create({ cua_hang_id: row._id, ma_phieu: 'ACCEPT_' + (++sequence) });
        });
        await test('store: direct inactive update uses same inventory validation', async () => {
            const row = await freshStore(); const warehouse = await addStoreWarehouse(row);
            await models.TonKho.create({ cua_hang_id: row._id, kho_id: warehouse._id, hang_hoa_id: product._id, so_luong: 1 });
            await storeBlocked(storeService.mutateStore({ storeId: row._id, operation: 'update', payload: { trang_thai: 'inactive' } }));
        });
        await test('store: writer first makes lifecycle retry and reject outstanding work', async () => {
            const row = await freshStore(); const written = deferred(), release = deferred();
            const writer = isolated.connection.transaction(async session => {
                await models.PhieuThuChi.create([{ cua_hang_id: row._id, ma_phieu: 'RACE_' + (++sequence), trang_thai: 'pending' }], { session });
                written.resolve(); await release.promise;
            });
            await written.promise; const removal = storeRemove(row).then(result => ({ result }), error => ({ error }));
            await sleep(50); release.resolve(); await writer;
            assert.equal((await removal).error.code, 'store_blocked');
        });
        await test('store: lifecycle first prevents late dependency from following deletion', async () => {
            const row = await freshStore(); const locked = deferred(), release = deferred();
            const original = models.CuaHang.deleteOne;
            models.CuaHang.deleteOne = async function(filter, options) {
                if (String(filter._id) === String(row._id)) { locked.resolve(); await release.promise; }
                return original.call(this, filter, options);
            };
            try {
                const removal = storeRemove(row); await locked.promise;
                const writer = models.KhachHang.create({ cua_hang_id: row._id, ma_khach_hang: 'LATE_' + (++sequence) }).then(result => ({ result }), error => ({ error }));
                await sleep(50); release.resolve(); await removal;
                assert.ok((await writer).error); assert.equal(await models.KhachHang.countDocuments({ cua_hang_id: row._id }), 0);
            } finally { release.resolve(); models.CuaHang.deleteOne = original; }
        });

        await test('store: customer refund, delivery fees and container money use actual remaining balances', async () => {
            const row = await freshStore();
            const returnSlip = await models.PhieuTraHang.create({ cua_hang_id: row._id, ma_phieu_tra: 'RF_' + (++sequence), trang_thai: 'completed', can_tra_khach: 300 });
            const shipment = await models.VanDon.create({ cua_hang_id: row._id, ma_van_don: 'FEE_' + (++sequence), trang_thai: 'completed', phi_giao_hang: 100 });
            const containerSupplier = await models.NhaCungCap.create({ cua_hang_id: row._id, ma_ncc: 'CONTAINER_NCC_' + (++sequence), ten_ncc: 'NCC vật chứa kiểm thử' });
            const containerImport = await models.NhapVatChua.create({ cua_hang_id: row._id, ma_nhap_vat_chua: 'CREDIT_' + (++sequence),
                loai_nhap: 'mua_moi', source_type: 'manual', doi_tuong_type: 'nha_cung_cap', doi_tuong_id: containerSupplier._id, tong_tien: 200,
                items: [{ vat_chua_id: new isolated.Types.ObjectId(), so_luong: 1 }] });
            const usage = await storeInspect(row);
            for (const code of ['customer_refund', 'carrier_payable', 'container_payment_pending']) assert.ok(usage.blockers.some(item => item.code === code), code);
            await storeBlocked(storeRemove(row));
            for (const [field, docId, amount] of [['phieu_tra_hang_id', returnSlip._id, 300], ['van_don_id', shipment._id, 100], ['nhap_vat_chua_id', containerImport._id, 200]]) {
                await models.PhieuThuChi.create({ cua_hang_id: row._id, ma_phieu: 'PAID_' + (++sequence), loai_phieu: 'chi', trang_thai: 'paid', gia_tri: amount, [field]: docId });
            }
            assert.equal((await storeInspect(row)).canRemove, true);
            assert.equal((await storeRemove(row)).action, 'deactivate');
        });
        await test('store: advance consumed by a settled payroll does not remain blocked', async () => {
            const row = await freshStore(); const employee = new isolated.Types.ObjectId();
            const advance = await payrollModels.TamUngNhanVien.create({ cua_hang_id: row._id, nhan_vien_id: employee, ngay_tam_ung: new Date(), so_tien: 100 });
            await payrollModels.BangLuong.create({ cua_hang_id: row._id, nhan_vien_id: employee, ma_bang_luong: 'SETTLED_' + (++sequence),
                thang: 1, nam: 2026, luong_thang: 100, so_ngay_cong_trong_thang: 26, thuc_nhan: 0, con_phai_tra: 0, tam_ung_ids: [advance._id] });
            assert.equal((await storeInspect(row)).canRemove, true);
            assert.equal((await storeRemove(row)).action, 'deactivate');
        });

        await require('./supplier-lifecycle-integration-cases')({ models, isolated, advanceModels, store, otherStore, test, deferred, sleep });
        await require('./product-lifecycle-integration-cases')({ models, isolated, store, otherStore, test, deferred, sleep });
        await require('./product-lifecycle-extra-integration-cases')({ models, isolated, store, otherStore, test, deferred, sleep });
        await require('./address-type-integration-cases')({ models, isolated, store, otherStore, test, deferred, sleep });
        await require('../product-groups/product-group-integration')({ models, isolated, store, otherStore, test, deferred, sleep });

        assert.equal(isolated.connection.name, dbName);
        assert.equal(isolated.connection.port, port);
        console.log(`RESULT: ${count} integration checks passed; ${failures.length} failed. Temporary replica set only.`);
        if (failures.length) throw new Error(failures.map(row => row.name).join('; '));
    } finally {
        if (adminClient) await adminClient.close().catch(() => {});
        await isolated.disconnect().catch(() => {});
        if (child.exitCode === null && !spawnError) {
            child.kill();
            await Promise.race([new Promise(resolve => child.once('exit', resolve)), sleep(5000)]);
        }
        // Validate the absolute target before recursively removing this script's
        // own ephemeral dbpath. Never enumerate or delete another directory.
        const resolved = path.resolve(tempDir);
        if (path.dirname(resolved) !== tempRoot || !path.basename(resolved).startsWith('warehouse-lifecycle-')) {
            throw new Error('Refusing unsafe temporary-directory cleanup.');
        }
        fs.rmSync(resolved, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
