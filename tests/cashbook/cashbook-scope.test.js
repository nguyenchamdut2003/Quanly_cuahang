const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const express = require('express');
const mongoose = require('mongoose');
const { once } = require('node:events');
const auth = require('../../middlewares/auth.middleware');
const { createStoreHistoryMiddleware } = require('../../middlewares/storeHistory.middleware');
const root = path.resolve(__dirname, '../..');
const id = number => String(number).padStart(24, '0');
const A = id(1), B = id(2), H = id(3), DELETED = id(4), MISSING = id(5);
const stores = [
    { _id: A, ten_cua_hang: 'Cửa hàng A', trang_thai: 'active' },
    { _id: B, ten_cua_hang: 'Cửa hàng B', trang_thai: 'active' },
    { _id: H, ten_cua_hang: 'Lịch sử', trang_thai: 'inactive' },
    { _id: DELETED, ten_cua_hang: 'Đã xóa', trang_thai: 'active', deleted_at: new Date() }
];
const receipts = [
    { _id: id(11), cua_hang_id: A, ma_phieu: 'A-THU', loai_phieu: 'thu', gia_tri: 100, ngay_lap: new Date('2026-01-01'), trang_thai: 'paid' },
    { _id: id(12), cua_hang_id: B, ma_phieu: 'B-CHI', loai_phieu: 'chi', gia_tri: 70, ngay_lap: new Date('2026-01-01'), trang_thai: 'paid' },
    { _id: id(13), cua_hang_id: H, ma_phieu: 'H-THU', loai_phieu: 'thu', gia_tri: 30, ngay_lap: new Date('2025-01-01'), trang_thai: 'paid' },
    { _id: id(14), cua_hang_id: A, ma_phieu: 'A-LEGACY', ma_chung_tu_goc: 'HD-FOREIGN', loai_phieu: 'thu', gia_tri: 20, ngay_lap: new Date('2026-01-02'), trang_thai: 'paid' }
];
const calls = { stores: [], receipts: [], populates: [], payments: [], writes: [], related: [], sourceReads: [] };
const ref = value => String(value && value._id || value || '');
const clone = value => structuredClone(value);
function matches(row, filter) {
    return Object.entries(filter || {}).every(([key, expected]) => {
        if (key === '$or') return expected.some(branch => matches(row, branch));
        if (key === '$and') return expected.every(branch => matches(row, branch));
        const actual = key.split('.').reduce((value, part) => value && value[part], row);
        if (expected && typeof expected === 'object' && !expected._bsontype && !(expected instanceof Date)) {
            if (Object.hasOwn(expected, '$ne')) return ref(actual) !== ref(expected.$ne);
            if (expected.$in) return expected.$in.some(value => ref(value) === ref(actual));
            if (expected.$regex) return new RegExp(expected.$regex, expected.$options || '').test(String(actual || ''));
            if (expected.$lt) return actual < expected.$lt;
            return true;
        }
        return expected == null ? actual == null : ref(actual) === ref(expected);
    });
}
function query(value, recordPopulates = false) {
    return {
        select() { return this; }, sort() { return this; }, setOptions() { return this; }, session() { return this; },
        populate(spec) { if (recordPopulates) calls.populates.push(spec); return this; },
        lean: async () => clone(value), then(resolve, reject) { return Promise.resolve(clone(value)).then(resolve, reject); }
    };
}
const CuaHang = {
    findOne(filter) {
        calls.stores.push(clone(filter));
        assert.ok(filter._id, 'Strict cashbook selection must never query an arbitrary active store');
        return query(stores.find(row => matches(row, filter)) || null);
    }
};
const PhieuThuChi = {
    find(filter) { calls.receipts.push(clone(filter)); return query(receipts.filter(row => matches(row, filter)), true); },
    findOne(filter) { calls.receipts.push(clone(filter)); return query(receipts.find(row => matches(row, filter)) || null, true); },
    async aggregate(pipeline) {
        const selected = receipts.filter(row => matches(row, pipeline[0].$match));
        const totals = new Map(); for (const row of selected) totals.set(row.loai_phieu, (totals.get(row.loai_phieu) || 0) + row.gia_tri);
        return [...totals].map(([_id, total]) => ({ _id, total }));
    }
};
const empty = { find: () => query([]), findOne: () => query(null) };
const source = { findOne(filter) { calls.sourceReads.push(filter); return query(null); }, find: () => query([]) };
const models = { CuaHang, PhieuThuChi, SoQuy: empty, KhachHang: empty, NhaCungCap: empty, NguoiDung: empty,
    CTPhieuNhap: empty, DoiTacGiaoHang: empty, HoaDonBanHang: source, PhieuNhap: source,
    PhieuTraHangNhap: source, PhieuTraHang: source, DonHang: source, NhapVatChua: source, XuatVatChua: source };
