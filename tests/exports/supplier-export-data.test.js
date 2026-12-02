const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const mongoosePackage = require('mongoose');
const ExcelJS = require('exceljs');

// Compile the actual schemas, but replace every collection read with an
// in-memory adapter. No db.model, app, .env or database connection is loaded.
const root = path.resolve(__dirname, '../..');
const isolated = new mongoosePackage.Mongoose();
isolated.set('bufferCommands', false);
isolated.set('autoCreate', false);
isolated.set('autoIndex', false);
const oid = number => new isolated.Types.ObjectId(String(number).padStart(24, '0'));
const ref = value => String(value && value._id || value || '');
function load(file, dependencies) {
    const module = { exports: {} };
    vm.runInNewContext(fs.readFileSync(path.join(root, file), 'utf8'), {
        module, exports: module.exports, console, Buffer, Date, Map, Set,
        require(name) { assert(Object.hasOwn(dependencies, name), 'Unexpected dependency ' + name); return dependencies[name]; }
    }, { filename: file });
    return module.exports;
}
const purchases = load('models/phieunhap.model.js', { './db.model': { mongoose: isolated } });
const models = load('models/kiot.model.js', { './db.model': { mongoose: isolated }, './phieunhap.model': purchases });
const sourceExport = load('services/supplierPurchaseInvoiceExport.service.js', {
    mongoose: isolated, exceljs: ExcelJS, '../models/kiot.model': models
});
const catalogExport = load('services/supplierHangHoaExport.service.js', {
    mongoose: isolated, exceljs: ExcelJS, '../models/kiot.model': models
});
const debtExport = load('services/supplierDebtExport.service.js', {
    mongoose: isolated, exceljs: ExcelJS, archiver: {}, '../models/kiot.model': models,
    '../utils/debtPeriodExport': require('../../utils/debtPeriodExport')
});
const storeId = oid(1), otherStoreId = oid(2), supplierId = oid(10), otherSupplierId = oid(11);
const supplier = { _id: supplierId, ma_ncc: 'NCC0001', ten_ncc: 'NCC kiểm thử', cua_hang_id: storeId };
const unitId = oid(20), groupId = oid(21), brandId = oid(22), attributeId = oid(23), attributeGroupId = oid(24);
const productOne = { _id: oid(30), cua_hang_id: storeId, nha_cung_cap_id: supplierId, ma_hang: 'HH001', ten_hang: 'Gạo',
    don_vi_tinh_id: unitId, nhom_hang_id: groupId, thuong_hieu_id: brandId, gia_von: 500, gia_nhap_cuoi: 500,
    gia_co_dinh: 700, loai_gia: 'co_dinh', trang_thai: 'active', mo_ta: 'Gạo kiểm thử', ban_truc_tiep: true };
const productTwo = { ...productOne, _id: oid(31), nha_cung_cap_id: otherSupplierId, ma_hang: 'HH002', ten_hang: 'Đậu', thuong_hieu_id: null, gia_von: 200 };
function purchase(number, amount, paid, debt, extra = {}) {
    return { _id: oid(number), ma_phieu_nhap: 'PN' + number, nha_cung_cap_id: supplierId, cua_hang_id: storeId,
        ngay_nhap: new Date('2026-01-' + String(number - 39).padStart(2, '0') + 'T00:00:00Z'),
        trang_thai: 'completed', trang_thai_du_lieu: 'active', deleted_at: null,
        can_tra_ncc: amount, tong_tien: amount, da_tra_ncc: paid, con_no_ncc: debt, ...extra };
}
const standalone = purchase(40, 1000, 200, 800);
const sourceOne = purchase(41, 900, 100, 600);
const sourceTwo = purchase(42, 700, 200, 400);
const gpn = { _id: oid(50), ma_phieu_tong_hop: 'GPN000001', cua_hang_id: storeId, nha_cung_cap_id: supplierId,
    trang_thai: 'active', phieu_nguon_ids: [sourceOne._id, sourceTwo._id], tong_tien: 1600 };
const thg = { _id: oid(60), ma_phieu_tra_tong_hop: 'THG000001', cua_hang_id: storeId, nha_cung_cap_id: supplierId,
    trang_thai: 'active', phieu_nhap_tong_hop_id: gpn._id };
