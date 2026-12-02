const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const mongoose = require('mongoose');

// Actual scope resolver and print service, with allowlisted in-memory queries.
// No application, environment, model bootstrap, or database is loaded.
const root = path.resolve(__dirname, '../..');
const id = number => String(number).padStart(24, '0');
const ref = value => String(value && value._id || value || '');
const clone = value => value == null ? value : JSON.parse(JSON.stringify(value));
const A = id(1), B = id(2), historyStore = id(3), receiptA = id(11), receiptB = id(12), historyReceipt = id(13);
const stores = [
    { _id: A, ten_cua_hang: 'Cửa hàng A', trang_thai: 'active' },
    { _id: B, ten_cua_hang: 'Cửa hàng B', trang_thai: 'active' },
    { _id: historyStore, ten_cua_hang: 'Lịch sử C', trang_thai: 'inactive' }
];
const receipts = [
    { _id: receiptA, cua_hang_id: A, ma_phieu: 'PT-A', loai_phieu: 'thu', gia_tri: 100 },
    { _id: receiptB, cua_hang_id: B, ma_phieu: 'PT-B', loai_phieu: 'thu', gia_tri: 200 },
    { _id: historyReceipt, cua_hang_id: historyStore, ma_phieu: 'PT-C', loai_phieu: 'chi', gia_tri: 50 }
];
const documents = { HoaDonBanHang: [], PhieuNhap: [], DonHang: [], PhieuTraHang: [], PhieuTraHangNhap: [] };
const sourceMapping = { hoa_don_id: 'HoaDonBanHang', phieu_nhap_id: 'PhieuNhap', don_hang_id: 'DonHang',
    phieu_tra_hang_id: 'PhieuTraHang', phieu_tra_hang_nhap_id: 'PhieuTraHangNhap' };
const calls = [], populateCalls = [];
function matches(row, filter) {
    return Object.entries(filter).every(([key, expected]) => {
        if (expected && expected.$nin) return !expected.$nin.includes(row[key]);
        if (expected && expected.$ne !== undefined) return row[key] !== expected.$ne;
        return expected === null ? row[key] == null : ref(row[key]) === ref(expected);
    });
}
function query(value, modelName) {
    const populates = [];
    const q = { select() { return q; }, sort() { return q; }, setOptions() { return q; },
        populate(spec) { populates.push(spec); if (modelName === 'PhieuThuChi') populateCalls.push(clone(spec)); return q; },
        async lean() {
            const result = clone(value);
            if (!result || modelName !== 'PhieuThuChi') return result;
            for (const spec of populates) {
                const key = typeof spec === 'string' ? spec : spec.path;
                if (key === 'cua_hang_id') result[key] = clone(stores.find(store => store._id === ref(result[key])) || null);
                else if (sourceMapping[key] && result[key]) {
                    const target = documents[sourceMapping[key]].find(row => row._id === ref(result[key]));
                    result[key] = clone(target && (!spec.match || matches(target, spec.match)) ? target : null);
                }
            }
            return result;
        }
    };
    return q;
}
const CuaHang = {
    findOne(filter) { calls.push({ model: 'CuaHang', filter }); return query(stores.find(row => matches(row, filter)) || null); },
    findById(storeId) { calls.push({ model: 'CuaHang', filter: { _id: storeId } }); return query(stores.find(row => row._id === ref(storeId)) || null); }
};
const models = { CuaHang,
    PhieuThuChi: { findOne(filter) { calls.push({ model: 'PhieuThuChi', filter }); return query(receipts.find(row => matches(row, filter)) || null, 'PhieuThuChi'); } }
};
for (const [name, rows] of Object.entries(documents)) models[name] = {
    findOne(filter) { calls.push({ model: name, filter }); return query(rows.find(row => matches(row, filter)) || null); },
    find(filter) { calls.push({ model: name, filter }); return query(rows.filter(row => matches(row, filter))); }
};
function load(file, dependencies) {
    const module = { exports: {} };
    vm.runInNewContext(fs.readFileSync(path.join(root, file), 'utf8'), {
        module, exports: module.exports, console, __dirname: path.dirname(path.join(root, file)),
        require(name) { assert(Object.hasOwn(dependencies, name), 'Unexpected receipt print dependency ' + name); return dependencies[name]; }
    }, { filename: file });
    return module.exports;
}
const scope = load('utils/storeScope.js', { mongoose, '../models/kiot.model': { CuaHang } });
const service = load('services/receiptPrint.service.js', {
    path, '../models/kiot.model': models,
    '../utils/numberToVietnameseWords': require('../../utils/numberToVietnameseWords'),
    './purchaseReturnGroupList.service': { summarizeReturnSources: () => ({ tong_tien_tra: 0 }) },
    '../utils/storeScope': scope
});
function request(extra = {}) {
    return { params: { id: receiptB }, query: {}, isAuthenticated: () => true,
        user: { vai_tro: 'admin', trang_thai: 'active', cua_hang_id: A }, session: { cua_hang_id: B }, ...extra };
}

