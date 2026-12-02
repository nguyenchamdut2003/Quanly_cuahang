const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const express = require('express');
const mongoose = require('mongoose');
const { once } = require('node:events');
const permission = require('../../utils/addressTypePermission');
const auth = require('../../middlewares/auth.middleware');
const root = path.resolve(__dirname, '../..');
const id = value => String(value).padStart(24, '0');
const rows = new Map([
    [id(1), { _id: id(1), ma_loai: 'khac', ten_loai: 'Khác', trang_thai: 'active', usage: { customers: 0, suppliers: 0, total: 0 } }],
    [id(2), { _id: id(2), ma_loai: 'unused', ten_loai: 'Kho phụ', trang_thai: 'active', usage: { customers: 0, suppliers: 0, total: 0 } }],
    [id(3), { _id: id(3), ma_loai: 'both', ten_loai: 'Kho giao hàng', trang_thai: 'active', usage: { customers: 5, suppliers: 3, total: 8 } }],
    [id(4), { _id: id(4), ma_loai: 'retired', ten_loai: 'Kho cũ', trang_thai: 'inactive', usage: { customers: 0, suppliers: 2, total: 2 } }]
]);
const calls = [];
function load(file, dependencies) {
    const module = { exports: {} };
    vm.runInNewContext(fs.readFileSync(path.join(root, file), 'utf8'), {
        module, exports: module.exports, console, URLSearchParams,
        require(name) { assert(Object.hasOwn(dependencies, name), 'Unexpected dependency ' + name); return dependencies[name]; }
    }, { filename: file });
    return module.exports;
}
function find(typeId) {
    if (!mongoose.isObjectIdOrHexString(typeId)) throw permission.addressTypeError('ID không hợp lệ.', 400);
    const row = rows.get(typeId);
    if (!row) throw permission.addressTypeError('Không tìm thấy loại địa chỉ.', 404);
    return row;
}
function inspect(row) {
    return { ...row, addressTypeId: row._id, code: row.ma_loai, status: row.trang_thai,
        action: row.ma_loai === 'khac' ? 'blocked' : row.usage.total ? 'deactivate' : 'delete', reasons: [] };
}
const lifecycle = {
    async loadAddressTypes(options) {
        return [...rows.values()].filter(row => options.includeInactive || row.trang_thai === 'active').map(inspect);
    },
    async inspectAddressTypeUsage({ addressTypeId }) { calls.push(['preview', addressTypeId]); return inspect(find(addressTypeId)); },
    async createAddressType(body) {
        calls.push(['create', body]);
        if ([...rows.values()].some(row => row.ma_loai === body.ma_loai || row.ten_loai === body.ten_loai)) {
            throw Object.assign(new Error('Fixture duplicate'), { code: 11000 });
        }
        const row = { _id: id(50 + rows.size), ...body, trang_thai: 'active', usage: { customers: 0, suppliers: 0, total: 0 } };
        rows.set(row._id, row); return row;
    },
    async mutateAddressType({ addressTypeId, operation, payload }) {
        calls.push([operation, addressTypeId, payload]);
        const row = find(addressTypeId);
        if (row.ma_loai === 'khac' && operation !== 'reactivate') throw permission.addressTypeError('Không thể xóa hoặc ngừng sử dụng loại địa chỉ mặc định "Khác".', 409, 'default_address_type');
        if (payload.ma_loai && payload.ma_loai !== row.ma_loai) throw permission.addressTypeError('Không thể đổi mã.', 409);
        let action = 'update';
        if (operation === 'remove') {
            action = row.usage.total ? 'deactivate' : 'delete';
            if (action === 'delete') rows.delete(row._id); else row.trang_thai = 'inactive';
        } else if (operation === 'reactivate') { action = 'reactivate'; row.trang_thai = 'active'; }
        else {
            if (payload.trang_thai === 'active' && row.trang_thai === 'inactive') throw permission.addressTypeError('Vui lòng dùng Kích hoạt lại.', 409);
            if (payload.ten_loai) row.ten_loai = payload.ten_loai;
        }
        return { ...inspect(row), data: action === 'delete' ? null : row, action, message: 'Kết quả ' + action };
    }
};
const factory = load('controllers/addressTypeLifecycle.controller.js', {
    '../services/addressTypeLifecycle.service': lifecycle, '../utils/addressTypePermission': permission
});
const customers = load('controllers/khachhangcontroller/addressType.controller.js', { '../addressTypeLifecycle.controller': factory });
const suppliers = load('controllers/nhacungcapcontroller/addressType.controller.js', { '../addressTypeLifecycle.controller': factory });
const proxy = target => new Proxy(target, { get: (obj, name) => obj[name] || ((_req, res) => res.sendStatus(204)) });
const multer = require('multer');
const customerRouter = load('routes/khachHang.js', { express, multer, '../middlewares/auth.middleware': auth, '../controllers/khachhangcontroller': proxy(customers) });
const supplierRouter = load('routes/nhaCungCap.js', { express, multer, '../middlewares/auth.middleware': auth, '../controllers/nhacungcapcontroller': proxy(suppliers) });
const appSource = fs.readFileSync(path.join(root, 'app.js'), 'utf8');
const blocker = vm.runInNewContext('(' + appSource.slice(appSource.indexOf('function isDisabledDeleteOrTrashRequest'), appSource.indexOf('function isHeaderStoreDataRequired')) + ')');

