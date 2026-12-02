const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { once } = require('node:events');
const express = require('express');
const mongoose = require('mongoose');
const auth = require('../../middlewares/auth.middleware');
const permission = require('../../utils/productPermission');

// Actual group controller, wrappers, routes, auth and global delete exception.
// Lifecycle collaborators below are memory-only; real persistence/concurrency
// is exercised separately inside the temporary replica-set harness.
const root = path.resolve(__dirname, '../..');
const id = value => String(value).padStart(24, '0');
const A = id(1), B = id(2);
const calls = [];
const clone = value => JSON.parse(JSON.stringify(value));
const rows = new Map([
    [id(10), { _id: id(10), cua_hang_id: A, ma_nhom_hang: 'NH10', ten_nhom_hang: 'Nhóm chưa dùng', trang_thai: 'active', count: 0 }],
    [id(11), { _id: id(11), cua_hang_id: A, ma_nhom_hang: 'NH11', ten_nhom_hang: 'Nhóm ba hàng', trang_thai: 'active', count: 3 }],
    [id(12), { _id: id(12), cua_hang_id: A, ma_nhom_hang: 'NH12', ten_nhom_hang: 'Nhóm cũ', trang_thai: 'inactive', count: 1 }],
    [id(13), { _id: id(13), cua_hang_id: A, ma_nhom_hang: 'NH13', ten_nhom_hang: 'Nhóm cũ trống', trang_thai: 'inactive', count: 0 }],
    [id(14), { _id: id(14), cua_hang_id: null, ma_nhom_hang: 'NH14', ten_nhom_hang: 'Nhóm dùng chung', trang_thai: 'active', count: 2 }],
    [id(15), { _id: id(15), cua_hang_id: B, ma_nhom_hang: 'NH15', ten_nhom_hang: 'Nhóm riêng B', trang_thai: 'active', count: 0 }]
]);
const error = (message, status = 400, code = 'product_group_invalid') => Object.assign(new Error(message), { status, statusCode: status, code });
function find(groupId, storeId) {
    if (!mongoose.isObjectIdOrHexString(groupId)) throw error('Nhóm hàng không hợp lệ.');
    const row = rows.get(String(groupId));
    if (!row || row.cua_hang_id && row.cua_hang_id !== storeId) throw error('Không tìm thấy nhóm hàng trong phạm vi cửa hàng.', 404, 'product_group_not_found');
    return row;
}
const dto = row => ({ ...clone(row), usage: { products: row.count, other: 0, total: row.count },
    action: row.count ? 'deactivate' : 'delete', canDelete: row.count === 0, canReactivate: row.trang_thai === 'inactive' });