const sourceRows = [standalone, sourceOne, sourceTwo,
    purchase(43, 99999, 0, 99999, { trang_thai: 'draft' }),
    purchase(44, 99999, 0, 99999, { cua_hang_id: otherStoreId }),
    purchase(45, 99999, 0, 99999, { nha_cung_cap_id: otherSupplierId }),
    purchase(46, 99999, 0, 99999, { trang_thai_du_lieu: 'inactive' }),
    purchase(47, 99999, 0, 99999, { deleted_at: new Date('2026-01-30') })];
const details = [
    { _id: oid(70), phieu_nhap_id: standalone._id, hang_hoa_id: productOne._id, don_vi_tinh_id: unitId,
        gia_tri_thuoc_tinh_id: attributeId, lo_hang_id: null, so_luong: 2, don_gia_nhap: 500, thanh_tien: 1000 },
    { _id: oid(71), phieu_nhap_id: sourceOne._id, hang_hoa_id: productOne._id, don_vi_tinh_id: unitId,
        gia_tri_thuoc_tinh_id: null, lo_hang_id: null, so_luong: 3, don_gia_nhap: 300, thanh_tien: 900,
        lot_info: { ma_lo: 'LO001', ten_lo: 'Lô GPN', quy_cach_items: [
            { ten_quy_cach: 'Nhỏ', so_luong: 1, don_gia_nhap: 300, thanh_tien: 300 },
            { ten_quy_cach: 'Lớn', so_luong: 2, don_gia_nhap: 300, thanh_tien: 600 }
        ] } },
    { _id: oid(72), phieu_nhap_id: sourceTwo._id, hang_hoa_id: productTwo._id, don_vi_tinh_id: unitId,
        gia_tri_thuoc_tinh_id: null, lo_hang_id: null, so_luong: 4, don_gia_nhap: 200, giam_gia_dong: 100, thanh_tien: 700 }
];
for (const row of sourceRows.slice(3)) details.push({ ...details[0], _id: oid(80 + details.length), phieu_nhap_id: row._id, so_luong: 999, thanh_tien: 99999 });
const returnRows = [
    { _id: oid(90), ma_phieu_tra_nhap: 'THN000001', phieu_nhap_id: sourceOne._id, phieu_tra_tong_hop_id: thg._id,
        cua_hang_id: storeId, nha_cung_cap_id: supplierId, trang_thai: 'completed', trang_thai_du_lieu: 'active',
        tong_tien_tra: 250, ncc_can_tra: 50, ncc_da_tra: 50, gia_tri_can_tru_cong_no: 200, tinh_vao_cong_no: true },
    { _id: oid(91), ma_phieu_tra_nhap: 'THN000002', phieu_nhap_id: sourceTwo._id, phieu_tra_tong_hop_id: thg._id,
        cua_hang_id: storeId, nha_cung_cap_id: supplierId, trang_thai: 'completed', trang_thai_du_lieu: 'active',
        tong_tien_tra: 100, ncc_can_tra: 0, ncc_da_tra: 0, gia_tri_can_tru_cong_no: 100, tinh_vao_cong_no: true },
    { _id: oid(92), ma_phieu_tra_nhap: 'THN-CASH', phieu_nhap_id: sourceOne._id, cua_hang_id: storeId, nha_cung_cap_id: supplierId,
        trang_thai: 'completed', trang_thai_du_lieu: 'active', tong_tien_tra: 60, ncc_can_tra: 60, ncc_da_tra: 60,
        gia_tri_can_tru_cong_no: 0, tinh_vao_cong_no: true }
];
returnRows.push({ ...returnRows[0], _id: oid(93), trang_thai_du_lieu: 'inactive', gia_tri_can_tru_cong_no: 9999 },
    { ...returnRows[0], _id: oid(94), cua_hang_id: otherStoreId, gia_tri_can_tru_cong_no: 9999 });
