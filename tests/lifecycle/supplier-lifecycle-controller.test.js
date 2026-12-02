const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const express = require('express');
const mongoose = require('mongoose');
const { once } = require('node:events');
const auth = require('../../middlewares/auth.middleware');
const permission = require('../../utils/supplierPermission');

// Execute real CRUD/controller/route authorization with in-memory lifecycle
// collaborators. No application bootstrap, environment or DB module is loaded.
const root = path.resolve(__dirname, '../..');
const id = number => String(number).padStart(24, '0');
const storeId = id(1), foreignStoreId = id(2);
const unused = id(11), used = id(12), blocked = id(13), privateSupplier = id(14), failed = id(15), inactive = id(16);
let calls = [], created = [], fixtureSession = { cua_hang_id: storeId };
const source = fs.readFileSync(path.join(root, 'controllers/nhacungcapcontroller/helpers/common.helper.js'), 'utf8');
const normalizeSupplierPayload = vm.runInNewContext('(' + source.slice(source.indexOf('function normalizeSupplierPayload'), source.indexOf('function getUserName')) + ')');
const common = {
    normalizeSupplierPayload,
    normalizeIdParam: value => String(value || '').trim(),
    normalizeIdList: value => (Array.isArray(value) ? value : [value]).map(item => String(item || '').trim()).filter(Boolean),
    shouldRespondJson: req => Boolean(req.xhr || String(req.headers.accept || '').includes('application/json')),
    makeSupplierCode: async () => 'NCC-FIXTURE',
    NhaCungCap: {
        create: async payload => { created.push(payload); return { _id: unused, ...payload }; },
        findByIdAndDelete: () => { throw new Error('Unsafe direct supplier deletion'); },
        deleteMany: () => { throw new Error('Unsafe direct supplier bulk deletion'); }
    }
};
async function mutateSupplier(options) {
    calls.push(options);
    if (!mongoose.isObjectIdOrHexString(options.supplierId)) throw permission.supplierError('Nhà cung cấp không hợp lệ.', 400, 'supplier_invalid');
    if (options.supplierId === privateSupplier) throw permission.supplierError('Nhà cung cấp không thuộc phạm vi cửa hàng.', 403, 'supplier_forbidden');
    if (options.supplierId === failed) throw new Error('Internal fixture database secret must not be returned');
    if (options.supplierId === blocked && (options.operation === 'remove' || options.payload.trang_thai === 'inactive')) {
        throw Object.assign(permission.supplierError('Cửa hàng B còn 2.000.000đ tạm ứng chưa cấn trừ.', 409, 'supplier_blocked'), {
            reasons: [{ code: 'advance', message: 'Còn tạm ứng chưa cấn trừ.' }]
        });
    }
    const deleting = options.operation === 'remove' && options.supplierId === unused;
    const status = options.operation === 'remove' ? 'inactive' : options.payload.trang_thai || (options.supplierId === inactive ? 'inactive' : 'active');
    return { action: deleting ? 'delete' : options.operation === 'remove' || status === 'inactive' ? 'deactivate' : 'update',
        code: deleting ? 'supplier_deleted' : status === 'inactive' ? 'supplier_deactivated' : 'supplier_updated',
        name: 'NCC ' + options.supplierId, message: deleting ? 'Đã xóa NCC chưa sử dụng.' : 'Đã cập nhật nhà cung cấp.',
        data: deleting ? null : { _id: options.supplierId, ten_ncc: 'NCC ' + options.supplierId, trang_thai: status } };
}
function load(relative, dependencies) {
    const module = { exports: {} };
    vm.runInNewContext(fs.readFileSync(path.join(root, relative), 'utf8'), {
        module, exports: module.exports, URLSearchParams, console,
        require(name) { assert(Object.hasOwn(dependencies, name), 'Unexpected test dependency ' + name); return dependencies[name]; }
    }, { filename: relative });
    return module.exports;
}
const crud = load('controllers/nhacungcapcontroller/crud.controller.js', {
    './helpers/common.helper': common,
    '../../services/supplierLifecycle.service': { mutateSupplier },
    '../../utils/supplierPermission': permission
});
const router = load('routes/nhaCungCap.js', {
    express, multer: require('multer'), '../middlewares/auth.middleware': auth,
    '../controllers/nhacungcapcontroller': new Proxy(crud, { get: (target, name) => target[name] || ((_req, res) => res.sendStatus(204)) })
});

