const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const express = require('express');
const mongoose = require('mongoose');
const { once } = require('node:events');
const auth = require('../../middlewares/auth.middleware');
const permission = require('../../utils/productPermission');

// Exercise actual detail/tab/note controllers and classification history with
// memory-only model adapters. No app, .env, db.model or live DB is loaded.
const root = path.resolve(__dirname, '../..');
const id = n => String(n).padStart(24, '0');
const A = id(1), B = id(2), own = id(11), foreign = id(12), shared = id(13), warehouse = id(20), lotId = id(30);
const products = [
    { _id: own, cua_hang_id: A, trang_thai: 'inactive', ma_hang: 'HH-INACTIVE', ten_hang: 'Hàng ngừng kinh doanh', quan_ly_theo_lo: true },
    { _id: foreign, cua_hang_id: B, trang_thai: 'active', ma_hang: 'HH-B', ten_hang: 'Hàng riêng B', quan_ly_theo_lo: true },
    { _id: shared, cua_hang_id: null, trang_thai: 'inactive', ma_hang: 'HH-SHARED', ten_hang: 'Hàng dùng chung', quan_ly_theo_lo: true }
];
const rowsFor = productId => [
    { _id: id(Number(productId) + 100), cua_hang_id: A, hang_hoa_id: productId, kho_id: warehouse, lo_hang_id: productId === shared ? id(31) : lotId,
        so_luong: 0, so_luong_thay_doi: -2, loai_phieu: 'xuat_huy', ma_phieu: 'LỊCH-SỬ-' + productId,
        ten_quy_cach: 'Cỡ M', ngay: '2026-01-01', created_at: '2026-01-01' }
];
const stockRows = [...rowsFor(own), ...rowsFor(shared), { ...rowsFor(shared)[0], _id: id(200), cua_hang_id: B }];
const lot = { _id: lotId, cua_hang_id: A, hang_hoa_id: own, ma_lo: 'LOT-HISTORY', ten_lo: 'Lô giữ lịch sử',
    trang_thai: 'het_hang', trang_thai_du_lieu: 'active', so_luong_con_lai: 0 };