const tables = {
    phieu_nhap: sourceRows, ct_phieu_nhap: details, phieu_nhap_tong_hop: [gpn], phieu_tra_hang_nhap_tong_hop: [thg],
    phieu_tra_hang_nhap: returnRows, hang_hoa: [productOne, productTwo,
        { ...productOne, _id: oid(32), cua_hang_id: otherStoreId, ma_hang: 'FOREIGN' }],
    nha_cung_cap: [supplier, { _id: otherSupplierId, ma_ncc: 'NCC0002', ten_ncc: 'NCC khác', cua_hang_id: storeId }],
    don_vi_tinh: [{ _id: unitId, ma_don_vi: 'KG', ten_don_vi: 'kg' }],
    nhom_hang: [{ _id: groupId, ma_nhom_hang: 'NH01', ten_nhom_hang: 'Thực phẩm' }],
    bang_gia: [], ct_bang_gia: [], lo_hang: [], cong_no_nha_cung_cap: [], giao_dich_cong_no_nha_cung_cap: []
};
function same(left, right) {
    if (left == null || right == null) return left == null && right == null;
    if (left instanceof Date || right instanceof Date) return new Date(left).getTime() === new Date(right).getTime();
    return ref(left) === ref(right);
}
function matches(row, filter) {
    return Object.entries(filter || {}).every(([key, expected]) => {
        if (key === '$or') return expected.some(part => matches(row, part));
        if (key === '$and') return expected.every(part => matches(row, part));
        const actual = row[key];
        if (expected && typeof expected === 'object' && !(expected instanceof Date) && !expected._bsontype) {
            return Object.entries(expected).every(([operator, value]) => {
                if (operator === '$in') return value.some(item => same(actual, item));
                if (operator === '$nin') return !value.some(item => same(actual, item));
                if (operator === '$ne') return !same(actual, value);
                if (operator === '$exists') return (actual !== undefined) === value;
                if (operator === '$gt') return actual > value;
                throw new Error('Unsupported fixture query operator ' + operator);
            });
        }
        return same(actual, expected);
    });
}
function clone(value) {
    if (value == null || typeof value !== 'object') return value;
    if (value._bsontype === 'ObjectId') return new isolated.Types.ObjectId(ref(value));
    if (value instanceof Date) return new Date(value);
    if (Array.isArray(value)) return value.map(clone);
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, clone(item)]));
}
function attach(Model) {
    Model.collection.find = filter => ({ toArray: async () => clone((tables[Model.collection.name] || []).filter(row => matches(row, filter))) });
    Model.collection.distinct = async (field, filter) => [...new Map((tables[Model.collection.name] || [])
        .filter(row => matches(row, filter)).map(row => [ref(row[field]), clone(row[field])])).values()];
}
Object.values(isolated.models).forEach(attach);
// These queries are Mongo aggregations in production; adapter returns the
// fixture sums without changing or replacing the actual workbook math.
let inventoryQuantity = 7;
models.TonKho.aggregate = async () => [{ _id: productOne._id, total: inventoryQuantity }, { _id: productTwo._id, total: 2 }];
models.TonKhoLo.aggregate = async () => [{ _id: productOne._id, totalQty: 5, totalValue: 2500 }];
models.CTHoaDonBanHang.aggregate = async () => [{ _id: productOne._id, totalQty: 2, totalRevenue: 1400 }];