const lifecycle = {
    async loadProductGroups(options) {
        calls.push(['list', clone(options)]);
        assert.equal(options.includeInactive, true); assert.equal(options.withUsage, true);
        return [...rows.values()].filter(row => !row.cua_hang_id || row.cua_hang_id === options.storeId).map(dto);
    },
    async inspectProductGroupUsage(options) { calls.push(['preview', clone(options)]); return dto(find(options.groupId, options.storeId)); },
    async createProductGroup(payload, options) {
        calls.push(['create', clone(payload), clone(options)]);
        const name = String(payload.ten_nhom_hang || '').trim();
        if (!name) throw error('Vui lòng nhập tên nhóm hàng.');
        if ([...rows.values()].some(row => row.cua_hang_id === options.storeId && row.ten_nhom_hang.toLowerCase() === name.toLowerCase())) {
            throw error('Tên nhóm hàng đã tồn tại, kể cả nhóm Ngừng sử dụng.', 409, 'duplicate_product_group');
        }
        const row = { _id: id(100 + rows.size), cua_hang_id: options.storeId, ma_nhom_hang: 'NH_NEW', ten_nhom_hang: name, trang_thai: 'active', count: 0 };
        rows.set(row._id, row); return clone(row);
    },
    async mutateProductGroup(options) {
        calls.push([options.operation, clone(options)]);
        const row = find(options.groupId, options.storeId);
        let action = 'update';
        if (options.operation === 'remove') {
            action = row.count ? 'deactivate' : 'delete';
            if (action === 'delete') rows.delete(row._id); else row.trang_thai = 'inactive';
        } else if (options.operation === 'reactivate') { row.trang_thai = 'active'; action = 'reactivate'; }
        else if (options.payload.ten_nhom_hang) row.ten_nhom_hang = String(options.payload.ten_nhom_hang).trim();
        return { ...dto(row), data: action === 'delete' ? null : clone(row), action, message: 'Kết quả ' + action + ' nhóm "' + row.ten_nhom_hang + '".' };
    }
};
function load(relative, dependencies) {
    const module = { exports: {} };
    vm.runInNewContext(fs.readFileSync(path.join(root, relative), 'utf8'), {
        module, exports: module.exports, console, URLSearchParams,
        require(name) { assert(Object.hasOwn(dependencies, name), 'Unexpected group API dependency ' + name); return dependencies[name]; }
    }, { filename: relative });
    return module.exports;
}
const controller = load('controllers/hanghoacontroller/services/productGroup.service.js', {
    '../helpers/common.helper': { shouldRespondJson: req => String(req.get('accept') || '').includes('application/json') || req.get('x-requested-with') === 'XMLHttpRequest' },
    '../../../utils/productPermission': permission,
    '../../../services/productGroupLifecycle.service': lifecycle
});
const wrapper = load('controllers/hanghoacontroller/group.controller.js', { './services/productGroup.service': controller });
const proxy = target => new Proxy(target, { get: (object, key) => object[key] || ((_req, res) => res.sendStatus(204)) });
const router = load('routes/hangHoa.js', { express, '../middlewares/auth.middleware': auth,
    '../controllers/hanghoacontroller': proxy(wrapper), '../controllers/phanLoaiHang.controller': proxy({}) });
const appSource = fs.readFileSync(path.join(root, 'app.js'), 'utf8');
const blocker = vm.runInNewContext('(' + appSource.slice(appSource.indexOf('function isDisabledDeleteOrTrashRequest'), appSource.indexOf('function isHeaderStoreDataRequired')) + ')');