const classificationRows = [
    { _id: id(40), cua_hang_id: A, hang_hoa_id: own, ma_phan_loai: 'PL-A', ngay_thuc_hien: '2026-01-01' },
    { _id: id(41), cua_hang_id: B, hang_hoa_id: own, ma_phan_loai: 'PL-B', ngay_thuc_hien: '2026-01-01' }
];
const calls = { reads: [], writes: [], inspections: [] };
const ref = value => String(value && value._id || value || '');
const clone = value => value === undefined ? undefined : JSON.parse(JSON.stringify(value));
function matches(row, filter) {
    return Object.entries(filter).every(([key, value]) => {
        if (key === '$or') return value.some(branch => matches(row, branch));
        if (value && typeof value === 'object' && !value._id) {
            if (Object.hasOwn(value, '$in')) return value.$in.some(item => ref(item) === ref(row[key]));
            if (Object.hasOwn(value, '$ne')) return ref(row[key]) !== ref(value.$ne);
            if (Object.hasOwn(value, '$exists')) return (row[key] !== undefined) === value.$exists;
        }
        return value === null ? row[key] == null : ref(row[key]) === ref(value);
    });
}
function query(input) {
    let value = clone(input), start = 0, limit;
    return {
        select() { return this; }, sort() { return this; }, session() { return this; },
        skip(number) { start = number; return this; }, limit(number) { limit = number; return this; },
        populate(config) {
            if (config.path === 'lo_hang_id') {
                const populate = row => row && ({ ...row, lo_hang_id: [lotId, id(31)].includes(ref(row.lo_hang_id)) ? { ...clone(lot), _id: ref(row.lo_hang_id) } : row.lo_hang_id });
                value = Array.isArray(value) ? value.map(populate) : populate(value);
            }
            return this;
        },
        async lean() { return Array.isArray(value) ? value.slice(start, limit == null ? undefined : start + limit) : value; }
    };
}
function model(name, rows) {
    return {
        find(filter) { calls.reads.push({ name, filter: clone(filter) }); return query(rows.filter(row => matches(row, filter))); },
        findOne(filter) { calls.reads.push({ name, filter: clone(filter) }); return query(rows.find(row => matches(row, filter)) || null); },
        countDocuments(filter) { calls.reads.push({ name, filter: clone(filter) }); return Promise.resolve(rows.filter(row => matches(row, filter)).length); }
    };
}
const HangHoa = { ...model('HangHoa', products),
    findById() { throw new Error('Detail APIs must authorize product with scoped query'); },
    findByIdAndUpdate(productId, update) {
        calls.writes.push({ productId, update: clone(update) });
        const product = products.find(row => row._id === productId); Object.assign(product, update.$set || update); return query(product);
    }
};
const commonSource = fs.readFileSync(path.join(root, 'controllers/hanghoacontroller/helpers/common.helper.js'), 'utf8');
function pure(name, nextName, context = {}) {
    const start = commonSource.indexOf('function ' + name + '(');
    return vm.runInNewContext('(' + commonSource.slice(start, commonSource.indexOf('function ' + nextName + '(', start)) + ')', context);
}
const CuaHang = model('CuaHang', [{ _id: A, trang_thai: 'active' }]);
const resolveSource = commonSource.slice(commonSource.indexOf('async function resolveStoreId('), commonSource.indexOf('function respondUnitError('));
const resolveStoreId = vm.runInNewContext('(' + resolveSource + ')', { mongoose, CuaHang });
const normalizeProductNoteText = pure('normalizeProductNoteText', 'decodeLegacyEntities');
const common = {
    mongoose, HangHoa, CuaHang, resolveStoreId,
    normalizeIdParam: value => String(value || '').trim(),
    decodeLegacyEntities: pure('decodeLegacyEntities', 'normalizeProductNotePayload'),
    normalizeProductNotePayload: pure('normalizeProductNotePayload', 'normalizeProductPayload', { normalizeProductNoteText }),
    loadActiveInventoryTotalsByProductId: async ids => Object.fromEntries(ids.map(value => [ref(value), 0])),
    buildProductListPriceMaps: async () => ({}), applyProductListPriceFields: () => {},
    uniqueValues: (rows, key) => [...new Set(rows.map(row => ref(row[key])).filter(Boolean))],
    mapBy: (rows, key) => Object.fromEntries(rows.map(row => [ref(row[key]), row])),
    normalizeStockNumber: value => Number(value || 0), isSellableLot: () => true, isExpiredLot: () => false,
    formatDate: value => String(value || ''),
    enrichStockCardRows: async rows => rows, filterTrashedKiemKhoStockRows: async rows => rows,
    getReservedQuantitiesForSale: async () => ({ byProduct: {} }),
    shouldRespondJson: req => String(req.headers.accept || '').includes('application/json'),
    upsertGiaBanHangHoa: async payload => { calls.writes.push({ kind: 'sale-price', payload: clone(payload) }); return payload; },
    CTBangGia: { findOneAndUpdate: async (filter, update) => { calls.writes.push({ kind: 'price-book', filter: clone(filter), update: clone(update) }); return update.$set; } },
    HangHoaThuocTinh: model('HangHoaThuocTinh', [own, shared].map(productId => ({ hang_hoa_id: productId,
        thuoc_tinh_id: { _id: id(50), ten_thuoc_tinh: 'Cỡ', trang_thai: 'active' },
        gia_tri_id: { _id: id(51), ten_gia_tri: 'M', trang_thai: 'active' } }))),
    LichSuKho: model('LichSuKho', stockRows), TonKho: model('TonKho', stockRows), TonKhoLo: model('TonKhoLo', stockRows),
    TonKhoLoQuyCach: model('TonKhoLoQuyCach', stockRows),
    LoHang: model('LoHang', [lot, { ...lot, _id: id(31), hang_hoa_id: shared }]),
    Kho: model('Kho', [{ _id: warehouse, cua_hang_id: A, ten_kho: 'Kho đã ngừng', trang_thai: 'inactive' }])
};
function load(relative, dependencies) {
    const module = { exports: {} };
    vm.runInNewContext(fs.readFileSync(path.join(root, relative), 'utf8'), {
        module, exports: module.exports, console,
        require(name) { assert(Object.hasOwn(dependencies, name), 'Unexpected related API dependency ' + name); return dependencies[name]; }
    }, { filename: relative });
    return module.exports;
}
const detailService = load('controllers/hanghoacontroller/services/productDetail.service.js', {
    '../helpers/common.helper': common, '../../../utils/productPermission': permission,
    '../../../services/productLifecycle.service': { inspectProductUsage: async options => { calls.inspections.push(options); return { action: 'deactivate', product: {} }; } },
    '../../../services/availability.service': { getReservedQuantityForStock: () => 0 }
});
const detail = load('controllers/hanghoacontroller/detail.controller.js', { './services/productDetail.service': detailService });
const prices = load('controllers/hanghoacontroller/services/priceSetup.service.js', {
    '../helpers/common.helper': common, '../../../utils/productPermission': permission
});
const attributes = load('controllers/hanghoacontroller/services/attribute.service.js', {
    '../helpers/common.helper': common, '../../../utils/productPermission': permission
});
const classification = load('services/phanLoaiHang.service.js', {
    mongoose, 'node:crypto': require('node:crypto'), '../models/kiot.model': { LichSuPhanLoai: model('LichSuPhanLoai', classificationRows) },
    './kho.service': {}, './availability.service': {}, './fifoSource.service': {}
});
const storeScope = load('utils/storeScope.js', { mongoose, '../models/kiot.model': { CuaHang } });
const history = load('controllers/phanLoaiHang.controller.js', { mongoose, '../utils/storeScope': storeScope, '../services/phanLoaiHang.service': classification });

