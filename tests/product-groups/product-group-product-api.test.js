const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { once } = require('node:events');
const express = require('express');
const mongoose = require('mongoose');
const auth = require('../../middlewares/auth.middleware');
const permission = require('../../utils/productPermission');
const assignment = require('../../services/productGroupWriteGuard.service');
const root = path.resolve(__dirname, '../..');
const id = value => String(value).padStart(24, '0');
const A = id(1), B = id(2), active = id(11), inactive = id(12), shared = id(13), foreign = id(14), missing = id(15);
const session = { inTransaction: () => true };
const calls = { reads: [], writes: [], validations: [], mutations: [] };
const clone = value => JSON.parse(JSON.stringify(value));
const groups = new Map([
    [active, { _id: active, cua_hang_id: A, ten_nhom_hang: 'Nhóm active A', trang_thai: 'active' }],
    [inactive, { _id: inactive, cua_hang_id: A, ten_nhom_hang: 'Nhóm inactive A', trang_thai: 'inactive' }],
    [shared, { _id: shared, ten_nhom_hang: 'Nhóm active dùng chung', trang_thai: 'active' }],
    [foreign, { _id: foreign, cua_hang_id: B, ten_nhom_hang: 'Nhóm active B', trang_thai: 'active' }]
]);
const GroupModel = { findById(groupId) {
    calls.reads.push(String(groupId)); return { session(value) { assert.equal(value, session); return this; },
        lean: async () => clone(groups.get(String(groupId)) || null) };
} };
const connection = { model: name => { assert.equal(name, 'NhomHang'); return GroupModel; },
    transaction: async work => work(session) };
const products = new Map([
    [id(50), { _id: id(50), ma_hang: 'HH50', ten_hang: 'Hàng active group', nhom_hang_id: active, trang_thai: 'active', gia_von: 100, gia_co_dinh: 200 }],
    [id(51), { _id: id(51), ma_hang: 'HH51', ten_hang: 'Hàng inactive group', nhom_hang_id: inactive, trang_thai: 'active', gia_von: 100, gia_co_dinh: 200 }],
    [id(52), { _id: id(52), ma_hang: 'HH52', ten_hang: 'Hàng đã ngừng', nhom_hang_id: inactive, trang_thai: 'inactive', gia_von: 100 }],
    [id(53), { _id: id(53), cua_hang_id: B, ma_hang: 'HH53', ten_hang: 'Hàng riêng B', nhom_hang_id: foreign, trang_thai: 'active' }]
]);
const ref = value => String(value && value._id || value || '');
const matches = (row, filter) => Object.entries(filter).every(([key, value]) => key === '$or'
    ? value.some(branch => matches(row, branch)) : value == null ? row[key] == null : ref(row[key]) === ref(value));
const query = row => ({ populate() { return this; }, lean: async () => clone(row) });
let created = 100;
const HangHoa = {
    db: connection,
    async create(data, options) {
        if (Array.isArray(data)) { assert.equal(options.session, session); return Promise.all(data.map(item => this.create(item))); }
        const row = { _id: id(++created), ...clone(data) }; products.set(row._id, row); calls.writes.push(['create', clone(row)]); return clone(row);
    },
    findById(productId) { return query(products.get(String(productId)) || null); },
    findOne(filter) { return query([...products.values()].find(row => matches(row, filter)) || null); }
};
async function validateProductGroupAssignment(options) {
    calls.validations.push({ groupId: ref(options.groupId), previousGroupId: ref(options.previousGroupId), storeId: ref(options.storeId),
        isNew: options.isNew, session: options.session });
    return assignment.validateProductGroupAssignment(options);
}
async function mutateProduct(options) {
    calls.mutations.push(options);
    const item = products.get(ref(options.productId));
    if (!item || !matches(item, permission.productAccessFilter(options.productId, options.storeId))) throw permission.productError('Không tìm thấy hàng hóa.', 404, 'product_not_found');
    assert.equal(options.operation, 'update');
    const changes = clone(options.payload);
    if (options.beforeUpdate) await options.beforeUpdate({ product: clone(item), payload: changes, session });
    Object.assign(item, changes); calls.writes.push(['update', item._id, changes]);
    return { data: clone(item), action: 'update', message: 'Đã cập nhật hàng hóa.', code: 'product_updated' };
}
function load(relative, dependencies) {
    const module = { exports: {} };
    vm.runInNewContext(fs.readFileSync(path.join(root, relative), 'utf8'), { module, exports: module.exports, console, URLSearchParams,
        require(name) { assert(Object.hasOwn(dependencies, name), 'Unexpected product assignment API dependency ' + name); return dependencies[name]; }
    }, { filename: relative }); return module.exports;
}
const commonSource = fs.readFileSync(path.join(root, 'controllers/hanghoacontroller/helpers/common.helper.js'), 'utf8');
const pure = (name, next, context = {}) => vm.runInNewContext('(' + commonSource.slice(commonSource.indexOf('function ' + name + '('), commonSource.indexOf('function ' + next + '(')) + ')', context);
const normalizeProductNoteText = pure('normalizeProductNoteText', 'decodeLegacyEntities');
const common = { HangHoa, NhaCungCap: {}, TonKho: {}, LichSuKho: null,
    makeProductCode: async () => 'HH_GROUP_FIXTURE', normalizeIdParam: pure('normalizeIdParam', 'toDatetimeLocalValue'),
    normalizeProductPayload: pure('normalizeProductPayload', 'normalizeAttributePayload', { normalizeProductNoteText }),
    shouldRespondJson: pure('shouldRespondJson', 'escapeRegExp') };