async function main() {
    const app = express(); app.use(express.json()); app.use(express.urlencoded({ extended: false }));
    app.use((req, res, next) => {
        if (blocker(req)) return res.status(410).json({ success: false });
        const role = req.get('x-test-role');
        req.isAuthenticated = () => Boolean(role);
        req.user = role ? { vai_tro: role, trang_thai: req.get('x-test-status') || 'active' } : null;
        req.storeHistory = req.get('x-test-history') === 'yes'; next();
    });
    app.use('/khach-hang', customerRouter); app.use('/nha-cung-cap', supplierRouter);
    app.use((error, _req, res, _next) => res.status(500).json({ success: false, message: error.message }));
    const server = app.listen(0, '127.0.0.1');
    try {
        await once(server, 'listening'); const base = 'http://127.0.0.1:' + server.address().port;
        async function request(url, body, options = {}) {
            return fetch(base + url, { method: options.method || (body == null ? 'GET' : 'POST'), redirect: 'manual', headers: {
                'content-type': 'application/json', ...(options.html ? {} : { accept: 'application/json' }),
                ...(options.role === '' ? {} : { 'x-test-role': options.role || 'admin' }),
                ...(options.status ? { 'x-test-status': options.status } : {}), ...(options.history ? { 'x-test-history': 'yes' } : {})
            }, ...(body == null ? {} : { body: JSON.stringify(body) }) });
        }
        for (const page of ['/khach-hang', '/nha-cung-cap']) {
            for (const options of [{ role: '' }, { role: 'nhan_vien' }, { status: 'inactive' }, { history: true }]) {
                for (const [suffix, body] of [['', null], ['/add', {}], ['/' + id(3) + '/preview', {}], ['/' + id(3) + '/update', {}], ['/' + id(3) + '/delete', {}], ['/' + id(4) + '/reactivate', {}]]) {
                    const response = await request(page + '/address-types' + suffix, body, options);
                    assert([401, 403].includes(response.status));
                }
            }
        }
        assert.equal(calls.length, 0);
        let data = await (await request('/khach-hang/address-types')).json();
        assert.equal(data.addressTypeManagement.length, 4); assert.equal(data.addressTypes.length, 3);
        assert.equal(data.addressTypesAll.find(row => row.ma_loai === 'retired').ten_loai, 'Kho cũ');
        const before = JSON.stringify([...rows.values()]);
        data = await (await request('/khach-hang/address-types/' + id(3) + '/preview', {})).json();
        assert.equal(data.action, 'deactivate'); assert.equal(data.usage.total, 8); assert.equal(JSON.stringify([...rows.values()]), before);
        assert.equal((await request('/nha-cung-cap/address-types/' + id(1) + '/delete', {})).status, 409);
        assert.equal((await request('/khach-hang/address-types/' + id(1) + '/update', { trang_thai: 'inactive' })).status, 409);
        assert.equal((await request('/khach-hang/address-types/' + id(1) + '/reactivate', {})).status, 200);
        assert.equal((await request('/khach-hang/address-types/no-id/preview', {})).status, 400);
        assert.equal((await request('/khach-hang/address-types/' + id(999) + '/delete', {})).status, 404);
        data = await (await request('/khach-hang/address-types/' + id(2) + '/delete', {})).json(); assert.equal(data.action, 'delete');
        data = await (await request('/khach-hang/address-types/' + id(3) + '/delete', {})).json(); assert.equal(data.action, 'deactivate');
        data = await (await request('/nha-cung-cap/address-types')).json();
        assert.equal(data.addressTypeManagement.find(row => row.ma_loai === 'both').trang_thai, 'inactive');
        data = await (await request('/nha-cung-cap/address-types/' + id(4) + '/update', { ten_loai: 'Kho cũ đổi tên' })).json();
        assert.equal(data.data.trang_thai, 'inactive');
        assert.equal((await request('/nha-cung-cap/address-types/' + id(4) + '/update', { trang_thai: 'active' })).status, 409);
        assert.equal((await request('/khach-hang/address-types/add', { ma_loai: 'retired', ten_loai: 'Trùng loại cũ' })).status, 409);
        data = await (await request('/nha-cung-cap/address-types/' + id(4) + '/reactivate', {})).json(); assert.equal(data.action, 'reactivate');
        assert.ok(data.addressTypes.some(row => row.ma_loai === 'retired'));
        rows.get(id(4)).usage = { customers: 0, suppliers: 0, total: 0 };
        const response = await request('/nha-cung-cap/address-types/' + id(4) + '/delete', {}, { html: true });
        assert.equal(response.status, 302); assert.match(response.headers.get('location'), /address_type_deleted/);
        for (const [method, url] of [['GET', '/khach-hang/address-types/' + id(3) + '/delete'], ['DELETE', '/nha-cung-cap/address-types/' + id(3) + '/delete'],
            ['POST', '/khach-hang/address-types/bad/delete'], ['POST', '/khach-hang/groups/' + id(3) + '/delete'], ['POST', '/hang-hoa/thuoc-tinh/' + id(3) + '/delete'], ['POST', '/khach-hang/' + id(3) + '/delete']]) {
            assert.equal(blocker({ method, path: url }), true, url);
        }
        for (const url of ['/hang-hoa/' + id(3) + '/delete', '/nha-cung-cap/' + id(3) + '/delete', '/cua-hang/' + id(3) + '/delete']) assert.equal(blocker({ method: 'POST', path: url }), false);
        console.log('PASS shared address-type HTTP controllers/routes: permissions, readonly preview, both collections usage DTO, cross-page state, four lifecycle cases, default protection, duplicate inactive, rename/status preservation, explicit reactivation and exact delete exceptions; no DB.');
    } finally { await new Promise(resolve => server.close(resolve)); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
