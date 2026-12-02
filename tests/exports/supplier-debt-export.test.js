const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { Writable } = require('node:stream');
const { once } = require('node:events');
const mongoose = require('mongoose');
const ExcelJS = require('exceljs');
const archiver = require('archiver');
const JSZip = require('jszip');
const debtPeriod = require('../../utils/debtPeriodExport');

// Execute the real exporter, ExcelJS and ZIP stream with allowlisted in-memory
// model collaborators. Never load app.js, db.model.js, .env, or a database URI.
const sourcePath = path.resolve(__dirname, '../../services/supplierDebtExport.service.js');
const id = number => String(number).padStart(24, '0');
const storeId = id(1), supplierId = id(2), otherStoreId = id(99);
const supplier = { _id: supplierId, ma_ncc: 'NCC_EXPORT', ten_ncc: 'Nhà cung cấp kiểm thử' };
const ref = value => String(value && value._id || value || '');
function same(left, right) { return left == null || right == null ? left == null && right == null : ref(left) === ref(right); }
function matches(row, filter) {
    return Object.entries(filter).every(([key, expected]) => {
        if (key === '$or') return expected.some(branch => matches(row, branch));
        if (expected && typeof expected === 'object' && !expected._bsontype) {
            if (Object.hasOwn(expected, '$in')) return expected.$in.some(value => same(row[key], value));
            if (Object.hasOwn(expected, '$ne')) return !same(row[key], expected.$ne);
            if (Object.hasOwn(expected, '$gt')) return Number(row[key]) > expected.$gt;
        }
        return same(row[key], expected);
    });
}
function fixtures(empty = false) {
    const purchaseRows = [
        { _id: id(10), ma_phieu_nhap: 'PN-RIENG', ngay_nhap: '2026-10-01', can_tra_ncc: 1000, tong_tien: 1000, da_tra_ncc: 200, con_no_ncc: 500 },
        { _id: id(11), ma_phieu_nhap: 'PN-GPN-A', ngay_nhap: '2026-11-05', can_tra_ncc: 2000, tong_tien: 2000, da_tra_ncc: 500, con_no_ncc: 1300 },
        { _id: id(12), ma_phieu_nhap: 'PN-GPN-B', ngay_nhap: '2026-11-08', can_tra_ncc: 800, tong_tien: 800, da_tra_ncc: 100, con_no_ncc: 650 }
    ].map(row => ({ nha_cung_cap_id: supplierId, cua_hang_id: storeId, trang_thai: 'completed', trang_thai_du_lieu: 'active', ...row }));
    const groupId = id(80);
    const returnRows = [
        { _id: id(20), phieu_nhap_id: id(10), ma_phieu_tra_nhap: 'THN-RIENG', tong_tien_tra: 350, gia_tri_can_tru_cong_no: 300, ncc_can_tra: 50, ncc_da_tra: 10 },
        { _id: id(21), phieu_nhap_id: id(11), phieu_tra_tong_hop_id: groupId, ma_phieu_tra_nhap: 'THN-THG-A', tong_tien_tra: 280, gia_tri_can_tru_cong_no: 200, ncc_can_tra: 80, ncc_da_tra: 20 },
        { _id: id(22), phieu_nhap_id: id(12), phieu_tra_tong_hop_id: groupId, ma_phieu_tra_nhap: 'THN-THG-B', tong_tien_tra: 80, gia_tri_can_tru_cong_no: 50, ncc_can_tra: 30, ncc_da_tra: 30 },
        { _id: id(23), phieu_nhap_id: id(11), ma_phieu_tra_nhap: 'THN-HOAN-TIEN', tong_tien_tra: 70, gia_tri_can_tru_cong_no: 0, ncc_can_tra: 70, ncc_da_tra: 70 }
    ].map(row => ({ nha_cung_cap_id: supplierId, cua_hang_id: storeId, trang_thai: 'completed', trang_thai_du_lieu: 'active', tinh_vao_cong_no: true, ...row }));
    const debtRows = purchaseRows.map((row, index) => ({ _id: id(30 + index), nha_cung_cap_id: supplierId, cua_hang_id: storeId,
        phieu_nhap_id: row, loai: 'tang_no', so_tien: row.can_tra_ncc, ngay: row.ngay_nhap })).concat([
        { _id: id(40), loai: 'thanh_toan', so_tien: 200, ngay: '2026-10-02' },
        { _id: id(41), loai: 'thanh_toan', so_tien: 600, ngay: '2026-11-15' }
    ].map(row => ({ nha_cung_cap_id: supplierId, cua_hang_id: storeId, ...row })), returnRows.map((row, index) => ({
        _id: id(50 + index), nha_cung_cap_id: supplierId, cua_hang_id: storeId, phieu_tra_nhap_id: row,
        loai: 'giam_no', so_tien: row.gia_tri_can_tru_cong_no, ngay: '2026-11-20'
    })));
    const detailRows = [
        { phieu_nhap_id: id(10), hang_hoa_id: { ten_hang: 'Gạo' }, so_luong: 4.25 },
        { phieu_nhap_id: id(10), hang_hoa_id: { ten_hang: 'Đậu' }, so_luong: 5.75 },
        { phieu_nhap_id: id(11), hang_hoa_id: { ten_hang: 'Gạo' }, so_luong: 5 },
        { phieu_nhap_id: id(11), hang_hoa_id: { ten_hang: 'Gạo' }, so_luong: 3 },
        { phieu_nhap_id: id(12), hang_hoa_id: { ten_hang: 'Ngô' }, so_luong: 2 }
    ];
    const txRows = [
        { _id: id(70), ma_giao_dich: 'ADJ-IN', huong_cong_no: 'tang_no', gia_tri: 20, ngay_giao_dich: '2026-11-10' },
        { _id: id(71), ma_giao_dich: 'ADJ-OUT', huong_cong_no: 'giam_no', gia_tri: 20, ngay_giao_dich: '2026-11-11' },
        { _id: id(72), huong_cong_no: 'tang_no', gia_tri: 9999, ngay_giao_dich: '2026-11-12', nhap_vat_chua_id: id(100) }
    ].map(row => ({ nha_cung_cap_id: supplierId, cua_hang_id: storeId, trang_thai: 'active', ...row }));
    const data = empty ? { purchaseRows: [], returnRows: [], debtRows: [], detailRows: [], txRows: [] } : { purchaseRows, returnRows, debtRows, detailRows, txRows };
    if (!empty) {
        data.purchaseRows.push({ ...purchaseRows[0], _id: id(90), ma_phieu_nhap: 'PN-NGOAI-CUA-HANG', cua_hang_id: otherStoreId, con_no_ncc: 9999 });
        data.returnRows.push({ ...returnRows[0], _id: id(91), ma_phieu_tra_nhap: 'THN-INACTIVE', trang_thai_du_lieu: 'inactive', gia_tri_can_tru_cong_no: 9999 },
            { ...returnRows[0], _id: id(92), ma_phieu_tra_nhap: 'THN-NGOAI-CUA-HANG', cua_hang_id: otherStoreId, gia_tri_can_tru_cong_no: 9999 },
            { ...returnRows[0], _id: id(93), ma_phieu_tra_nhap: 'THN-CANCELLED', trang_thai: 'cancelled', gia_tri_can_tru_cong_no: 9999 });
        data.debtRows.push({ ...debtRows[0], _id: id(94), cua_hang_id: otherStoreId, so_tien: 9999 },
            { ...debtRows[0], _id: id(95), deleted_at: new Date(), so_tien: 9999 });
    }
    return data;
}
function exporter(data) {
    const reads = [];
    function model(name, source) {
        return { find(filter) {
            reads.push({ name, filter });
            const values = source.filter(row => matches(row, filter));
            return { select() { return this; }, sort() { return this; }, setOptions() { return this; }, populate() { return this; }, async lean() { return values; } };
        } };
    }
    const models = { PhieuNhap: model('PhieuNhap', data.purchaseRows), CTPhieuNhap: model('CTPhieuNhap', data.detailRows),
        PhieuTraHangNhap: model('PhieuTraHangNhap', data.returnRows), CongNoNhaCungCap: model('CongNoNhaCungCap', data.debtRows),
        GiaoDichCongNoNhaCungCap: model('GiaoDichCongNoNhaCungCap', data.txRows) };
    const dependencies = { mongoose, exceljs: ExcelJS, archiver, '../models/kiot.model': models, '../utils/debtPeriodExport': debtPeriod };
    const module = { exports: {} };
    vm.runInNewContext(fs.readFileSync(sourcePath, 'utf8'), {
        module, exports: module.exports, Buffer, Date, Set,
        require(name) { assert(Object.hasOwn(dependencies, name), 'Unexpected dependency ' + name); return dependencies[name]; }
    }, { filename: sourcePath });
    return { service: module.exports, reads };
}
class Response extends Writable {
    constructor() { super(); this.headers = {}; this.chunks = []; }
    setHeader(name, value) { this.headers[name.toLowerCase()] = value; }
    _write(chunk, _encoding, callback) { this.chunks.push(Buffer.from(chunk)); callback(); }
    get body() { return Buffer.concat(this.chunks); }
}
async function send(service, query) {
    const response = new Response(); const completed = once(response, 'finish');
    await service.handleSupplierDebtExport(response, supplier, storeId, query);
    await completed;
    assert.ok(response.body.length > 100); assert.equal(response.body.subarray(0, 2).toString(), 'PK');
    return response;
}
async function readWorkbook(buffer) {
    const workbook = new ExcelJS.Workbook(); await workbook.xlsx.load(buffer);
    assert.equal(workbook.worksheets.length, 1);
    const sheet = workbook.worksheets[0]; assert.ok(sheet.getRow(1).cellCount > 0);
    assert.ok(sheet.autoFilter); assert.equal(sheet.views[0].state, 'frozen');
    return sheet;
}
function records(sheet) {
    const headers = sheet.getRow(1).values.slice(1), result = [];
    sheet.eachRow((row, index) => {
        if (index > 1) result.push(Object.fromEntries(headers.map((header, column) => [header, row.getCell(column + 1).value])));
    });
    return result;
}
function checkAdmin(sheet, empty) {
    assert.equal(sheet.name, 'Công nợ'); const rows = records(sheet);
    if (empty) { assert.equal(rows.length, 0); return; }
    assert.equal(rows.at(-1)['Nợ còn lại'], 2450);
    const returned = rows.filter(row => String(row['Mã chứng từ'] || '').startsWith('THN-'));
    assert.equal(returned.length, 4);
    assert.equal(returned.reduce((total, row) => total + Number(row['Số tiền giảm nợ']), 0), 550);
    assert.equal(returned.find(row => row['Mã chứng từ'] === 'THN-THG-A')['Số tiền giảm nợ'], 200);
    assert.equal(returned.find(row => row['Mã chứng từ'] === 'THN-THG-B')['Số tiền giảm nợ'], 50);
    assert.equal(returned.find(row => row['Mã chứng từ'] === 'THN-HOAN-TIEN')['Số tiền giảm nợ'], 0);
    assert.ok(rows.every(row => row['Nhà cung cấp'] === supplier.ten_ncc && row['Ngày']));
    assert.equal(rows.filter(row => row['Loại phát sinh'] === 'Nhập hàng').reduce((sum, row) => sum + Number(row['Số tiền tăng nợ']), 0), 3820);
}
function checkPartner(sheet, empty) {
    assert.equal(sheet.name, 'Gửi đối tác'); const rows = records(sheet);
    if (empty) { assert.equal(rows.length, 0); return; }
    const sources = rows.filter(row => row['Mã phiếu nhập']);
    assert.deepEqual([...new Set(sources.map(row => row['Mã phiếu nhập']))].sort(), ['PN-GPN-A', 'PN-GPN-B', 'PN-RIENG']);
    assert.equal(sources.length, 4, 'Several products share one source voucher, whose financial fields appear only once');
    assert.equal(sources.reduce((sum, row) => sum + Number(row['Số lượng'] || 0), 0), 20);
    assert.equal(sources.reduce((sum, row) => sum + Number(row['Tổng tiền nhập'] || 0), 0), 3800);
    assert.equal(sources.reduce((sum, row) => sum + Number(row['Giảm trừ / trả hàng'] || 0), 0), 550);
    assert.equal(sources.reduce((sum, row) => sum + Number(row['Đã thanh toán'] || 0), 0), 800);
    assert.equal(sources.reduce((sum, row) => sum + Number(row['Còn phải trả'] || 0), 0), 2450);
    assert.equal(rows.at(-1)['Còn phải trả'], 2450);
    assert.equal(rows.at(-1)['Đã thanh toán'], 'Tổng còn phải trả');
    assert.ok(sources.every(row => row['Nhà cung cấp'] === supplier.ten_ncc && row['Ngày phiếu nhập']));
    assert.equal(sources.find(row => row['Mã phiếu nhập'] === 'PN-GPN-A')['Ghi chú đối soát'].includes('THN-THG-A'), true);
    const headers = sheet.getRow(1).values.slice(1);
    const quantityColumn = headers.indexOf('Số lượng') + 1;
    const moneyColumn = headers.indexOf('Tổng tiền nhập') + 1;
    assert.equal(sheet.getRow(2).getCell(quantityColumn).value, 4.25);
    assert.equal(sheet.getRow(2).getCell(quantityColumn).numFmt, '#,##0.###############', 'Fractional quantities remain visible after XLSX roundtrip');
    assert.equal(sheet.getRow(4).getCell(quantityColumn).value, 8);
    assert.equal(sheet.getRow(4).getCell(quantityColumn).numFmt, '#,##0', 'Integer quantity format stays unchanged');
    assert.equal(sheet.getRow(2).getCell(moneyColumn).numFmt, '#,##0', 'Currency format stays unchanged');
}
function checkPeriod(sheet, kind, empty) {
    assert.equal(sheet.name, kind === 'doi-tac' ? 'Gửi đối tác' : 'Quản trị');
    const rows = records(sheet); assert.equal(rows.length, 1);
    assert.equal(rows[0]['Mã đối tượng'], supplier.ma_ncc); assert.equal(rows[0]['Tên đối tượng'], supplier.ten_ncc);
    assert.deepEqual(['Số dư đầu kỳ', 'Phát sinh trong kỳ', 'Đã trả / Giảm trong kỳ', 'Còn lại cuối kỳ'].map(key => rows[0][key]),
        empty ? [0, 0, 0, 0] : [800, 2820, 1170, 2450]);
    assert.match(rows[0]['Ghi chú'], /2026-11-01.*2026-11-30/);
}