async function main() {
    let checks = 0;
    const app = express(); app.use(express.json()); app.use(express.urlencoded({ extended: false }));
    app.use((req, res, next) => {
        if (blocker(req)) return res.status(410).json({ success: false, code: 'DELETE_BLOCKED' });
        const role = req.get('x-test-role') || 'admin'; req.isAuthenticated = () => role !== 'logged-out';
        req.user = role === 'logged-out' ? null : { vai_tro: role, trang_thai: req.get('x-test-status') || 'active', cua_hang_id: A };
        req.session = { cua_hang_id: req.get('x-test-store') || A };
        req.storeHistory = req.get('x-test-history') === 'yes'; next();
    });
    app.use('/hang-hoa', router);
    app.use((err, _req, res, _next) => res.status(500).json({ success: false, message: err.message }));
    const server = app.listen(0, '127.0.0.1');
    try {
        await once(server, 'listening'); const base = 'http://127.0.0.1:' + server.address().port;
        async function request(suffix = '', body, options = {}) {
            return fetch(base + '/hang-hoa' + suffix, { method: options.method || (body == null ? 'GET' : 'POST'), redirect: 'manual', headers: {
                'content-type': 'application/json', ...(options.html ? { accept: 'text/html' } : { accept: 'application/json' }),
                ...(options.role ? { 'x-test-role': options.role } : {}), ...(options.status ? { 'x-test-status': options.status } : {}),
                ...(options.storeId ? { 'x-test-store': options.storeId } : {}), ...(options.history ? { 'x-test-history': 'yes' } : {})
            }, ...(body == null ? {} : { body: JSON.stringify(body) }) });
        }
        async function verify(name, work) { await work(); checks++; console.log('PASS ' + name); }
        await verify('group routes reject unauthenticated, inactive, unprivileged and invalid-store callers before lifecycle access', async () => {
            for (const options of [{ role: 'logged-out' }, { role: 'nhan_vien' }, { status: 'inactive' }, { storeId: 'invalid' }]) {
                for (const [suffix, body] of [['/groups', null], ['/groups/' + id(11) + '/deletion-preview', null], ['/groups/add', {}],
                    ['/groups/' + id(11) + '/update', {}], ['/groups/' + id(11) + '/delete', {}], ['/groups/' + id(12) + '/reactivate', {}]]) {
                    assert([401, 403].includes((await request(suffix, body, options)).status));
                }
            }
            assert.equal(calls.length, 0);
        });
        await verify('management lists retain inactive groups and counts while selection groups contain active only', async () => {
            const payload = await (await request('/groups')).json();
            assert.equal(payload.success, true); assert(payload.groups.every(row => row.trang_thai === 'active'));
            assert(payload.managementGroups.some(row => row._id === id(12) && row.usage.products === 1));
            assert.equal(payload.managementGroups.some(row => row._id === id(15)), false);
            assert(payload.managementGroups.some(row => row._id === id(14)));
        });
        await verify('preview is read-only and distinguishes unused deletion from used deactivation', async () => {
            const before = clone([...rows]);
            for (const [groupId, action] of [[id(10), 'delete'], [id(11), 'deactivate'], [id(12), 'deactivate'], [id(13), 'delete']]) {
                const payload = await (await request('/groups/' + groupId + '/deletion-preview')).json();
                assert.equal(payload.data.action, action); assert.deepEqual(payload.inspection, payload.data);
            }
            assert.deepEqual(clone([...rows]), before);
        });
        await verify('private foreign IDs and malformed preview/update IDs return controlled errors without writes', async () => {
            const before = clone([...rows]);
            for (const operation of ['delete', 'reactivate', 'update']) assert.equal((await request('/groups/' + id(15) + '/' + operation, { cua_hang_id: A })).status, 404);
            assert.equal((await request('/groups/not-an-id/deletion-preview')).status, 400);
            assert.equal((await request('/groups/not-an-id/update', {})).status, 400);
            assert.deepEqual(clone([...rows]), before);
        });
        await verify('inactive store history can read management/preview but cannot mutate any group', async () => {
            assert.equal((await request('/groups', null, { history: true })).status, 200);
            assert.equal((await request('/groups/' + id(11) + '/deletion-preview', null, { history: true })).status, 200);
            const before = calls.length;
            for (const [suffix, body] of [['/groups/add', { ten_nhom_hang: 'Cấm ghi' }], ['/groups/' + id(11) + '/delete', {}],
                ['/groups/' + id(11) + '/update', {}], ['/groups/' + id(12) + '/reactivate', {}]]) {
                assert.equal((await request(suffix, body, { history: true })).status, 403);
            }
            assert.equal(calls.length, before);
        });
        await verify('unused deletion returns the actual delete result and refreshes both list contracts', async () => {
            const payload = await (await request('/groups/' + id(10) + '/delete', { cua_hang_id: B })).json();
            assert.equal(payload.success, true); assert.equal(payload.action, 'delete'); assert.equal(payload.data, null);
            assert.equal(rows.has(id(10)), false); assert.equal(payload.managementGroups.some(row => row._id === id(10)), false);
            const call = calls.findLast(row => row[0] === 'remove'); assert.equal(call[1].storeId, A);
        });
        await verify('used deletion deactivates, keeps referenced group manageable and excludes it from new choices', async () => {
            const payload = await (await request('/groups/' + id(11) + '/delete', {})).json();
            assert.equal(payload.action, 'deactivate'); assert.equal(payload.usage.products, 3);
            assert.equal(payload.groups.some(row => row._id === id(11)), false);
            assert(payload.managementGroups.some(row => row._id === id(11) && row.trang_thai === 'inactive'));
            assert.equal((await (await request('/groups/' + id(11) + '/delete', {})).json()).action, 'deactivate');
        });
        await verify('explicit reactivation preserves identity and returns the group to active choices', async () => {
            const before = clone(rows.get(id(12)));
            const payload = await (await request('/groups/' + id(12) + '/reactivate', { ten_nhom_hang: 'Không đổi', ma_nhom_hang: 'FAKE', cua_hang_id: B })).json();
            assert.equal(payload.action, 'reactivate'); assert.equal(payload.selectedId, id(12));
            assert(payload.groups.some(row => row._id === id(12))); assert.equal(rows.get(id(12)).ten_nhom_hang, before.ten_nhom_hang);
            assert.equal(rows.get(id(12)).ma_nhom_hang, before.ma_nhom_hang); assert.equal(rows.get(id(12)).cua_hang_id, A);
        });
        await verify('inactive unused deletion succeeds and fresh source usage overrides an older unused preview', async () => {
            assert.equal((await (await request('/groups/' + id(13) + '/delete', {})).json()).action, 'delete');
            const fresh = id(20); rows.set(fresh, { _id: fresh, cua_hang_id: A, ma_nhom_hang: 'NH20', ten_nhom_hang: 'Đổi sau xem trước', trang_thai: 'active', count: 0 });
            assert.equal((await (await request('/groups/' + fresh + '/deletion-preview')).json()).data.action, 'delete');
            rows.get(fresh).count = 1;
            assert.equal((await (await request('/groups/' + fresh + '/delete', { action: 'delete', usedCount: 0 })).json()).action, 'deactivate');
            assert(rows.has(fresh));
        });
        await verify('shared group mutation checks all reported references without adopting another owner', async () => {
            const payload = await (await request('/groups/' + id(14) + '/delete', { cua_hang_id: B })).json();
            assert.equal(payload.action, 'deactivate'); assert.equal(payload.usage.products, 2); assert.equal(rows.get(id(14)).cua_hang_id, null);
        });
        await verify('existing add/update JSON and HTML behavior remains compatible and inactive duplicate names return conflict', async () => {
            assert.equal((await request('/groups/add', { ten_nhom_hang: rows.get(id(11)).ten_nhom_hang.toUpperCase() })).status, 409);
            const added = await (await request('/groups/add', { ten_nhom_hang: 'Mới API', cua_hang_id: B })).json();
            assert.equal(added.action, 'create'); assert.equal(added.data.cua_hang_id, A); assert.equal(added.selectedId, added.data._id);
            const response = await request('/groups/' + added.data._id + '/update', { ten_nhom_hang: 'Sửa API' }, { html: true });
            assert.equal(response.status, 302); assert.match(response.headers.get('location'), /success=product_group_update/);
            assert.equal(rows.get(added.data._id).ten_nhom_hang, 'Sửa API');
        });
        await verify('only the exact POST group delete path is exempted from the global delete blocker', async () => {
            for (const [method, suffix] of [['DELETE', '/groups/' + id(11) + '/delete'], ['POST', '/groups/bad-id/delete'],
                ['POST', '/groups/' + id(11) + '/delete/extra'], ['POST', '/units/' + id(11) + '/delete'],
                ['POST', '/thuoc-tinh/' + id(11) + '/delete'], ['POST', '/trash'], ['DELETE', '/anything']]) {
                assert.equal((await request(suffix, {}, { method })).status, 410, method + ' ' + suffix);
            }
        });
        console.log(`RESULT: ${checks} product group API checks passed; actual routes/controllers/auth/global blocker with memory lifecycle data only.`);
    } finally { await new Promise(resolve => server.close(resolve)); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