async function roundTrip(pack, sheetName) {
    assert.match(pack.filename, /\.xlsx$/); const buffer = await pack.workbook.xlsx.writeBuffer();
    assert.equal(Buffer.from(buffer).subarray(0, 2).toString(), 'PK');
    const decoded = new ExcelJS.Workbook(); await decoded.xlsx.load(buffer);
    const sheet = decoded.getWorksheet(sheetName); assert.ok(sheet, sheetName);
    const columns = {}; sheet.getRow(1).eachCell((cell, index) => { columns[cell.value] = index; });
    const rows = [];
    sheet.eachRow((row, number) => { if (number > 1) rows.push(Object.fromEntries(Object.entries(columns).map(([name, col]) => [name, row.getCell(col).value]))); });
    return { decoded, rows };
}
async function main() {
    assert.equal(isolated.connection.readyState, 0);
    assert.equal(isolated.models.ThuongHieu, undefined); assert.equal(isolated.models.GiaTriThuocTinh, undefined);
    const snapshot = JSON.stringify(tables);
    const pack = await sourceExport.buildSupplierPurchaseInvoiceExportPack(supplier, storeId);
    assert.equal(pack.meta.phieuCount, 3); assert.equal(pack.meta.lineCount, 4);
    assert.equal(pack.meta.totalQty, 9); assert.equal(pack.meta.totalAmount, 2600);
    let workbook = await roundTrip(pack, 'Chi tiết hóa đơn gộp');
    const lines = workbook.rows.filter(row => row['Mã phiếu nhập']);
    assert.deepEqual([...new Set(lines.map(row => row['Mã phiếu nhập']))].sort(), ['PN40', 'PN41', 'PN42']);
    assert.equal(lines.filter(row => row['Mã phiếu nhập'] === 'PN41').length, 2, 'QC children replace their parent quantity');
    assert.ok(lines.every(row => row['Mã NCC'] === supplier.ma_ncc && row['Tên NCC'] === supplier.ten_ncc && row['Ngày nhập']));
    assert.deepEqual(lines.filter(row => row['Mã phiếu nhập'] === 'PN41').map(row => row['Thuộc tính']).sort(), ['Lớn', 'Nhỏ']);
    const total = workbook.rows.find(row => row['Tên hàng'] === 'TỔNG CỘNG');
    assert.equal(total['Số lượng'], 9); assert.equal(total['Thành tiền'], 2600);
    assert.equal(workbook.decoded.getWorksheet('Thông tin').getRow(2).getCell(3).value, 3);

    const partner = await debtExport.buildSupplierDebtPartnerPack(supplier, storeId);
    workbook = await roundTrip(partner, 'Gửi đối tác');
    const partnerLines = workbook.rows.filter(row => row['Mã phiếu nhập']);
    assert.deepEqual([...new Set(partnerLines.map(row => row['Mã phiếu nhập']))].sort(), ['PN40', 'PN41', 'PN42']);
    const deductions = partnerLines.reduce((sum, row) => sum + Number(row['Giảm trừ / trả hàng'] || 0), 0);
    assert.equal(deductions, 300, 'THG contributes its two actual THN offsets once; refunds do not reduce debt again');
    assert.equal(partner.meta.totalConPhaiTra, 1800);
    assert.equal(partnerLines.find(row => row['Mã phiếu nhập'] === 'PN41')['Ghi chú đối soát'], 'Phiếu trả hàng nhập: THN000001, THN-CASH');
    assert.equal(partnerLines.find(row => row['Mã phiếu nhập'] === 'PN41')['Số lượng'], 3);
    assert.equal(workbook.rows.find(row => row['Đã thanh toán'] === 'Tổng còn phải trả')['Còn phải trả'], 1800);

    const catalog = await catalogExport.buildSupplierHangHoaExportPack(supplier, storeId);
    workbook = await roundTrip(catalog, 'Danh sách hàng hóa');
    assert.deepEqual(workbook.rows.map(row => row['Mã hàng']).sort(), ['HH001', 'HH002']);
    assert.equal(workbook.rows.find(row => row['Mã hàng'] === 'HH001')['Tồn kho'], 7);
    assert.equal(workbook.rows.find(row => row['Mã hàng'] === 'HH001')['Thương hiệu'], '', 'Missing optional catalog cannot crash or invent a name');
    assert.equal(workbook.rows.find(row => row['Mã hàng'] === 'HH001')['ĐVT'], 'kg');

    // Actual Mongoose population remains enabled when the optional schemas
    // are registered, and a missing nested attribute-group model is optional.
    const Brand = isolated.model('ThuongHieu', new isolated.Schema({ ten_thuong_hieu: String }, { collection: 'thuong_hieu' }));
    tables.thuong_hieu = [{ _id: brandId, ten_thuong_hieu: 'Thương hiệu fixture' }]; attach(Brand);
    const Attribute = isolated.model('GiaTriThuocTinh', new isolated.Schema({ ten_gia_tri: String, ma_gia_tri: String,
        thuoc_tinh_id: { type: isolated.Schema.Types.ObjectId, ref: 'ThuocTinhHang' } }, { collection: 'gia_tri_thuoc_tinh' }));
    tables.gia_tri_thuoc_tinh = [{ _id: attributeId, ten_gia_tri: 'Nhỏ', ma_gia_tri: 'SMALL', thuoc_tinh_id: attributeGroupId }]; attach(Attribute);
    workbook = await roundTrip(await sourceExport.buildSupplierPurchaseInvoiceExportPack(supplier, storeId), 'Chi tiết hóa đơn gộp');
    assert.equal(workbook.rows.find(row => row['Mã phiếu nhập'] === 'PN40')['Thuộc tính'], 'Nhỏ');
    const Group = isolated.model('ThuocTinhHang', new isolated.Schema({ ten_thuoc_tinh: String, ma_thuoc_tinh: String }, { collection: 'thuoc_tinh_hang' }));
    tables.thuoc_tinh_hang = [{ _id: attributeGroupId, ten_thuoc_tinh: 'Kích cỡ' }]; attach(Group);
    workbook = await roundTrip(await sourceExport.buildSupplierPurchaseInvoiceExportPack(supplier, storeId), 'Chi tiết hóa đơn gộp');
    assert.equal(workbook.rows.find(row => row['Mã phiếu nhập'] === 'PN40')['Thuộc tính'], 'Kích cỡ: Nhỏ');
    workbook = await roundTrip(await catalogExport.buildSupplierHangHoaExportPack(supplier, storeId), 'Danh sách hàng hóa');
    assert.equal(workbook.rows.find(row => row['Mã hàng'] === 'HH001')['Thương hiệu'], 'Thương hiệu fixture');

    const firstDetail = details[0];
    firstDetail.so_luong = 2.5; firstDetail.thanh_tien = 1250; inventoryQuantity = 7.5;
    try {
        const fractional = await sourceExport.buildSupplierPurchaseInvoiceExportPack(supplier, storeId);
        assert.equal(fractional.meta.totalQty, 9.5); assert.equal(fractional.meta.totalAmount, 2850);
        workbook = await roundTrip(fractional, 'Chi tiết hóa đơn gộp');
        const quantityCell = workbook.decoded.getWorksheet('Chi tiết hóa đơn gộp').getRow(2).getCell(11);
        assert.equal(quantityCell.value, 2.5); assert.equal(quantityCell.numFmt, '#,##0.###############');
        assert.equal(workbook.decoded.getWorksheet('Chi tiết hóa đơn gộp').getRow(2).getCell(12).numFmt, '#,##0', 'Money formatting stays unchanged');
        workbook = await roundTrip(await catalogExport.buildSupplierHangHoaExportPack(supplier, storeId), 'Danh sách hàng hóa');
        const inventoryCell = workbook.decoded.getWorksheet('Danh sách hàng hóa').getRow(2).getCell(16);
        assert.equal(inventoryCell.value, 7.5); assert.equal(inventoryCell.numFmt, '#,##0.###############');
    } finally { firstDetail.so_luong = 2; firstDetail.thanh_tien = 1000; inventoryQuantity = 7; }

    const empty = { _id: oid(999), ma_ncc: 'NCC-EMPTY', ten_ncc: 'Không phát sinh' };
    workbook = await roundTrip(await sourceExport.buildSupplierPurchaseInvoiceExportPack(empty, storeId), 'Chi tiết hóa đơn gộp'); assert.equal(workbook.rows.length, 0);
    workbook = await roundTrip(await catalogExport.buildSupplierHangHoaExportPack(empty, storeId), 'Danh sách hàng hóa'); assert.equal(workbook.rows.length, 0);
    workbook = await roundTrip(await debtExport.buildSupplierDebtPartnerPack(empty, storeId), 'Gửi đối tác'); assert.equal(workbook.rows.length, 0);
    // Optional test catalogs were the only fixture additions; exporter never
    // mutates source documents, source membership, quantities or amounts.
    const final = { ...tables }; delete final.thuong_hieu; delete final.gia_tri_thuoc_tinh; delete final.thuoc_tinh_hang;
    assert.equal(JSON.stringify(final), snapshot); assert.equal(isolated.connection.readyState, 0);
    console.log('PASS real supplier XLSX builders/schema/population: standalone PN + all GPN source rows, QC expansion, THG/THN source-only offsets/refunds, no duplicated quantity/amount/debt, scope/source exclusions, empty workbooks, missing/registered optional catalogs, ExcelJS round-trip; no database.');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
