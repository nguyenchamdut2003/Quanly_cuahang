const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const express = require('express');
const mongoose = require('mongoose');
const { once } = require('node:events');
const auth = require('../../middlewares/auth.middleware');
const permission = require('../../utils/productPermission');
const root = path.resolve(__dirname, '../..');
const id = number => String(number).padStart(24, '0');
const storeId = id(1), otherStoreId = id(2), productId = id(10), foreignId = id(11), sharedId = id(12);

// Extract actual pure helpers without loading common.helper's model/environment
// dependencies. Controllers and routes below are the real repository modules.
const source = fs.readFileSync(path.join(root, 'controllers/hanghoacontroller/helpers/common.helper.js'), 'utf8');
function pure(name, nextName, context = {}) {
    const start = source.indexOf('function ' + name + '(');
    return vm.runInNewContext('(' + source.slice(start, source.indexOf('function ' + nextName + '(', start)) + ')', context);
}
const normalizeProductNoteText = pure('normalizeProductNoteText', 'decodeLegacyEntities');
const decodeLegacyEntities = pure('decodeLegacyEntities', 'normalizeProductNotePayload');
const normalizeProductNotePayload = pure('normalizeProductNotePayload', 'normalizeProductPayload', { normalizeProductNoteText });
const normalizeProductPayload = pure('normalizeProductPayload', 'normalizeAttributePayload', { normalizeProductNoteText });
const products = [
    { _id: productId, cua_hang_id: storeId, ma_hang: 'HH-NOTE', ten_hang: 'Hàng giữ ghi chú', trang_thai: 'inactive',
        quan_ly_theo_lo: false, gia_von: 12500, mo_ta: 'Mô tả ban đầu', ghi_chu_dat_hang: 'Ghi chú ban đầu' },
    { _id: foreignId, cua_hang_id: otherStoreId, ma_hang: 'HH-OTHER', ten_hang: 'Hàng cửa hàng khác', trang_thai: 'active' },
    { _id: sharedId, cua_hang_id: null, ma_hang: 'HH-SHARED', ten_hang: 'Hàng dùng chung', trang_thai: 'active', quan_ly_theo_lo: false }
];
const writes = [], mutations = [];
const clone = value => value == null ? value : JSON.parse(JSON.stringify(value));
function matches(row, filter) {
    return Object.entries(filter).every(([key, expected]) => {
        if (key === '$or') return expected.some(branch => matches(row, branch));
        if (expected && Object.hasOwn(expected, '$exists')) return (row[key] !== undefined) === expected.$exists;
        return expected === null ? row[key] == null : String(row[key]) === String(expected);
    });
}
function query(value) { return { select() { return this; }, async lean() { return clone(value); } }; }
const HangHoa = {
    findOne: filter => query(products.find(row => matches(row, filter)) || null),
    findByIdAndUpdate(product, update) {
        writes.push({ product, update: clone(update) });
        const row = products.find(item => item._id === product); Object.assign(row, update.$set); return query(row);
    }
};
const common = {
    mongoose, HangHoa, NhaCungCap: {}, normalizeProductNoteText, normalizeProductNotePayload, normalizeProductPayload, decodeLegacyEntities,
    normalizeIdParam: value => String(value || '').trim(), resolveStoreId: async req => req.session.cua_hang_id,
    shouldRespondJson: req => String(req.headers.accept || '').includes('application/json'),
    loadActiveInventoryTotalsByProductId: async () => ({}), buildProductListPriceMaps: async () => ({}),
    applyProductListPriceFields: () => {}, normalizeStockNumber: value => Number(value || 0), formatDate: value => String(value || '')
};
function load(file, dependencies) {
    const module = { exports: {} };
    vm.runInNewContext(fs.readFileSync(path.join(root, file), 'utf8'), { module, exports: module.exports, console, URLSearchParams,
        require(name) { assert(Object.hasOwn(dependencies, name), 'Unexpected note API dependency ' + name); return dependencies[name]; }
    }, { filename: file });
    return module.exports;
}
const detailService = load('controllers/hanghoacontroller/services/productDetail.service.js', {
    '../helpers/common.helper': common, '../../../utils/productPermission': permission,
    '../../../services/productLifecycle.service': { inspectProductUsage: async () => ({ action: 'deactivate', reasons: [] }) },
    '../../../services/availability.service': {}
});
const detail = load('controllers/hanghoacontroller/detail.controller.js', { './services/productDetail.service': detailService });
const crudService = load('controllers/hanghoacontroller/services/product.service.js', {
    '../helpers/common.helper': common, '../../../utils/productPermission': permission,
    '../../../utils/supplierPermission': require('../../utils/supplierPermission'),
    '../../../services/warehouseWriteGuard.service': {},
    '../../../services/productGroupWriteGuard.service': {},
    '../../../services/productLifecycle.service': {
        async mutateProduct(options) {
            mutations.push(options); const row = products.find(item => item._id === options.productId);
            const previousProduct = { ...row }; Object.assign(row, options.payload);
            if (options.afterUpdate) await options.afterUpdate({ previousProduct, updatedProduct: row, session: {} });
            return { action: 'update', code: 'product_updated', message: 'Đã cập nhật hàng hóa.', data: row };
        }
    }
});
const crud = load('controllers/hanghoacontroller/crud.controller.js', { './services/product.service': crudService });
const controller = new Proxy({ ...detail, ...crud }, { get: (target, name) => target[name] || ((_req, res) => res.sendStatus(204)) });
const router = load('routes/hangHoa.js', { express, '../middlewares/auth.middleware': auth,
    '../controllers/hanghoacontroller': controller, '../controllers/phanLoaiHang.controller': { context: (_req, res) => res.sendStatus(204), history: (_req, res) => res.sendStatus(204) } });

