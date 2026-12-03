const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const express = require('express');
const mongoose = require('mongoose');
const { once } = require('node:events');
const auth = require('../../middlewares/auth.middleware');
const permission = require('../../utils/productPermission');

// Real route/controller/service orchestration and pure helpers; all persistence
// and lifecycle collaborators are memory fixtures, never application bootstrap.
const root = path.resolve(__dirname, '../..');
const id = n => String(n).padStart(24, '0');
const store = id(1), foreignStore = id(2), unused = id(11), used = id(12), blocked = id(13),
    privateProduct = id(14), failed = id(15), inactive = id(16), stale = id(17);
let inspections = [], mutations = [], creates = [], events = [], supplierCalls = [];
let fixtureSession = { cua_hang_id: store };
const commonSource = fs.readFileSync(path.join(root, 'controllers/hanghoacontroller/helpers/common.helper.js'), 'utf8');
function pureFunction(name, nextName, context = {}) {
    return vm.runInNewContext('(' + commonSource.slice(commonSource.indexOf('function ' + name + '('), commonSource.indexOf('function ' + nextName + '(')) + ')', context);
}
const normalizeProductNoteText = pureFunction('normalizeProductNoteText', 'decodeLegacyEntities');
const session = { fixture: true };
const common = {
    normalizeProductPayload: pureFunction('normalizeProductPayload', 'normalizeAttributePayload', { normalizeProductNoteText }),
    normalizeIdParam: pureFunction('normalizeIdParam', 'toDatetimeLocalValue'),
    shouldRespondJson: pureFunction('shouldRespondJson', 'escapeRegExp'),
    makeProductCode: async () => 'HH-FIXTURE', NhaCungCap: {},
    HangHoa: {
        db: { transaction: async callback => { events.push('begin'); try { const value = await callback(session); events.push('commit'); return value; } catch (error) { events.push('abort'); throw error; } } },
        create: async (payloads, options) => { assert.equal(options.session, session); creates.push(...payloads); events.push('create'); return payloads.map(payload => ({ _id: unused, ...payload })); },
        findByIdAndDelete: () => { throw new Error('Unsafe direct product deletion'); },
        deleteMany: () => { throw new Error('Unsafe direct product bulk deletion'); }
    },
    TonKho: {
        findOneAndUpdate: (_filter, update, options) => { assert.equal(options.session, session); events.push('inventory'); return { lean: async () => ({ ...update.$setOnInsert, so_luong: update.$inc.so_luong }) }; },
        find: () => ({ session(value) { assert.equal(value, session); return this; }, lean: async () => [] })
    },
    LichSuKho: { create: async (_rows, options) => { assert.equal(options.session, session); events.push('history'); } },
    getDefaultWarehouseForProduct: async (_product, _req, options) => { assert.equal(options.session, session); events.push('warehouse'); return { _id: id(20), cua_hang_id: store }; },
    createDefaultLotFromInventory: async (_product, _rows, _req, options) => { assert.equal(options.session, session); events.push('lots'); return [{ _id: id(21) }]; }
};
function validate(productId) {
    if (!mongoose.isObjectIdOrHexString(productId)) throw permission.productError('Hàng hóa không hợp lệ.', 400, 'product_invalid');
    if (productId === privateProduct) throw permission.productError('Hàng hóa không thuộc phạm vi cửa hàng.', 404, 'product_not_found');
    if (productId === failed) throw new Error('Fixture database secret must not be returned');
}
function usage(productId) {
    validate(productId);
    return { action: productId === unused ? 'delete' : productId === blocked ? 'blocked' : 'deactivate',
        product: { _id: productId, ma_hang: 'HH-' + productId, ten_hang: 'Tên hàng ' + productId },
        message: productId === unused ? 'Chưa sử dụng.' : 'Đã có lịch sử.',
        reasons: productId === blocked ? [{ code: 'stock', message: 'Kho B còn 2 đơn vị trong lô LOT2.' }] : [],
        dependencies: { history: productId === unused ? 0 : 1 }, relatedStoreIds: [store, foreignStore] };
}
async function inspectProductUsage(options) { inspections.push(options); return usage(options.productId); }
async function mutateProduct(options) {
    mutations.push(options); validate(options.productId);
    if ((options.productId === blocked || options.productId === stale) && (options.operation === 'remove' || options.payload.trang_thai === 'inactive')) {
        throw Object.assign(permission.productError(options.productId === stale ? 'Tồn kho vừa thay đổi: Kho A còn 1 đơn vị.' : 'Kho B còn 2 đơn vị trong lô LOT2.', 409, 'product_blocked'),
            { reasons: [{ code: 'stock', message: 'Còn tồn kho, hàng hóa được giữ nguyên.' }] });
    }
    const deleted = options.operation === 'remove' && options.productId === unused;
    const state = options.operation === 'remove' ? 'inactive' : options.payload.trang_thai || (options.productId === inactive ? 'inactive' : 'active');
    return { action: deleted ? 'delete' : options.operation === 'remove' || state === 'inactive' ? 'deactivate' : 'update',
        code: deleted ? 'product_deleted' : state === 'inactive' ? 'product_deactivated' : 'product_updated',
        message: deleted ? 'Đã xóa hàng hóa chưa sử dụng.' : 'Đã cập nhật hàng hóa.',
        productCode: 'HH-' + options.productId, productName: 'Tên hàng ' + options.productId,
        data: deleted ? null : { _id: options.productId, ten_hang: options.payload?.ten_hang || 'Tên hàng', trang_thai: state } };
}
function load(relative, dependencies) {
    const module = { exports: {} };
    vm.runInNewContext(fs.readFileSync(path.join(root, relative), 'utf8'), {
        module, exports: module.exports, URLSearchParams, console,
        require(name) { assert(Object.hasOwn(dependencies, name), 'Unexpected dependency ' + name); return dependencies[name]; }
    }, { filename: relative });
    return module.exports;
}
const service = load('controllers/hanghoacontroller/services/product.service.js', {
    '../helpers/common.helper': common,
    '../../../services/productLifecycle.service': { inspectProductUsage, mutateProduct },
    '../../../services/warehouseWriteGuard.service': { lockStoreForWrite: async (scope, value) => { assert.equal(scope, store); assert.equal(value, session); events.push('store-lock'); } },
    '../../../services/productGroupWriteGuard.service': {},
    '../../../services/productUnitWriteGuard.service': require('../../services/productUnitWriteGuard.service'),
    '../../../utils/productPermission': permission,
    '../../../utils/supplierPermission': { assertSupplierAccess: async (req, supplierId, options) => { supplierCalls.push({ req, supplierId, options }); } }
});
const crud = load('controllers/hanghoacontroller/crud.controller.js', { './services/product.service': service });
const stub = (_req, res) => res.sendStatus(204);
const router = load('routes/hangHoa.js', {
    express, '../middlewares/auth.middleware': auth,
    '../controllers/hanghoacontroller': new Proxy(crud, { get: (target, name) => target[name] || stub }),
    '../controllers/phanLoaiHang.controller': { context: stub, history: stub }
});