const mainService = load('controllers/hanghoacontroller/services/product.service.js', {
    '../helpers/common.helper': common, '../../../services/productLifecycle.service': { mutateProduct },
    '../../../services/warehouseWriteGuard.service': { lockStoreForWrite: async (storeId, value) => { assert.equal(storeId, A); assert.equal(value, session); } },
    '../../../utils/productPermission': permission, '../../../utils/supplierPermission': { assertSupplierAccess: async () => {} },
    '../../../services/productGroupWriteGuard.service': { validateProductGroupAssignment },
    '../../../services/productUnitWriteGuard.service': require('../../services/productUnitWriteGuard.service')
});
const crud = load('controllers/hanghoacontroller/crud.controller.js', { './services/product.service': mainService });
const proxy = target => new Proxy(target, { get: (object, key) => object[key] || ((_req, res) => res.sendStatus(204)) });
const mainRouter = load('routes/hangHoa.js', { express, '../middlewares/auth.middleware': auth,
    '../controllers/hanghoacontroller': proxy(crud), '../controllers/phanLoaiHang.controller': proxy({}) });
const purchasePath = 'controllers/nhapHang.controller.js';
const purchaseDeps = Object.fromEntries([...fs.readFileSync(path.join(root, purchasePath), 'utf8').matchAll(/require\('([^']+)'\)/g)].map(match => [match[1], {}]));
Object.assign(purchaseDeps, { mongoose, path, '../models/kiot.model': { HangHoa },
    '../services/productLifecycle.service': { mutateProduct }, '../utils/productPermission': permission,
    '../services/productGroupWriteGuard.service': { validateProductGroupAssignment },
    '../services/productUnitWriteGuard.service': require('../../services/productUnitWriteGuard.service'),
    '../services/warehouseWriteGuard.service': { lockStoreForWrite: async (scope, value) => { assert.equal(scope, A); assert.equal(value, session); } } });
const quick = load(purchasePath, purchaseDeps);
const quickRouter = load('routes/apiHangHoaNhap.js', { express, '../middlewares/auth.middleware': auth, '../controllers/nhapHang.controller': quick });

async function main() {
    let checks = 0;
    const app = express(); app.use(express.json()); app.use((req, _res, next) => {
        const role = req.get('x-test-role') || 'admin'; req.isAuthenticated = () => role !== 'logged-out';
        req.user = role === 'logged-out' ? null : { vai_tro: role, trang_thai: req.get('x-test-status') || 'active', cua_hang_id: A };
        req.session = { cua_hang_id: req.get('x-test-store') || A }; next();
    });
    app.use('/hang-hoa', mainRouter); app.use('/api/hang-hoa-nhap', quickRouter);
    app.use((error, _req, res, _next) => res.status(500).json({ success: false, message: error.message }));
    const server = app.listen(0, '127.0.0.1');
    try {
        await once(server, 'listening'); const base = 'http://127.0.0.1:' + server.address().port;
        const request = (url, body, options = {}) => fetch(base + url, { method: options.method || 'POST', headers: {
            accept: 'application/json', 'content-type': 'application/json', ...(options.role ? { 'x-test-role': options.role } : {}),
            ...(options.status ? { 'x-test-status': options.status } : {}), ...(options.storeId ? { 'x-test-store': options.storeId } : {})
        }, body: JSON.stringify(body) });
        const body = groupId => ({ ten_hang: 'Hàng thử gán nhóm', nhom_hang_id: groupId, nha_cung_cap_id: id(30), ma_hang: 'HH_REQ_' + (++created), cua_hang_id: B });
        async function verify(name, work) { await work(); checks++; console.log('PASS ' + name); }
        await verify('main and quick product create reject inactive, foreign, missing and malformed groups before creating products', async () => {
            for (const url of ['/hang-hoa/add', '/api/hang-hoa-nhap/quick-create']) {
                for (const [groupId, status] of [[inactive, 409], [foreign, 404], [missing, 404], ['bad-group', 400]]) {
                    const before = calls.writes.length; const response = await request(url, body(groupId));
                    assert.equal(response.status, status, url + ' ' + groupId + ': ' + await response.text());
                    assert.equal(calls.writes.length, before);
                    assert.equal(calls.validations.at(-1).storeId, A); assert.equal(calls.validations.at(-1).isNew, true);
                }
            }
        });
        await verify('main and quick create accept active private/current and shared groups without trusting forged body store', async () => {
            for (const url of ['/hang-hoa/add', '/api/hang-hoa-nhap/quick-create']) for (const groupId of [active, shared]) {
                const response = await request(url, body(groupId)); assert.equal(response.status, 200, await response.text());
                const saved = calls.writes.at(-1)[1]; assert.equal(ref(saved.nhom_hang_id), groupId);
                assert.notEqual(saved.cua_hang_id, B); assert.equal(calls.validations.at(-1).storeId, A);
                if (url === '/hang-hoa/add') assert.equal(calls.validations.at(-1).session, session);
            }
        });
        await verify('main and quick update validate reassignment against request scope before writing even for global products', async () => {
            for (const url of ['/hang-hoa/' + id(50) + '/update', '/api/hang-hoa-nhap/' + id(50) + '/quick-update']) {
                for (const [groupId, status] of [[inactive, 409], [foreign, 404], [missing, 404], ['bad-group', 400]]) {
                    const before = clone(products.get(id(50))); const writes = calls.writes.length;
                    const response = await request(url, body(groupId)); assert.equal(response.status, status, await response.text());
                    assert.deepEqual(products.get(id(50)), before); assert.equal(calls.writes.length, writes);
                    assert.equal(calls.validations.at(-1).session, session); assert.equal(calls.validations.at(-1).previousGroupId, active);
                }
            }
        });
        await verify('main and quick ordinary price/name edits preserve omitted or unchanged inactive classification', async () => {
            for (const productId of [id(51), id(52)]) for (const url of ['/hang-hoa/' + productId + '/update', '/api/hang-hoa-nhap/' + productId + '/quick-update']) {
                const status = products.get(productId).trang_thai;
                for (const notes of [{}, { nhom_hang_id: inactive }]) {
                    const response = await request(url, { ten_hang: 'Đổi tên giữ phân loại', gia_von: 150, gia_co_dinh: 250, ...notes });
                    assert.equal(response.status, 200, await response.text());
                    assert.equal(products.get(productId).nhom_hang_id, inactive); assert.equal(products.get(productId).trang_thai, status);
                }
            }
        });
        await verify('main and quick update allow explicit active/shared reassignment and retain non-group business fields', async () => {
            for (const url of ['/hang-hoa/' + id(51) + '/update', '/api/hang-hoa-nhap/' + id(51) + '/quick-update']) for (const groupId of [active, shared]) {
                const response = await request(url, { ten_hang: 'Đổi nhóm chủ động', nhom_hang_id: groupId, gia_von: 160, gia_co_dinh: 260 });
                assert.equal(response.status, 200, await response.text()); assert.equal(products.get(id(51)).nhom_hang_id, groupId);
                assert.equal(products.get(id(51)).trang_thai, 'active'); assert.equal(products.get(id(51)).gia_von, 160);
            }
        });
        await verify('all product assignment entry points keep existing auth and private-product denial before writes', async () => {
            for (const options of [{ role: 'logged-out' }, { role: 'nhan_vien' }, { status: 'inactive' }, { storeId: 'bad-store' }]) {
                for (const url of ['/hang-hoa/add', '/api/hang-hoa-nhap/quick-create', '/hang-hoa/' + id(50) + '/update', '/api/hang-hoa-nhap/' + id(50) + '/quick-update']) {
                    const before = calls.writes.length; assert([401, 403].includes((await request(url, body(active), options)).status)); assert.equal(calls.writes.length, before);
                }
            }
            for (const url of ['/hang-hoa/' + id(53) + '/update', '/api/hang-hoa-nhap/' + id(53) + '/quick-update']) {
                const before = calls.writes.length; assert.equal((await request(url, body(active))).status, 404); assert.equal(calls.writes.length, before);
            }
        });
        console.log(`RESULT: ${checks} main/quick product group assignment API checks passed; actual routes/controllers/normalizers/assignment validator with memory data only.`);
    } finally { await new Promise(resolve => server.close(resolve)); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