async function main() {
    const samples = ['  Dòng một\n\n    Dòng hai\t  ', '\n    Nội dung có thụt dòng\n', 'Đầu\r\n\r\n  Dòng cuối  ', 'Nội dung & < > "', ' ' + 'x'.repeat(10000) + ' '];
    for (const text of samples) {
        assert.equal(normalizeProductNoteText(text), text);
        assert.equal(normalizeProductNotePayload({ mo_ta: text }).mo_ta, text);
        assert.equal(normalizeProductPayload({ ten_hang: 'Hàng', mo_ta: text, ghi_chu_dat_hang: text }).ghi_chu_dat_hang, text);
    }
    for (const empty of ['', ' \t\r\n\n ', '\u00a0\uFEFF\t\r\n', null, undefined]) assert.equal(normalizeProductNoteText(empty), '');
    const app = express(); app.use(express.json()); app.use(express.urlencoded({ extended: false }));
    app.use((req, res, next) => {
        const role = req.get('x-test-role') || 'admin'; req.isAuthenticated = () => role !== 'logged-out';
        req.user = role === 'logged-out' ? null : { vai_tro: role, trang_thai: 'active', cua_hang_id: storeId };
        req.session = { cua_hang_id: req.get('x-test-store') || storeId };
        res.render = (view, locals) => res.json({ view, ...locals }); next();
    });
    app.use('/hang-hoa', router); app.use((error, _req, res, _next) => res.status(500).json({ message: error.message }));
    const server = app.listen(0, '127.0.0.1');
    try {
        await once(server, 'listening'); const base = 'http://127.0.0.1:' + server.address().port;
        async function request(url, body, options = {}) {
            return fetch(base + url, { method: body == null ? 'GET' : 'POST', headers: { accept: 'application/json',
                ...(body == null ? {} : { 'content-type': options.urlEncoded ? 'application/x-www-form-urlencoded' : 'application/json' }),
                ...(options.role ? { 'x-test-role': options.role } : {}), ...(options.store ? { 'x-test-store': options.store } : {})
            }, ...(body == null ? {} : { body: options.urlEncoded ? new URLSearchParams(body).toString() : JSON.stringify(body) }) });
        }
        const endpoint = product => '/hang-hoa/api/' + product + '/mo-ta-ghi-chu';
        for (const role of ['logged-out', 'nhan_vien']) assert([401, 403].includes((await request(endpoint(productId), { mo_ta: 'Denied' }, { role })).status));
        assert.equal((await request(endpoint(foreignId), { mo_ta: 'Denied' })).status, 404);
        assert.equal((await request(endpoint('bad-id'), { mo_ta: 'Denied' })).status, 400);
        assert.equal((await request(endpoint(productId), { mo_ta: 'Denied' }, { store: 'bad-store' })).status, 403);
        assert.equal(writes.length, 0);
        const before = { ma_hang: products[0].ma_hang, ten_hang: products[0].ten_hang, trang_thai: products[0].trang_thai, gia_von: products[0].gia_von };
        for (let index = 0; index < samples.length; index++) {
            const mo_ta = samples[index], ghi_chu_dat_hang = '  Đặt hàng\n\n    Ghi chú ' + index + '\n';
            const response = await request(endpoint(productId), { mo_ta, ghi_chu_dat_hang, trang_thai: 'active', ma_hang: 'FORGED', gia_von: 0 }, { urlEncoded: index % 2 === 0 });
            assert.equal(response.status, 200); const result = await response.json();
            assert.equal(result.data.mo_ta, mo_ta); assert.equal(result.data.ghi_chu_dat_hang, ghi_chu_dat_hang);
            assert.deepEqual(writes.at(-1).update, { $set: { mo_ta, ghi_chu_dat_hang } });
            const reloaded = await (await request('/hang-hoa/api/' + productId + '/detail')).json();
            assert.equal(reloaded.item.mo_ta, mo_ta); assert.equal(reloaded.item.ghi_chu_dat_hang, ghi_chu_dat_hang);
        }
        assert.deepEqual(Object.fromEntries(Object.keys(before).map(key => [key, products[0][key]])), before);
        for (const empty of ['', ' \t\r\n\n ', '\u00a0\uFEFF\t\r\n']) {
            const response = await request(endpoint(productId), { mo_ta: empty, ghi_chu_dat_hang: empty });
            assert.equal(response.status, 200); assert.deepEqual((await response.json()).data, { mo_ta: '', ghi_chu_dat_hang: '' });
            const reloaded = await (await request('/hang-hoa/api/' + productId + '/detail')).json();
            assert.equal(reloaded.item.mo_ta, ''); assert.equal(reloaded.item.ghi_chu_dat_hang, '');
        }
        // Existing entity decoding stays a display-only compatibility rule;
        // this fix does not migrate or double-encode the stored source text.
        products[0].mo_ta = '  A &amp; B\n  &lt;hàng&gt;  '; products[0].ghi_chu_dat_hang = '\n  &quot;Ghi chú&quot;\n';
        let reloaded = await (await request('/hang-hoa/api/' + productId + '/detail')).json();
        assert.equal(reloaded.item.mo_ta, '  A & B\n  <hàng>  '); assert.equal(products[0].mo_ta, '  A &amp; B\n  &lt;hàng&gt;  ');
        const oldNotes = { mo_ta: products[0].mo_ta, ghi_chu_dat_hang: products[0].ghi_chu_dat_hang };
        let response = await request('/hang-hoa/' + productId + '/update', { ten_hang: 'Tên mới', gia_von: 12500 });
        assert.equal(response.status, 200); assert.equal(Object.hasOwn(mutations.at(-1).payload, 'mo_ta'), false);
        assert.equal(Object.hasOwn(mutations.at(-1).payload, 'ghi_chu_dat_hang'), false);
        assert.equal(products[0].mo_ta, oldNotes.mo_ta); assert.equal(products[0].ghi_chu_dat_hang, oldNotes.ghi_chu_dat_hang);
        response = await request('/hang-hoa/' + productId + '/update', { ten_hang: 'Tên mới', mo_ta: samples[0] });
        assert.equal(response.status, 200); assert.equal(products[0].mo_ta, samples[0]); assert.equal(products[0].ghi_chu_dat_hang, oldNotes.ghi_chu_dat_hang);
        response = await request(endpoint(sharedId), { mo_ta: '  Hàng dùng chung\n', ghi_chu_dat_hang: '' });
        assert.equal(response.status, 200); assert.equal(products[2].mo_ta, '  Hàng dùng chung\n');
        assert.equal(products[0].trang_thai, 'inactive');
        console.log('PASS product notes real API/routes: exact multiline/indent/edge whitespace, CRLF, empty clear/reload, whitespace-only normalization, no truncation, note whitelist, private/shared/auth scope, unchanged legacy entity display, ordinary metadata missing-note preservation; no DB.');
    } finally { await new Promise(resolve => server.close(resolve)); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