async function main() {
    const app = express(); app.use(express.json()); app.use(express.urlencoded({ extended: false }));
    app.use((req, _res, next) => {
        const role = req.get('x-test-role'); req.isAuthenticated = () => Boolean(role);
        req.user = role ? { vai_tro: role, trang_thai: req.get('x-test-status') || 'active', cua_hang_id: store } : null;
        req.session = req.get('x-test-store') ? { cua_hang_id: req.get('x-test-store') } : fixtureSession; next();
    });
    app.use('/hang-hoa', router);
    app.use((_error, _req, res, _next) => res.status(500).json({ success: false, message: 'Không thể xử lý hàng hóa. Vui lòng thử lại.' }));
    const server = app.listen(0, '127.0.0.1');
    try {
        await once(server, 'listening'); const base = 'http://127.0.0.1:' + server.address().port;
        async function post(url, body = {}, { role = 'admin', status, storeId, json = true } = {}) {
            return fetch(base + url, { method: 'POST', redirect: 'manual', headers: {
                'content-type': 'application/json', ...(json ? { accept: 'application/json' } : {}),
                ...(role ? { 'x-test-role': role } : {}), ...(status ? { 'x-test-status': status } : {}), ...(storeId ? { 'x-test-store': storeId } : {})
            }, body: JSON.stringify(body) });
        }
        const deleteUrl = '/hang-hoa/' + used + '/delete';
        for (const options of [{ role: '' }, { role: 'nhan_vien' }, { status: 'inactive' }, { storeId: 'bad-store' }]) {
            for (const [url, body] of [['/hang-hoa/deletion-preview', { ids: [used] }], [deleteUrl, {}],
                ['/hang-hoa/delete-selected', { ids: [used] }], ['/hang-hoa/' + used + '/update', { ten_hang: 'Tên', trang_thai: 'inactive' }],
                ['/hang-hoa/add', { ten_hang: 'Tên' }]]) {
                assert([401, 403].includes((await post(url, body, options)).status), url);
            }
        }
        assert.equal(inspections.length, 0); assert.equal(mutations.length, 0); assert.equal(creates.length, 0);
        const selected = [unused, used, blocked, unused, 'not-an-id', privateProduct, failed];
        let response = await post('/hang-hoa/deletion-preview', { ids: selected, cua_hang_id: foreignStore });
        assert.equal(response.status, 200); let preview = await response.json();
        assert.deepEqual(preview.summary, { deleted: 1, deactivated: 1, blocked: 4 }); assert.equal(preview.items.length, 6);
        assert.equal(inspections.length, 6); assert(inspections.every(row => row.storeId === store));
        assert.equal(mutations.length, 0); assert.equal(creates.length, 0, 'Preview must not mutate');
        assert.equal(preview.items[0].code, 'HH-' + unused); assert.equal(preview.items[0].name, 'Tên hàng ' + unused);
        assert.equal(preview.items[2].reasons.length, 1); assert.equal(preview.items[2].relatedStoreIds.length, 2);
        assert.doesNotMatch(preview.items.find(row => row.id === failed).message, /secret/);
        assert.equal((await post('/hang-hoa/deletion-preview', { ids: [] })).status, 400);
        assert.equal((await post('/hang-hoa/' + privateProduct + '/delete')).status, 404);
        assert.equal(mutations.at(-1).storeId, store);
        assert.equal((await post('/hang-hoa/not-an-id/delete')).status, 400);
        response = await post('/hang-hoa/' + unused + '/delete'); let single = await response.json();
        assert.equal(single.action, 'delete'); assert.deepEqual(single.summary, { deleted: 1, deactivated: 0, blocked: 0 });
        assert.equal(single.items[0].code, 'HH-' + unused);
        response = await post(deleteUrl); single = await response.json();
        assert.equal(single.action, 'deactivate'); assert.deepEqual(single.summary, { deleted: 0, deactivated: 1, blocked: 0 });
        const before = mutations.length;
        response = await post('/hang-hoa/delete-selected', { ids: selected }); const batch = await response.json();
        assert.equal(response.status, 200); assert.deepEqual(batch.summary, { deleted: 1, deactivated: 1, blocked: 4 });
        assert.equal(batch.items.length, 6); assert.equal(mutations.length - before, 6);
        assert.equal(batch.items.find(row => row.id === blocked).reasons.length, 1);
        assert.doesNotMatch(batch.items.find(row => row.id === failed).message, /secret/);
        assert.equal((await post('/hang-hoa/delete-selected', { ids: [] })).status, 400);
        response = await post('/hang-hoa/deletion-preview', { ids: [stale] }); assert.equal((await response.json()).items[0].action, 'deactivate');
        response = await post('/hang-hoa/' + stale + '/delete'); assert.equal(response.status, 409);
        const changed = await response.json(); assert.equal(changed.success, false); assert.match(changed.message, /Tồn kho vừa thay đổi/);
        assert.equal(changed.items[0].action, 'blocked'); assert.deepEqual(changed.summary, { deleted: 0, deactivated: 0, blocked: 1 });
        response = await post('/hang-hoa/' + inactive + '/update', { ten_hang: 'Tên đã sửa', mo_ta: 'Mô tả', cua_hang_id: foreignStore,
            __v: 99, ngung_kinh_doanh_at: '2099-01-01', ton_kho: 90, $set: { trang_thai: 'active' } });
        assert.equal(response.status, 200); assert.equal((await response.json()).data.trang_thai, 'inactive');
        for (const field of ['trang_thai', 'cua_hang_id', '__v', 'ngung_kinh_doanh_at', 'ton_kho', '$set']) assert.equal(Object.hasOwn(mutations.at(-1).payload, field), false, field);
        assert.equal(mutations.at(-1).storeId, store);
        response = await post('/hang-hoa/' + used + '/update', { ten_hang: 'Tên', trang_thai: 'inactive' });
        assert.equal(response.status, 200); assert.equal(mutations.at(-1).operation, 'update'); assert.equal(mutations.at(-1).payload.trang_thai, 'inactive');
        response = await post('/hang-hoa/' + blocked + '/update', { ten_hang: 'Tên', trang_thai: 'inactive' }); assert.equal(response.status, 409);
        response = await post('/hang-hoa/' + inactive + '/update', { ten_hang: 'Tên', trang_thai: 'active' }, { role: 'super_admin' });
        assert.equal(response.status, 200); assert.equal((await response.json()).data.trang_thai, 'active');
        const beforeInvalid = mutations.length;
        assert.equal((await post('/hang-hoa/' + used + '/update', { ten_hang: 'Tên', trang_thai: 'wrong' })).status, 400);
        assert.equal((await post('/hang-hoa/' + used + '/update', {})).status, 400); assert.equal(mutations.length, beforeInvalid);
        fixtureSession = { cua_hang_id: store };
        response = await post('/hang-hoa/delete-selected', { ids: [unused, used, blocked] }, { json: false });
        assert.equal(response.status, 302); const location = new URL(response.headers.get('location'), base);
        assert.equal(location.searchParams.get('success'), 'product_bulk_processed');
        assert.equal(location.searchParams.get('deleted'), '1'); assert.equal(location.searchParams.get('deactivated'), '1'); assert.equal(location.searchParams.get('blocked'), '1');
        assert.equal(fixtureSession.productLifecycleResults.length, 3); assert.equal(fixtureSession.productLifecycleResults[2].action, 'blocked');
        response = await post('/hang-hoa/' + unused + '/delete', {}, { json: false }); assert.doesNotMatch(response.headers.get('location'), /#p-/);
        response = await post(deleteUrl, {}, { json: false }); assert.match(response.headers.get('location'), /#p-/);
        events = [];
        response = await post('/hang-hoa/add', { ten_hang: 'Hàng mới', ton_ban_dau: 2, quan_ly_theo_lo: 'on', nha_cung_cap_id: id(30), cua_hang_id: foreignStore });
        assert.equal(response.status, 200); assert.equal(creates.length, 1); assert.equal(Object.hasOwn(creates[0], 'cua_hang_id'), false);
        assert.deepEqual(events, ['begin', 'store-lock', 'create', 'warehouse', 'inventory', 'lots', 'history', 'commit']);
        assert.equal(supplierCalls.at(-1).options.session, session);
        response = await post('/hang-hoa/add', { ten_hang: 'Hàng mới', ton_ban_dau: 2, trang_thai: 'inactive' }); assert.equal(response.status, 409); assert.equal(creates.length, 1);
        for (const url of ['/hang-hoa/trash/preview', '/hang-hoa/trash/move']) assert.equal((await post(url, { ids: [unused] })).status, 404);
        const appSource = fs.readFileSync(path.join(root, 'app.js'), 'utf8');
        const disabled = vm.runInNewContext('(' + appSource.match(/function isDisabledDeleteOrTrashRequest\(req\) \{[\s\S]*?\n\}/)[0] + ')');
        for (const path of ['/hang-hoa/' + unused + '/delete', '/hang-hoa/delete-selected', '/hang-hoa/groups/' + unused + '/delete']) assert.equal(disabled({ method: 'POST', path }), false);
        for (const [method, path] of [['GET', '/hang-hoa/' + unused + '/delete'], ['DELETE', '/hang-hoa/' + unused],
            ['POST', '/hang-hoa/groups/bad/delete'], ['POST', '/hang-hoa/units/' + unused + '/delete'],
            ['POST', '/hang-hoa/trash/preview'], ['POST', '/hang-hoa/trash/move'], ['POST', '/nhap-hang/' + used + '/delete']]) assert.equal(disabled({ method, path }), true, path);
        console.log('PASS product CRUD/routes: read-only preview, authenticated scope/roles, mixed deduplicated outcomes, fresh blocked execution, status/whitelist preservation, reactivation, per-row session feedback, atomic initial stock/lot/history, narrow route exceptions and absent trash endpoints; no DB.');
    } finally { await new Promise(resolve => server.close(resolve)); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
