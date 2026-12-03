const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const mongoose = require('mongoose');
const querystring = require('node:querystring');

// Execute actual reader/helper orchestration with memory-only collaborators.
// No application bootstrap, .env, connected model or write is loaded.
const root = path.resolve(__dirname, '../..');
const id = number => String(number).padStart(24, '0');
const storeId = id(1), foreignStoreId = id(2);
const groups = [
    { _id: id(11), cua_hang_id: storeId, ma_nhom_hang: 'NH0001', ten_nhom_hang: 'Nhóm mới', trang_thai: 'active', usage: { products: 0, other: 0, total: 0 } },
    { _id: id(12), cua_hang_id: storeId, ma_nhom_hang: 'NH0002', ten_nhom_hang: 'Nhóm cũ còn hàng', trang_thai: 'inactive', usage: { products: 3, other: 0, total: 3 } },
    { _id: id(13), ma_nhom_hang: 'NH0003', ten_nhom_hang: 'Nhóm chung đã ngừng', trang_thai: 'inactive', usage: { products: 2, other: 0, total: 2 } },
    { _id: id(14), cua_hang_id: foreignStoreId, ma_nhom_hang: 'NH0004', ten_nhom_hang: 'Nhóm riêng cửa hàng khác', trang_thai: 'inactive', usage: { products: 1, other: 0, total: 1 } }
];
const products = [
    { _id: id(21), cua_hang_id: storeId, ma_hang: 'HH0001', ten_hang: 'Hàng vẫn kinh doanh', nhom_hang_id: id(12), trang_thai: 'active', gia_von: 12000, gia_co_dinh: 18000, quan_ly_theo_lo: false },
    { _id: id(22), ma_hang: 'HH0002', ten_hang: 'Hàng dùng chung đã ngừng', nhom_hang_id: id(13), trang_thai: 'inactive', gia_von: 5000, gia_co_dinh: 9000, quan_ly_theo_lo: false }
];
const original = JSON.stringify({ groups, products });
const clone = value => JSON.parse(JSON.stringify(value));
const ref = value => String(value && value._id || value || '');
const calls = { groups: [], productQueries: [], groupQueries: [], writes: 0 };
function matches(row, filter = {}) {
    return Object.entries(filter).every(([field, value]) => {
        if (field === '$or') return value.some(part => matches(row, part));
        if (field === '$and') return value.every(part => matches(row, part));
        if (value && typeof value === 'object' && Object.hasOwn(value, '$exists')) return (row[field] !== undefined) === value.$exists;
        if (value && typeof value === 'object' && Object.hasOwn(value, '$in')) return value.$in.some(item => ref(item) === ref(row[field]));
        return value == null ? row[field] == null : ref(row[field]) === ref(value);
    });
}
function query(value) {
    const data = clone(value);
    return { populate(spec) {
        if (spec.path === 'nhom_hang_id') {
            assert.equal(spec.match, undefined, 'Historical group populate must not require an active group');
            for (const row of Array.isArray(data) ? data : [data]) if (row) row.nhom_hang_id = clone(groups.find(group => ref(group._id) === ref(row.nhom_hang_id)) || null);
        }
        return this;
    }, select() { return this; }, sort() { return this; }, skip() { return this; }, limit() { return this; }, async lean() { return data; } };
}
const deniedWrite = () => { calls.writes++; throw new Error('A reader attempted a data write'); };
const groupModel = {
    find(filter = {}) { calls.groupQueries.push(clone(filter)); return query(groups.filter(group => matches(group, filter))); },
    findById(groupId) { return query(groups.find(group => ref(group._id) === ref(groupId)) || null); },
    create: deniedWrite, updateOne: deniedWrite, findOneAndUpdate: deniedWrite, deleteOne: deniedWrite
};
const productModel = {
    find(filter = {}) { calls.productQueries.push(clone(filter)); return query(products.filter(product => matches(product, filter))); },
    findOne(filter = {}) { calls.productQueries.push(clone(filter)); return query(products.find(product => matches(product, filter)) || null); },
    countDocuments: async filter => products.filter(product => matches(product, filter)).length,
    create: deniedWrite, updateOne: deniedWrite, findOneAndUpdate: deniedWrite, deleteOne: deniedWrite
};
const emptyModel = { find: () => query([]), findById: () => query(null), create: deniedWrite, updateOne: deniedWrite, deleteOne: deniedWrite };
const groupLifecycle = { async loadProductGroups(options) {
    calls.groups.push({ source: 'management', ...options });
    const result = clone(groups.filter(group => (!group.cua_hang_id || ref(group.cua_hang_id) === ref(options.storeId))
        && (options.includeInactive || group.trang_thai === 'active')));
    if (!options.withUsage) result.forEach(group => delete group.usage);
    return result;
} };
function load(relative, dependencies) {
    const module = { exports: {} };
    vm.runInNewContext(fs.readFileSync(path.join(root, relative), 'utf8'), { module, exports: module.exports, console, URLSearchParams, Date,
        require(name) { assert(Object.hasOwn(dependencies, name), 'Unexpected dependency ' + name); return dependencies[name]; }
    }, { filename: relative });
    return module.exports;
}
const helperSource = fs.readFileSync(path.join(root, 'controllers/hanghoacontroller/helpers/common.helper.js'), 'utf8');
function actualHelper(name, nextName, dependencies) {
    const start = helperSource.indexOf('async function ' + name + '(');
    const end = helperSource.indexOf(nextName, start);
    assert.ok(start >= 0 && end > start);
    return vm.runInNewContext(helperSource.slice(start, end) + '\n' + name, dependencies, { filename: 'common.helper.js:' + name });
}
const loadProductGroups = actualHelper('loadProductGroups', 'async function findDuplicateGroupName', {
    mongoose, NhomHang: groupModel,
    require(name) { assert.equal(name, '../../../services/productGroupLifecycle.service'); return groupLifecycle; }
});
const normalizeFilterQuery = value => ({ groupId: value.groupId || 'all', supplierId: 'all', salesLink: 'all', keyword: '',
    stockFrom: value.stockFrom === undefined ? '' : value.stockFrom, stockTo: '' });