function load(relative, dependencies) {
    const module = { exports: {} };
    vm.runInNewContext(fs.readFileSync(path.join(root, relative), 'utf8'), {
        module, exports: module.exports, console, URLSearchParams, Buffer,
        require(name) { assert(Object.hasOwn(dependencies, name), 'Unexpected memory fixture dependency ' + name); return dependencies[name]; }
    }, { filename: relative });
    return module.exports;
}
const scope = load('utils/storeScope.js', { mongoose, '../models/kiot.model': { CuaHang } });
const cashbookMath = load('services/cashbookListScope.service.js', { '../models/kiot.model': models });
const print = load('services/receiptPrint.service.js', {
    path, '../models/kiot.model': models, '../utils/numberToVietnameseWords': { numberToVietnameseWords: String },
    './purchaseReturnGroupList.service': { summarizeReturnSources: () => ({}) }, '../utils/storeScope': scope
});
const controller = load('controllers/soQuy.controller.js', {
    mongoose, '../models/kiot.model': models, '../models/chamcong.model': { BangLuong: source, TamUngNhanVien: source },
    '../services/soQuy.service': { async taoPhieuThuChi(data) {
        calls.writes.push(clone(data)); const row = { _id: id(100 + calls.writes.length), ...data, ma_phieu: 'NEW', ngay_lap: new Date() };
        receipts.push(row); return row;
    } },
    '../services/receiptPrint.service': print,
    '../services/paymentCashBook.service': {
        hasV2PaymentPayload: () => false,
        async buildReceiptPaymentInfo(data) { calls.payments.push(clone(data)); return { gia_tri: Number(data.gia_tri || 0) }; }
    },
    '../services/cashbookRelatedDocument.service': {
        async listRelatedDocuments(data) { calls.related.push(clone(data)); return { items: [{ storeId: data.cua_hang_id }] }; },
        validateReceiptDocumentAmount: async () => {}
    },
    '../services/cashbookListScope.service': cashbookMath, '../utils/storeScope': scope
});
const fallback = (_req, res) => res.sendStatus(204);
const router = load('routes/soQuy.js', { express, '../middlewares/auth.middleware': auth,
    '../controllers/soquycontroller': new Proxy(controller, { get: (target, key) => target[key] || fallback }) });