async function main() {
    const app = express(); app.use(express.json());
    app.use((req, res, next) => {
        const role = req.get('x-test-role') || 'admin';
        req.isAuthenticated = () => role !== 'logged-out';
        const storeId = req.get('x-test-store') || A;
        req.user = role === 'logged-out' ? null : { vai_tro: role, trang_thai: 'active', cua_hang_id: storeId };
        req.session = { cua_hang_id: storeId };
        res.render = (view, ctx) => res.json({ view, ...ctx }); next();
    });
    app.use(auth.isAuthenticated);
    app.get('/hang-hoa/api/:id/detail', detail.apiProductDetail);
    app.get('/hang-hoa/api/:id/card', detail.apiProductCard);
    app.get('/hang-hoa/api/:id/stock', detail.apiProductStock);
    app.get('/hang-hoa/api/:id/lots', detail.apiProductLots);
    app.post('/hang-hoa/api/:id/mo-ta-ghi-chu', detail.apiUpdateProductNotes);
    app.get('/hang-hoa/api/:id/attributes', attributes.apiProductAttributes);
    app.post('/hang-hoa/api/:id/retail-price', prices.updateRetailPrice);
    app.post('/hang-hoa/api/:id/sale-price', prices.upsertGiaBanHangHoaPrice);
    app.post('/hang-hoa/api/:id/price-book', prices.updateCTBangGiaPrice);
    app.get('/hang-hoa/api/:productId/phan-loai/history', history.history);
    app.use((error, _req, res, _next) => res.status(error.status || error.statusCode || 500).json({ message: error.message }));
    const server = app.listen(0, '127.0.0.1');
    try {
        await once(server, 'listening'); const base = 'http://127.0.0.1:' + server.address().port;
        async function request(productId, tab, { body, storeId, role } = {}) {
            return fetch(base + '/hang-hoa/api/' + productId + '/' + tab, { method: body ? 'POST' : 'GET', redirect: 'manual',
                headers: { accept: 'application/json', ...(body ? { 'content-type': 'application/json' } : {}),
                    ...(storeId ? { 'x-test-store': storeId } : {}), ...(role ? { 'x-test-role': role } : {}) },
                body: body ? JSON.stringify(body) : undefined });
        }
        for (const role of ['logged-out', 'nhan_vien']) {
            for (const tab of ['detail', 'card', 'stock', 'lots', 'phan-loai/history']) assert([401, 403].includes((await request(own, tab, { role })).status));
            assert([401, 403].includes((await request(own, 'mo-ta-ghi-chu', { role, body: { mo_ta: 'Denied' } })).status));
        }
        assert.equal(calls.reads.length, 0); assert.equal(calls.writes.length, 0);
        for (const tab of ['detail', 'card', 'stock', 'lots']) {
            const start = calls.reads.length;
            assert.equal((await request(foreign, tab)).status, 404, tab);
            assert(calls.reads.slice(start).every(call => call.name === 'HangHoa'), 'Private denial must precede dependent reads');
            assert.equal((await request('bad-id', tab)).status, 404, tab);
        }
        assert.equal((await request(foreign, 'mo-ta-ghi-chu', { body: { mo_ta: 'Denied', trang_thai: 'active' } })).status, 404);
        assert.equal(calls.writes.length, 0);
        for (const productId of [own, shared]) {
            let response = await request(productId, 'detail'); assert.equal(response.status, 200);
            let data = await response.json(); assert.equal(data.item.trang_thai, 'inactive'); assert.equal(data.canManageProductLifecycle, true);
            response = await request(productId, 'card'); assert.equal(response.status, 200); data = await response.json();
            assert.equal(data.selectedProductHistories.length, 1); assert.equal(data.selectedProductHistories[0].cua_hang_id, A);
            response = await request(productId, 'stock'); assert.equal(response.status, 200); data = await response.json();
            assert.equal(data.selectedProductInventory.length, 1); assert.equal(data.selectedProductInventory[0].trang_thai_kho, 'inactive');
            response = await request(productId, 'lots'); assert.equal(response.status, 200); data = await response.json();
            assert.equal(data.selectedProductLots.length, 1); assert.equal(data.selectedProductLots[0].lo_hang_id.ma_lo, 'LOT-HISTORY');
            assert.equal(data.selectedProductLots[0].quy_cach_rows.length, 1);
        }
        let response = await request(own, 'phan-loai/history?cua_hang_id=' + B); assert.equal(response.status, 200);
        let data = await response.json(); assert.equal(data.data.items.length, 1); assert.equal(data.data.items[0].ma_phan_loai, 'PL-A');
        response = await request(own, 'mo-ta-ghi-chu', { body: { mo_ta: '  Mô tả mới  ', ghi_chu_dat_hang: ' Ghi chú ', trang_thai: 'active', cua_hang_id: B, ma_hang: 'FORGED' } });
        assert.equal(response.status, 200); data = await response.json(); assert.equal(data.data.mo_ta, '  Mô tả mới  ');
        assert.deepEqual(calls.writes.at(-1).update, { $set: { mo_ta: '  Mô tả mới  ', ghi_chu_dat_hang: ' Ghi chú ' } });
        assert.equal(products.find(row => row._id === own).trang_thai, 'inactive');
        assert.equal((await request(own, 'mo-ta-ghi-chu', { body: {}, storeId: 'bad-store' })).status, 403);
        for (const tab of ['detail', 'card', 'stock', 'lots']) {
            assert.equal((await request(foreign, tab, { storeId: B })).status, 200, tab);
            assert.equal((await request(own, tab, { storeId: B })).status, 404, tab);
            assert.equal((await request(shared, tab, { storeId: B })).status, 200, tab);
        }
        const productReads = calls.reads.filter(call => call.name === 'HangHoa');
        assert(productReads.every(call => !Object.hasOwn(call.filter, 'trang_thai')), 'Historical detail/tab reads must allow inactive products');
        const scopedRows = calls.reads.filter(call => ['LichSuKho', 'TonKho', 'TonKhoLo', 'TonKhoLoQuyCach', 'LichSuPhanLoai'].includes(call.name));
        assert(scopedRows.every(call => [A, B].includes(ref(call.filter.cua_hang_id))), 'Dependent history/stock queries must retain working-store scope');
        assert.equal(calls.inspections.length, 0, 'Detail and read-only tabs must not run deletion inspections');
        const beforePrivateWrites = calls.writes.length;
        for (const productId of [foreign, 'bad-id']) {
            assert([400, 404].includes((await request(productId, 'attributes')).status));
            for (const tab of ['retail-price', 'sale-price', 'price-book']) {
                const response = await request(productId, tab, { body: { hang_hoa_id: productId, bang_gia_id: id(60), gia_co_dinh: 100, gia_ban: 100 } });
                assert(response.status >= 400, tab);
            }
        }
        assert.equal(calls.writes.length, beforePrivateWrites, 'Product scope denial precedes every price write');
        for (const productId of [own, shared]) {
            response = await request(productId, 'attributes'); assert.equal(response.status, 200);
            data = await response.json(); assert.equal(data.data[0].values[0].ten_gia_tri, 'M');
            for (const tab of ['retail-price', 'sale-price', 'price-book']) {
                response = await request(productId, tab, { body: { hang_hoa_id: productId, bang_gia_id: id(60), gia_co_dinh: 100, gia_ban: 100, cua_hang_id: B, trang_thai: 'active' } });
                assert.equal(response.status, 200, tab);
            }
            assert.equal(products.find(row => row._id === productId).trang_thai, 'inactive');
        }
        assert(calls.writes.filter(call => call.kind === 'sale-price').every(call => call.payload.cua_hang_id === A));
        for (const tab of ['attributes', 'retail-price', 'sale-price', 'price-book']) {
            const options = tab === 'attributes' ? {} : { body: { hang_hoa_id: own, bang_gia_id: id(60), gia_co_dinh: 100, gia_ban: 100 } };
            assert([400, 403].includes((await request(own, tab, { ...options, storeId: 'bad-store' })).status));
        }
        assert.equal(calls.writes.length, beforePrivateWrites + 6, 'Invalid actor scope must block related price writes');
        console.log('PASS product related APIs: inactive detail/card/stock/lots/spec/classification/attributes retained, private/shared/actor scope before reads and price writes, notes and three price APIs preserve inactive state, forged parent/status ignored, roles and invalid note scope; no DB.');
    } finally { await new Promise(resolve => server.close(resolve)); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