async function main() {
    let checks = 0;
    for (const empty of [false, true]) {
        const data = fixtures(empty), before = JSON.stringify(data), { service, reads } = exporter(data);
        for (const periodMode of ['all', 'range']) for (const file of ['quan-tri', 'doi-tac', 'both']) {
            const query = { periodMode, file, ...(periodMode === 'range' ? { dateFrom: '2026-11-01', dateTo: '2026-11-30' } : {}) };
            const response = await send(service, query);
            if (file === 'both') {
                assert.equal(response.headers['content-type'], 'application/zip');
                assert.match(response.headers['content-disposition'], /\.zip"$/);
                const zip = await JSZip.loadAsync(response.body);
                const entries = Object.values(zip.files).filter(entry => !entry.dir);
                assert.equal(entries.length, 2); assert.equal(new Set(entries.map(entry => entry.name)).size, 2);
                for (const entry of entries) {
                    assert.match(entry.name, /\.xlsx$/);
                    const sheet = await readWorkbook(await entry.async('nodebuffer'));
                    const kind = entry.name.includes('gui-doi-tac') ? 'doi-tac' : 'quan-tri';
                    if (periodMode === 'range') checkPeriod(sheet, kind, empty);
                    else if (kind === 'doi-tac') checkPartner(sheet, empty); else checkAdmin(sheet, empty);
                }
            } else {
                assert.equal(response.headers['content-type'], 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
                assert.match(response.headers['content-disposition'], /\.xlsx"$/);
                const sheet = await readWorkbook(response.body);
                if (periodMode === 'range') checkPeriod(sheet, file, empty);
                else if (file === 'doi-tac') checkPartner(sheet, empty); else checkAdmin(sheet, empty);
            }
            checks++;
        }
        assert.equal(JSON.stringify(data), before, 'Exports must not change source ledgers, source purchases or return offsets');
        assert.ok(reads.length > 0);
        for (const read of reads.filter(read => read.name !== 'CTPhieuNhap')) assert.equal(ref(read.filter.cua_hang_id), storeId);
    }
    for (const query of [{ periodMode: 'range' }, { periodMode: 'range', dateFrom: 'bad', dateTo: 'bad' }, { periodMode: 'range', dateFrom: '2026-12-01', dateTo: '2026-11-01' }]) {
        const { service, reads } = exporter(fixtures()); const response = new Response();
        await assert.rejects(service.handleSupplierDebtExport(response, supplier, storeId, query), { code: 'INVALID_DEBT_PERIOD' });
        assert.equal(reads.length, 0); assert.equal(response.body.length, 0); checks++;
    }
    console.log(`PASS ${checks} actual supplier debt export variants: XLSX/ZIP roundtrips, admin/partner/all/range, empty files, source PN retained under GPN, THG/THN offsets separated from refunds, totals and store scope; memory data only.`);
}
main().catch(error => { console.error(error); process.exitCode = 1; });
