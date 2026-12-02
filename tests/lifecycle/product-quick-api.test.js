const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const express = require('express');
const mongoose = require('mongoose');
const { once } = require('node:events');
const auth = require('../../middlewares/auth.middleware');
const permission = require('../../utils/productPermission');

// Actual purchase quick-product controller and apiHangHoaNhap routes, with
// memory lifecycle/model collaborators. Never import app/environment/database.
const root = path.resolve(__dirname, '../..');
const id = n => String(n).padStart(24, '0');
const A = id(1), B = id(2), inactive = id(11), used = id(12), blocked = id(13), unused = id(14), shared = id(15), foreign = id(16);
const products = [
    { _id: inactive, cua_hang_id: A, trang_thai: 'inactive', ten_hang: 'Hàng đã ngừng' },
    { _id: used, cua_hang_id: A, trang_thai: 'active', ten_hang: 'Hàng đã sử dụng' },
    { _id: blocked, cua_hang_id: A, trang_thai: 'active', ten_hang: 'Hàng còn tồn' },
    { _id: unused, cua_hang_id: A, trang_thai: 'active', ten_hang: 'Hàng chưa sử dụng' },
    { _id: shared, cua_hang_id: null, trang_thai: 'inactive', ten_hang: 'Hàng dùng chung' },
    { _id: foreign, cua_hang_id: B, trang_thai: 'active', ten_hang: 'Hàng riêng B' }
];
const calls = { mutations: [], reads: [], writes: [] };
const ref = value => String(value && value._id || value || '');
const matches = (row, filter) => Object.entries(filter).every(([key, value]) => {
    if (key === '$or') return value.some(branch => matches(row, branch));
    return value == null ? row[key] == null : ref(row[key]) === ref(value);
});
const clone = value => JSON.parse(JSON.stringify(value));
const HangHoa = {
    findOne(filter) { calls.reads.push(clone(filter)); const row = products.find(item => matches(item, filter)) || null;
        return { populate() { return this; }, lean: async () => clone(row) }; },
    updateOne() { throw new Error('Quick API must never bypass lifecycle with direct updateOne'); },
    findById() { throw new Error('Quick update result must use scoped product lookup'); },
    findByIdAndUpdate() { throw new Error('Quick API must never bypass lifecycle with direct update'); },
    deleteOne() { throw new Error('Explicit inactive must never delete unused products'); }
};
async function mutateProduct(options) {
    calls.mutations.push(options);
    assert.equal(options.operation, 'update', 'Every quick status change is an explicit update, never remove');
    const product = products.find(row => matches(row, permission.productAccessFilter(options.productId, options.storeId)));
    if (!product) throw permission.productError('Không tìm thấy hàng hóa trong phạm vi cửa hàng.', 404, 'product_not_found');
    if (options.productId === blocked && options.payload.trang_thai === 'inactive') {
        throw Object.assign(permission.productError('Kho B còn 2 đơn vị hoặc chứng từ chờ xử lý.', 409, 'product_blocked'), {
            reasons: [{ code: 'stock', message: 'Hàng hóa được giữ nguyên do còn tồn.' }]
        });
    }
    const deactivating = product.trang_thai !== 'inactive' && options.payload.trang_thai === 'inactive';
    Object.assign(product, options.payload); calls.writes.push(clone(options.payload));
    return { data: clone(product), action: deactivating ? 'deactivate' : 'update',
        message: deactivating ? 'Đã ngừng kinh doanh, giữ nguyên lịch sử.' : 'Đã cập nhật hàng hóa.' };
}
function load(relative, dependencies) {
    const module = { exports: {} };
    vm.runInNewContext(fs.readFileSync(path.join(root, relative), 'utf8'), {
        module, exports: module.exports, console,
        require(name) { assert(Object.hasOwn(dependencies, name), 'Unexpected quick API dependency ' + name); return dependencies[name]; }
    }, { filename: relative });
    return module.exports;
}
const controllerPath = 'controllers/nhapHang.controller.js';
const dependencies = Object.fromEntries([...fs.readFileSync(path.join(root, controllerPath), 'utf8').matchAll(/require\('([^']+)'\)/g)].map(match => [match[1], {}]));
Object.assign(dependencies, { mongoose, path, '../models/kiot.model': { HangHoa },
    '../services/productLifecycle.service': { mutateProduct }, '../utils/productPermission': permission });
const controller = load(controllerPath, dependencies);
const router = load('routes/apiHangHoaNhap.js', { express, '../middlewares/auth.middleware': auth, '../controllers/nhapHang.controller': controller });

async function main() {
    const app = express(); app.use(express.json());
    app.use((req, _res, next) => {
        const role = req.get('x-test-role') || 'admin'; req.isAuthenticated = () => role !== 'logged-out';
        req.user = role === 'logged-out' ? null : { vai_tro: role, trang_thai: req.get('x-test-status') || 'active', cua_hang_id: A };
        req.session = { cua_hang_id: req.get('x-test-store') || A }; next();
    });
    app.use('/api/hang-hoa-nhap', router);
    app.use((_error, _req, res, _next) => res.status(500).json({ success: false, message: 'Thao tác không thành công.' }));
    const server = app.listen(0, '127.0.0.1');
    try {
        await once(server, 'listening'); const base = 'http://127.0.0.1:' + server.address().port;
        async function request(productId, action, body = {}, { method = 'POST', role, status, storeId } = {}) {
            return fetch(base + '/api/hang-hoa-nhap/' + productId + '/' + action, { method, headers: {
                accept: 'application/json', 'content-type': 'application/json', ...(role ? { 'x-test-role': role } : {}),
                ...(status ? { 'x-test-status': status } : {}), ...(storeId ? { 'x-test-store': storeId } : {})
            }, body: JSON.stringify(body) });
        }
        for (const options of [{ role: 'logged-out' }, { role: 'nhan_vien' }, { status: 'inactive' }, { storeId: 'bad-store' }]) {
            for (const [action, method] of [['quick-update', 'POST'], ['quick-update', 'PUT'], ['inactive', 'POST']]) {
                const response = await request(used, action, { ten_hang: 'Forged', trang_thai: 'inactive' }, { ...options, method });
                assert([401, 403].includes(response.status));
            }
        }
        assert.equal(calls.mutations.length, 0); assert.equal(calls.writes.length, 0); assert.equal(calls.reads.length, 0);
        for (const action of ['quick-update', 'inactive']) {
            assert.equal((await request('bad-id', action, { ten_hang: 'Tên' })).status, 400);
            assert.equal((await request(foreign, action, { ten_hang: 'Forged', trang_thai: 'inactive', cua_hang_id: B })).status, 404);
        }
        assert.equal(calls.writes.length, 0); assert.equal(calls.reads.length, 0, 'Private product denial must precede result reads');
        let response = await request(inactive, 'quick-update', { ten_hang: 'Tên sửa', cua_hang_id: B, nha_cung_cap_id: id(50),
            ngung_kinh_doanh_at: '2099-01-01', ton_kho: 99, ma_hang: 'FORGED', __v: 9, $set: { trang_thai: 'active' } });
        assert.equal(response.status, 200); let result = await response.json(); assert.equal(result.success, true);
        assert.equal(result.item.ten_hang, 'Tên sửa'); assert.equal(result.item.trang_thai, 'inactive');
        const mutation = calls.mutations.at(-1);
        for (const field of ['trang_thai', 'cua_hang_id', 'nha_cung_cap_id', 'ngung_kinh_doanh_at', 'ton_kho', 'ma_hang', '__v', '$set']) assert.equal(Object.hasOwn(mutation.payload, field), false, field);
        assert.equal(mutation.storeId, A); assert.equal(calls.reads.at(-1).$or[0].cua_hang_id, A);
        const beforeInvalid = calls.mutations.length;
        for (const status of ['wrong', '', null, ['inactive']]) {
            assert.equal((await request(used, 'quick-update', { ten_hang: 'Tên', trang_thai: status })).status, 400);
        }
        assert.equal((await request(used, 'quick-update', { ten_hang: '' })).status, 400);
        assert.equal(calls.mutations.length, beforeInvalid);
        for (const [action, method] of [['quick-update', 'POST'], ['quick-update', 'PUT'], ['inactive', 'POST']]) {
            response = await request(blocked, action, { ten_hang: 'Tên', trang_thai: 'inactive' }, { method });
            assert.equal(response.status, 409); result = await response.json(); assert.equal(result.success, false);
            assert.match(result.message, /Kho B/); assert.equal(result.reasons.length, 1);
        }
        assert.equal(products.find(row => row._id === blocked).trang_thai, 'active');
        response = await request(used, 'quick-update', { ten_hang: 'Tên', trang_thai: 'inactive' }, { method: 'PUT' });
        assert.equal(response.status, 200); result = await response.json(); assert.equal(result.action, 'deactivate'); assert.equal(result.item.trang_thai, 'inactive');
        response = await request(inactive, 'quick-update', { ten_hang: 'Kích hoạt lại', trang_thai: 'active' }, { role: 'super_admin' });
        assert.equal(response.status, 200); assert.equal((await response.json()).item.trang_thai, 'active');
        response = await request(unused, 'inactive', { trang_thai: 'active', cua_hang_id: B });
        assert.equal(response.status, 200); result = await response.json(); assert.equal(result.action, 'deactivate');
        assert.equal(result.item._id, unused); assert.equal(result.item.trang_thai, 'inactive');
        assert.equal(calls.mutations.at(-1).operation, 'update'); assert.deepEqual(clone(calls.mutations.at(-1).payload), { trang_thai: 'inactive' });
        response = await request(shared, 'quick-update', { ten_hang: 'Tên dùng chung' }); assert.equal(response.status, 200);
        assert.equal((await response.json()).item.trang_thai, 'inactive');
        response = await request(foreign, 'quick-update', { ten_hang: 'Tên B' }, { storeId: B }); assert.equal(response.status, 200);
        assert.equal(calls.mutations.at(-1).storeId, B);
        console.log('PASS purchase quick product APIs: actual POST/PUT routes enforce lifecycle mutation/scope/auth, omitted status preserves inactive, explicit inactive validates stock/pending and never deletes unused products, reactivation, whitelist and scoped populated response; no DB.');
    } finally { await new Promise(resolve => server.close(resolve)); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