async function main() {
    const app = express(); app.use(express.json()); app.use(express.urlencoded({ extended: false }));
    app.use((req, _res, next) => {
        const role = req.get('x-test-role');
        req.isAuthenticated = () => Boolean(role);
        req.user = role ? { vai_tro: role, trang_thai: req.get('x-test-status') || 'active', cua_hang_id: storeId } : null;
        req.session = req.get('x-test-store') ? { cua_hang_id: req.get('x-test-store') } : fixtureSession;
        next();
    });
    app.use('/nha-cung-cap', router);
    app.use((error, _req, res, _next) => res.status(500).json({ message: error.message }));
    const server = app.listen(0, '127.0.0.1');
    try {
        await once(server, 'listening');
        const baseUrl = 'http://127.0.0.1:' + server.address().port;
        async function post(url, body = {}, { role = 'admin', status, store, json = true } = {}) {
            return fetch(baseUrl + url, { method: 'POST', redirect: 'manual', headers: {
                'content-type': 'application/json', ...(json ? { accept: 'application/json' } : {}),
                ...(role ? { 'x-test-role': role } : {}), ...(status ? { 'x-test-status': status } : {}), ...(store ? { 'x-test-store': store } : {})
            }, body: JSON.stringify(body) });
        }
        const removeUrl = '/nha-cung-cap/' + used + '/delete';
        for (const options of [{ role: '' }, { role: 'nhan_vien' }, { status: 'inactive' }, { store: 'bad-store' }]) {
            for (const [url, body] of [[removeUrl, {}], ['/nha-cung-cap/delete-selected', { ids: [used] }],
                ['/nha-cung-cap/' + used + '/update', { ten_ncc: 'NCC', trang_thai: 'inactive' }]]) {
                const response = await post(url, body, options);
                assert([401, 403].includes(response.status));
            }
        }
        assert.equal(calls.length, 0, 'Authorization and valid working-store checks precede all lifecycle calls');
        assert.equal((await post('/nha-cung-cap/' + privateSupplier + '/delete')).status, 403);
        assert.equal(calls.at(-1).storeId, storeId);
        assert.equal((await post('/nha-cung-cap/not-an-id/delete')).status, 400);
        assert.equal((await post('/nha-cung-cap/' + blocked + '/delete')).status, 409);
        let response = await post('/nha-cung-cap/' + blocked + '/update', { ten_ncc: 'NCC', trang_thai: 'inactive' });
        assert.equal(response.status, 409);
        const denied = await response.json(); assert.match(denied.message, /Cửa hàng B/); assert.equal(denied.reasons.length, 1);
        const previousCalls = calls.length;
        assert.equal((await post('/nha-cung-cap/' + used + '/update', { ten_ncc: 'NCC', trang_thai: 'wrong' })).status, 400);
        assert.equal(calls.length, previousCalls);
        response = await post('/nha-cung-cap/' + inactive + '/update', { ten_ncc: 'Tên mới', ghi_chu: 'Ghi chú', tong_no: 999,
            tong_mua: 888, cua_hang_id: foreignStoreId, __v: 99, $set: { trang_thai: 'inactive' } });
        assert.equal(response.status, 200); assert.equal((await response.json()).data.trang_thai, 'inactive');
        const payload = calls.at(-1).payload;
        for (const field of ['trang_thai', 'tong_no', 'tong_mua', 'cua_hang_id', '__v', '$set']) assert.equal(Object.hasOwn(payload, field), false, field);
        assert.equal(calls.at(-1).storeId, storeId, 'Forged body store cannot replace authenticated scope');
        response = await post('/nha-cung-cap/' + inactive + '/update', { ten_ncc: 'NCC', trang_thai: 'active' }, { role: 'super_admin' });
        assert.equal(response.status, 200); assert.equal((await response.json()).data.trang_thai, 'active');
        response = await post('/nha-cung-cap/' + unused + '/delete');
        assert.equal(response.status, 200); assert.equal((await response.json()).action, 'delete');
        response = await post(removeUrl); assert.equal((await response.json()).action, 'deactivate');

        const selection = [unused, used, blocked, unused, 'not-an-id', failed, privateSupplier];
        const beforeBulk = calls.length;
        response = await post('/nha-cung-cap/delete-selected', { ids: selection });
        assert.equal(response.status, 200); const batch = await response.json();
        assert.deepEqual(batch.counts, { deleted: 1, deactivated: 1, blocked: 4 });
        assert.equal(batch.results.length, 6); assert.equal(calls.length - beforeBulk, 6, 'Deduplicate supplier IDs before independent mutation');
        assert.equal(batch.results.find(row => row.supplierId === failed).action, 'blocked');
        assert.doesNotMatch(batch.results.find(row => row.supplierId === failed).message, /secret/);
        assert.equal(batch.results.find(row => row.supplierId === blocked).reasons.length, 1);
        response = await post('/nha-cung-cap/delete-selected', { ids: [] }); assert.equal(response.status, 400);
        fixtureSession = { cua_hang_id: storeId };
        response = await post('/nha-cung-cap/delete-selected', { ids: [unused, used, blocked] }, { json: false });
        assert.equal(response.status, 302);
        assert.match(response.headers.get('location'), /success=supplier_bulk_processed/);
        assert.match(response.headers.get('location'), /deleted=1/); assert.match(response.headers.get('location'), /deactivated=1/); assert.match(response.headers.get('location'), /blocked=1/);
        assert.equal(fixtureSession.supplierLifecycleResults.length, 3);
        assert.equal(fixtureSession.supplierLifecycleResults[2].action, 'blocked');
        response = await post('/nha-cung-cap/' + used + '/update', { ten_ncc: 'NCC', trang_thai: 'inactive' }, { json: false });
        assert.match(response.headers.get('location'), /#s-/);
        response = await post('/nha-cung-cap/' + unused + '/delete', {}, { json: false }); assert.doesNotMatch(response.headers.get('location'), /#s-/);
        response = await post('/nha-cung-cap/add', { ten_ncc: 'NCC mới', cua_hang_id: foreignStoreId, tong_no: 500, tong_mua: 100 });
        assert.equal(response.status, 302); assert.equal(created.length, 1);
        assert.equal(Object.hasOwn(created[0], 'cua_hang_id'), false); assert.equal(Object.hasOwn(created[0], 'tong_no'), false);

        const appSource = fs.readFileSync(path.join(root, 'app.js'), 'utf8');
        const disabled = vm.runInNewContext('(' + appSource.match(/function isDisabledDeleteOrTrashRequest\(req\) \{[\s\S]*?\n\}/)[0] + ')');
        for (const path of ['/nha-cung-cap/' + unused + '/delete', '/nha-cung-cap/delete-selected',
            '/nha-cung-cap/address-types/' + used + '/delete', '/khach-hang/address-types/' + used + '/delete']) assert.equal(disabled({ method: 'POST', path }), false);
        for (const [method, path] of [['DELETE', '/nha-cung-cap/' + unused], ['GET', '/nha-cung-cap/' + unused + '/delete'],
            ['POST', '/nha-cung-cap/groups/' + used + '/delete'], ['GET', '/nha-cung-cap/address-types/' + used + '/delete'],
            ['POST', '/nha-cung-cap/address-types/not-an-id/delete'],
            ['POST', '/nhap-hang/' + used + '/delete'], ['POST', '/thung-rac']]) assert.equal(disabled({ method, path }), true, path);
        assert.equal(disabled({ method: 'POST', path: '/cua-hang/' + storeId + '/delete' }), false);
        assert.equal(disabled({ method: 'POST', path: '/cua-hang/' + storeId + '/warehouse/' + used + '/delete' }), false);
        console.log('PASS supplier CRUD/routes: authentication/roles/store scope, private supplier denial, direct inactive validation, metadata/status preservation, reactivation/whitelist, mixed independent bulk with dedup+errors, per-row session feedback, narrow delete exceptions and warehouse/store preservation; no DB.');
    } finally { await new Promise(resolve => server.close(resolve)); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