async function main() {
    let passed = 0;
    async function check(name, work) { await work(); passed++; console.log('PASS ' + name); }
    const requestFor = (sessionStore, accountStore = A, extra = {}) => ({ isAuthenticated: () => true,
        user: { vai_tro: 'admin', trang_thai: 'active', cua_hang_id: accountStore },
        session: sessionStore === undefined ? {} : { cua_hang_id: sessionStore }, ...extra });
    await check('strict resolver chooses session before stale account without Header', async () => {
        assert.equal(await scope.resolveCurrentStoreId(requestFor(B)), B);
    });
    await check('trusted canonical Header store overrides older user/session and supports populated IDs', async () => {
        assert.equal(await scope.resolveCurrentStoreId(requestFor(A, A, { currentStore: { _id: new mongoose.Types.ObjectId(B) } })), B);
        assert.equal(await scope.resolveCurrentStoreId(requestFor({ _id: B })), B);
    });
    await check('explicit unavailable Header context never falls back to a valid account', async () => {
        await assert.rejects(scope.resolveCurrentStoreId(requestFor(B, A, { currentStore: null })), { code: 'STORE_SELECTION_REQUIRED' });
    });
    await check('missing selection and query/body store IDs never choose arbitrary stores', async () => {
        const before = calls.stores.length;
        await assert.rejects(scope.resolveCurrentStoreId(requestFor(undefined, null, { body: { cua_hang_id: B }, query: { cua_hang_id: B } })), { code: 'STORE_SELECTION_REQUIRED' });
        assert.equal(calls.stores.length, before);
    });
    await check('account selection supports direct URL after login when session is empty', async () => {
        assert.equal(await scope.resolveCurrentStoreId(requestFor(undefined, B)), B);
    });
    for (const selected of ['bad-id', MISSING, DELETED, H]) await check('invalid/deleted/inactive selection fails closed and clears session ' + selected, async () => {
        const req = requestFor(selected, selected); await assert.rejects(scope.resolveCurrentStoreId(req), { code: 'STORE_UNAVAILABLE' });
        assert.equal(req.session.cua_hang_id, undefined); assert.equal(req.user.cua_hang_id, null);
    });
    await check('history requires explicit superadmin context and matching history store', async () => {
        const req = requestFor(H, H, { storeHistory: true }); req.user.vai_tro = 'super_admin'; req.session.history_cua_hang_id = H;
        assert.equal(await scope.resolveCurrentStoreId(req), H);
        await assert.rejects(scope.resolveCurrentStoreId(req, { write: true }), { code: 'STORE_HISTORY_READ_ONLY' });
        const mismatch = requestFor(H, H, { storeHistory: true }); mismatch.user.vai_tro = 'super_admin'; mismatch.session.history_cua_hang_id = A;
        await assert.rejects(scope.resolveCurrentStoreId(mismatch), { code: 'STORE_UNAVAILABLE' });
    });
    await check('unauthorized/inactive/non-admin accounts are rejected before store reads', async () => {
        const before = calls.stores.length;
        for (const req of [requestFor(A, A, { user: null }), requestFor(A, A, { isAuthenticated: () => false }),
            requestFor(A, A, { user: { vai_tro: 'admin', trang_thai: 'inactive' } }), requestFor(A, A, { user: { vai_tro: 'nhan_vien', trang_thai: 'active' } })]) {
            await assert.rejects(scope.resolveCurrentStoreId(req), error => [401, 403].includes(error.statusCode));
        }
        assert.equal(calls.stores.length, before);
    });

    const app = express(); app.use(express.json());
    app.use((req, res, next) => {
        const role = req.get('x-role'); const selected = req.get('x-session'); const account = req.get('x-account');
        req.isAuthenticated = () => Boolean(role); req.user = role ? { vai_tro: role, trang_thai: req.get('x-status') || 'active', cua_hang_id: account || A } : null;
        req.session = selected === 'empty' ? {} : { cua_hang_id: selected || A };
        if (req.get('x-history')) req.session.history_cua_hang_id = req.get('x-history');
        res.render = (_view, data) => res.json({ codes: data.list.map(row => row.ma_phieu), summary: data.summary, filters: data.filters });
        next();
    });
    app.use(createStoreHistoryMiddleware(CuaHang));
    app.use((req, _res, next) => {
        if (req.storeHistory) req.currentStore = { _id: req.session.cua_hang_id, trang_thai: 'inactive' };
        else if (req.get('x-canonical')) req.currentStore = req.get('x-canonical') === 'none' ? null : { _id: req.get('x-canonical') };
        next();
    });
    app.use('/so-quy', router);
    app.use((error, req, res, _next) => res.status(error.statusCode || error.status || 500).json({ success: false, code: error.code, message: error.message, session: req.session }));
    const server = app.listen(0, '127.0.0.1');
    try {
        await once(server, 'listening'); const base = 'http://127.0.0.1:' + server.address().port;
        const get = (url = '/so-quy', headers = {}) => fetch(base + url, { headers: { accept: 'application/json', 'x-role': 'admin', ...headers } });
        const post = (body, headers = {}) => fetch(base + '/so-quy/add', { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json', 'x-role': 'admin', ...headers }, body: JSON.stringify(body) });
        await check('actual cashbook route follows chosen store B through filtering and totals', async () => {
            const response = await get('/so-quy?q=B', { 'x-session': B, 'x-account': A }); assert.equal(response.status, 200);
            const data = await response.json(); assert.deepEqual(data.codes, ['B-CHI']); assert.equal(data.summary.totalChi, 70); assert.equal(data.summary.balance, -70);
        });
        await check('switch/reload/direct URL returns only each selected store data', async () => {
            for (const [selected, codes] of [[A, ['A-THU', 'A-LEGACY']], [B, ['B-CHI']], [A, ['A-THU', 'A-LEGACY']]]) {
                const data = await (await get('/so-quy', { 'x-session': selected, 'x-account': B })).json(); assert.deepEqual(data.codes, codes);
            }
        });
        await check('canonical Header context and cashbook display agree even with stale account', async () => {
            const data = await (await get('/so-quy', { 'x-canonical': B, 'x-session': A, 'x-account': A })).json(); assert.deepEqual(data.codes, ['B-CHI']);
        });
        await check('CSV and related-document selection remain scoped to current store', async () => {
            const csv = await (await get('/so-quy/export.csv', { 'x-session': B })).text(); assert.ok(csv.includes('B-CHI')); assert.ok(!csv.includes('A-THU'));
            const data = await (await get('/so-quy/related-documents?cua_hang_id=' + A, { 'x-session': B })).json(); assert.equal(data.items[0].storeId, B);
        });
        await check('foreign receipt details cannot be read; source code fallback includes current store', async () => {
            assert.equal((await get('/so-quy/' + id(12) + '/detail', { 'x-session': A })).status, 404);
            const data = await (await get('/so-quy/' + id(14) + '/detail', { 'x-session': A })).json(); assert.equal(data.success, true);
            assert.equal(data.data.receipt.hoa_don_id, undefined); assert.ok(calls.sourceReads.some(filter => filter.ma_hoa_don === 'HD-FOREIGN' && filter.cua_hang_id === A));
            const specs = calls.populates.filter(spec => spec && typeof spec === 'object' && ['hoa_don_id', 'allocations.phieu_nhap_id'].includes(spec.path));
            assert.ok(specs.length); assert.ok(specs.every(spec => spec.match && ref(spec.match.cua_hang_id)));
        });
        await check('authorized inactive history reads correct store but blocks all writes before payment effects', async () => {
            const headers = { 'x-role': 'super_admin', 'x-session': H, 'x-account': A, 'x-history': H };
            const data = await (await get('/so-quy', headers)).json(); assert.deepEqual(data.codes, ['H-THU']);
            const before = [calls.payments.length, calls.writes.length]; const response = await post({ loai_phieu: 'thu', gia_tri: 50 }, headers);
            assert.equal(response.status, 403); assert.deepEqual([calls.payments.length, calls.writes.length], before);
        });
        await check('active creation ignores forged store ID and uses chosen session store', async () => {
            const response = await post({ loai_phieu: 'thu', gia_tri: 5, cua_hang_id: A }, { 'x-session': B, 'x-account': A });
            assert.equal(response.status, 200); assert.equal(calls.payments.at(-1).cua_hang_id, B); assert.equal(calls.writes.at(-1).cua_hang_id, B);
        });
        await check('missing or explicit invalid context produces controlled error and no receipt writes', async () => {
            const before = calls.writes.length;
            assert.equal((await get('/so-quy', { 'x-canonical': 'none' })).status, 400);
            assert.equal((await post({ loai_phieu: 'thu', gia_tri: 5 }, { 'x-session': MISSING })).status, 409);
            assert.equal(calls.writes.length, before);
        });
        await check('cashbook role authorization is unchanged', async () => {
            assert.equal((await get('/so-quy', { 'x-role': 'nhan_vien' })).status, 403);
            assert.equal((await get('/so-quy', { 'x-status': 'inactive' })).status, 403);
        });
        console.log('RESULT: ' + passed + ' strict cashbook context/controller checks passed; actual routes/math/history middleware with memory data only.');
    } finally { await new Promise(resolve => server.close(resolve)); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