async function main() {
    const before = JSON.stringify(receipts);
    const current = await service.buildReceiptPrintViewData(request({ currentStore: { _id: B } }), 'In phiếu');
    assert.equal(current.receiptId, receiptB); assert.equal(current.store.ten_cua_hang, 'Cửa hàng B'); assert.equal(current.amount, 200);
    assert.equal(ref(calls.find(row => row.model === 'PhieuThuChi').filter.cua_hang_id), B);
    assert.equal((await service.buildReceiptPrintViewData(request(), 'In phiếu')).receiptId, receiptB, 'Session selection precedes stale account assignment');
    assert.equal(await service.loadReceiptForPrint(receiptA, B), null, 'A receipt from another store cannot be printed by ID');

    const receiptReads = calls.filter(row => row.model === 'PhieuThuChi').length;
    await assert.rejects(service.buildReceiptPrintViewData(request({ currentStore: null }), 'In phiếu'), { code: 'STORE_SELECTION_REQUIRED' });
    await assert.rejects(service.buildReceiptPrintViewData(request({ currentStore: id(999) }), 'In phiếu'), { code: 'STORE_UNAVAILABLE' });
    assert.equal(calls.filter(row => row.model === 'PhieuThuChi').length, receiptReads, 'Invalid/empty canonical context never falls back or reads receipts');
    await assert.rejects(service.buildReceiptPrintViewData(request({ user: { vai_tro: 'nhan_vien', trang_thai: 'active' } }), 'In phiếu'), { code: 'STORE_FORBIDDEN' });
    await assert.rejects(service.buildReceiptPrintViewData(request({ isAuthenticated: () => false }), 'In phiếu'), { code: 'STORE_UNAUTHORIZED' });

    const historyReq = request({ currentStore: historyStore, params: { id: historyReceipt }, storeHistory: true,
        user: { vai_tro: 'super_admin', trang_thai: 'active', cua_hang_id: A },
        session: { cua_hang_id: historyStore, history_cua_hang_id: historyStore } });
    assert.equal((await service.buildReceiptPrintViewData(historyReq, 'In lịch sử')).receiptId, historyReceipt);
    await assert.rejects(service.buildReceiptPrintViewData({ ...historyReq, user: { vai_tro: 'admin', trang_thai: 'active' } }, 'In lịch sử'), { code: 'STORE_UNAVAILABLE' });

    const sourcePaths = ['hoa_don_id', 'don_hang_id', 'phieu_nhap_id', 'phieu_tra_hang_id', 'phieu_tra_hang_nhap_id',
        'phieu_tra_tong_hop_id', 'van_don_id', 'allocations.phieu_nhap_id', 'allocations.phieu_tra_hang_nhap_id',
        'allocations.nhap_vat_chua_id', 'allocations.hoa_don_id'];
    for (const sourcePath of sourcePaths) {
        const spec = populateCalls.find(row => row.path === sourcePath);
        assert(spec, 'Expected scoped source populate ' + sourcePath); assert.equal(spec.match.cua_hang_id, B);
    }
    const original = { path: 'hoa_don_id', match: { trang_thai: 'completed' }, select: 'ma_hoa_don' };
    const scoped = service.scopedReceiptPopulate(original, B);
    assert.equal(scoped.match.cua_hang_id, B); assert.equal(scoped.match.trang_thai, 'completed');
    assert.equal(Object.hasOwn(original.match, 'cua_hang_id'), false, 'Shared population definitions are not mutated between stores');
    assert.equal(Object.hasOwn(service.scopedReceiptPopulate({ path: 'nha_cung_cap_id' }, B), 'match'), false, 'Shared partners retain their existing scope rules');

    for (const [model, codeKey, code, refKey] of [
        ['HoaDonBanHang', 'ma_hoa_don', 'HD-SAME', 'hoa_don_id'],
        ['PhieuNhap', 'ma_phieu_nhap', 'PN-SAME', 'phieu_nhap_id'],
        ['DonHang', 'ma_don_hang', 'DH-SAME', 'don_hang_id'],
        ['PhieuTraHang', 'ma_phieu_tra', 'TH-SAME', 'phieu_tra_hang_id']
    ]) {
        documents[model].push({ _id: id(100 + documents[model].length), cua_hang_id: A, [codeKey]: code, tong_tien: 999 });
        const row = { cua_hang_id: B, ma_chung_tu_goc: code, gia_tri: 20 };
        await service.attachMissingDocRefs(row); assert.equal(row[refKey], undefined, 'Foreign source code must not appear on the receipt');
        documents[model].push({ _id: id(200 + documents[model].length), cua_hang_id: B, [codeKey]: code, tong_tien: 20 });
        await service.attachMissingDocRefs(row); assert.equal(row[refKey].cua_hang_id, B);
        const last = calls.filter(call => call.model === model).at(-1); assert.equal(ref(last.filter.cua_hang_id), B);
    }
    const noStoreCalls = calls.length;
    await service.attachMissingDocRefs({ ma_chung_tu_goc: 'PN-SAME' }); assert.equal(calls.length, noStoreCalls);
    receipts[1].hoa_don_id = documents.HoaDonBanHang.find(row => row.cua_hang_id === A)._id;
    const invalidLinked = await service.loadReceiptForPrint(receiptB, B);
    assert.equal(invalidLinked.receipt.hoa_don_id, null, 'An explicit foreign document ref is removed by scoped populate');
    delete receipts[1].hoa_don_id;
    assert.equal(JSON.stringify(receipts), before, 'Print loading never updates financial or historical source data');
    console.log('PASS cashbook receipt print scope: canonical/session selection, cross-store ID and code denial, scoped document populations, read-only inactive history, missing/stale/unauthorized context, unchanged receipt amounts; no DB.');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