const common = { mongoose, querystring, HangHoa: productModel, NhomHang: groupModel, NhaCungCap: emptyModel,
    BangGia: emptyModel, Kho: emptyModel, TonKho: emptyModel, LichSuKho: emptyModel,
    resolveStoreId: async () => storeId, loadProductGroups, normalizeFilterQuery, applyProductListStatusFilter: () => {},
    getDateRange: () => ({}), makeRangeFilter: value => value === '' ? null : { $gte: Number(value) },
    measureAsync: async (_label, work) => work(), isPerformanceEnabled: () => false,
    loadUnitOptions: async () => [], loadActiveInventoryTotalsByProductId: async () => ({ [id(21)]: 7, [id(22)]: 4 }),
    buildProductListPriceMaps: async () => ({}), applyProductListPriceFields: () => {},
    buildFilterQueryString: () => '', formatDate: () => '', normalizeIdParam: String,
    decodeLegacyEntities: value => value, normalizeStockNumber: value => Number(value || 0),
    filterTrashedKiemKhoStockRows: async rows => rows, enrichStockCardRows: async rows => rows,
    normalizePriceSetupQuery: value => ({ groupId: value.groupId || 'all', stock: 'all', keyword: '', filterMa: '', filterTen: '', bangGiaIds: [], page: 1, limit: 20 }),
    buildPriceSetupLines: async rows => rows, buildPriceSetupQueryString: () => '', toDatetimeLocalValue: () => '' };
const permission = { assertProductManagement: () => storeId, assertProductAccess: async () => products[0] };
const request = { query: {}, session: { cua_hang_id: storeId }, user: { trang_thai: 'active', vai_tro: 'admin' } };
const response = () => ({ locals: null, body: null, render(_view, locals) { this.locals = locals; }, json(body) { this.body = body; } });
const next = error => { throw error; };

async function main() {
    const activeChoices = await loadProductGroups(storeId);
    assert.deepEqual(Array.from(activeChoices, group => group._id), [id(11)]);
    const historical = await loadProductGroups(storeId, { includeInactive: true });
    assert.deepEqual(Array.from(historical, group => group._id), [id(11), id(12), id(13)]);
    assert.equal(historical.find(group => group._id === id(12)).ten_nhom_hang, 'Nhóm cũ còn hàng');
    const managed = await loadProductGroups(storeId, { includeInactive: true, withUsage: true });
    assert.equal(managed.find(group => group._id === id(12)).usage.products, 3);

    const list = load('controllers/hanghoacontroller/services/productList.service.js', {
        '../helpers/common.helper': common, '../../../utils/productPermission': permission
    });
    for (const stockFrom of [undefined, '1']) {
        const res = response();
        await list.index({ ...request, query: { groupId: id(12), ...(stockFrom === undefined ? {} : { stockFrom }) } }, res, next);
        assert.equal(res.locals.products.length, 1);
        assert.equal(res.locals.products[0].nhom_hang_ten, 'Nhóm cũ còn hàng');
        assert.equal(res.locals.products[0].trang_thai, 'active');
        assert.equal(res.locals.products[0].gia_von, 12000);
        assert.equal(res.locals.filter.groupId, id(12));
        assert.equal(res.locals.groups.find(group => group._id === id(12)).usage, undefined);
        assert.equal(res.locals.filterOptionsDeferred, stockFrom === undefined);
        assert.equal(res.locals.canManageProductGroups, true);
    }
    const sharedRes = response();
    await list.index({ ...request, query: { groupId: id(13), stockFrom: '1' } }, sharedRes, next);
    assert.equal(sharedRes.locals.products[0].nhom_hang_ten, 'Nhóm chung đã ngừng');
    assert.equal(sharedRes.locals.products[0].trang_thai, 'inactive');
    const historyRes = response();
    await list.index({ ...request, storeHistory: true }, historyRes, next);
    assert.equal(historyRes.locals.canManageProductGroups, false);
    assert.equal(historyRes.locals.groupManagement.find(group => group._id === id(12)).ten_nhom_hang, 'Nhóm cũ còn hàng');
    const optionsRes = response();
    await list.filterOptions(request, optionsRes, next);
    assert.deepEqual(Array.from(optionsRes.body.groups, group => group._id), [id(11)]);
    assert.equal(optionsRes.body.managementGroups.find(group => group._id === id(12)).usage, undefined);
    assert.equal(optionsRes.body.managementGroups.find(group => group._id === id(13)).trang_thai, 'inactive');
    assert.equal(optionsRes.body.managementGroups.some(group => group._id === id(14)), false);

    const beforeGroups = calls.groups.length;
    const deferredRes = response();
    await list.filterOptions({ ...request, query: { includeGroups: '0' } }, deferredRes, next);
    assert.equal(calls.groups.length, beforeGroups, 'Already-seeded groups must not be loaded twice');
    assert.equal(deferredRes.body.managementGroups, undefined);
    const detail = load('controllers/hanghoacontroller/services/productDetail.service.js', {
        '../helpers/common.helper': common, '../../../utils/productPermission': permission,
        '../../../services/productLifecycle.service': { inspectProductUsage: async () => { throw new Error('Detail must not inspect deletion conditions'); } }
    });
    const detailRes = response();
    await detail.apiProductDetail({ ...request, params: { id: id(21) } }, detailRes, next);
    assert.equal(detailRes.locals.item.nhom_hang_ten, 'Nhóm cũ còn hàng');
    assert.equal(detailRes.locals.item.nhom_hang_id, id(12));
    assert.equal(detailRes.locals.item.ton_kho, 7);
    assert.equal(detailRes.locals.item.lifecycle.action, 'pending');
    assert.equal(detailRes.locals.item.trang_thai, 'active');

    const fullDetailReader = actualHelper('loadProductDetailById', 'module.exports =', common);
    const fullDetail = await fullDetailReader(id(21), request);
    assert.equal(fullDetail.item.nhom_hang_ten, 'Nhóm cũ còn hàng');
    assert.equal(fullDetail.item.nhom_hang_id, id(12));
    assert.equal(fullDetail.item.trang_thai, 'active');
    assert.equal(fullDetail.item.ton_kho, 7);

    const prices = load('controllers/hanghoacontroller/services/priceSetup.service.js', {
        '../helpers/common.helper': common, '../../../utils/productPermission': permission
    });
    const priceRes = response();
    await prices.priceSetup({ ...request, query: { groupId: id(12) } }, priceRes, next);
    assert.equal(priceRes.locals.products.length, 1);
    assert.equal(priceRes.locals.products[0].nhom_hang_ten, 'Nhóm cũ còn hàng');
    assert.equal(priceRes.locals.products[0].gia_von, 12000);
    assert.equal(priceRes.locals.products[0].gia_co_dinh, 18000);
    assert.equal(priceRes.locals.groups.find(group => group._id === id(12)).trang_thai, 'inactive');
    assert.equal(priceRes.locals.filter.groupId, id(12));
    assert.equal(calls.writes, 0);
    assert.equal(JSON.stringify({ groups, products }), original, 'Reader paths must not rewrite products, group links, state or prices');
    assert.ok(calls.groups.every(call => call.includeInactive === true && call.storeId === storeId));
    assert.equal(calls.groups.filter(call => call.withUsage === true).length, 1, 'Only explicit legacy management read can request usage');
    console.log('PASS product group readers: active-only choices, all-state management/counts, private/shared historical filtering, paged/stock-filter lists, basic/full detail and price setup retain inactive names, read-only history, no product/group/price writes; memory only.');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
