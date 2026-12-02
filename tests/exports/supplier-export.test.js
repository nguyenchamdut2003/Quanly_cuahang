const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { once } = require('node:events');
const express = require('express');
const ExcelJS = require('exceljs');
const JSZip = require('jszip');
const mongoose = require('mongoose');
const root = path.resolve(__dirname, '../..');
const id = number => String(number).padStart(24, '0');
const oid = value => String(value && value._id || value || '');
const copy = value => JSON.parse(JSON.stringify(value));

// Every application dependency is injected. This test loads neither app.js,
// db.model.js, .env nor any live connection, and generates only memory files.
function load(relative, dependencies) {
    const module = { exports: {} };
    vm.runInNewContext(fs.readFileSync(path.join(root, relative), 'utf8'), {
        module, exports: module.exports, console, Buffer, URLSearchParams, Date,
        require(name) { assert(Object.hasOwn(dependencies, name), 'Unexpected dependency ' + name); return dependencies[name]; }
    }, { filename: relative });
    return module.exports;
}
function matches(row, filter = {}) {
    return Object.entries(filter).every(([key, expected]) => {
        if (key === '$or') return expected.some(clause => matches(row, clause));
        if (key === '$and') return expected.every(clause => matches(row, clause));
        const actual = key.split('.').reduce((value, part) => value == null ? undefined : value[part], row);
        if (expected && typeof expected === 'object' && !expected._bsontype) {
            return Object.entries(expected).every(([op, value]) => {
                if (op === '$ne') return value === null ? actual != null : oid(actual) !== oid(value);
                if (op === '$in') return value.some(item => oid(actual) === oid(item));
                if (op === '$nin') return value.every(item => oid(actual) !== oid(item));
                if (op === '$exists') return value ? actual !== undefined : actual === undefined;
                if (op === '$gt') return Number(actual) > Number(value);
                if (op === '$gte') return Number(actual) >= Number(value);
                if (op === '$lte') return Number(actual) <= Number(value);
                throw new Error('Unimplemented fixture operator ' + op);
            });
        }
        return expected === null ? actual == null : oid(actual) === oid(expected);
    });
}
function query(rows) {
    return { setOptions() { return this; }, populate() { return this; }, select() { return this; }, sort() { return this; },
        limit() { return this; }, skip() { return this; }, async lean() { return copy(rows); },
        async distinct(key) { return [...new Set(rows.map(row => oid(row[key])).filter(Boolean))]; } };
}
function cell(sheet, row, header) {
    const index = sheet.getRow(1).values.findIndex(value => value === header);
    assert(index > 0, 'Missing Excel column: ' + header);
    return sheet.getRow(row).getCell(index).value;
}
async function readWorkbook(buffer) {
    assert.equal(Buffer.from(buffer).subarray(0, 2).toString(), 'PK', 'XLSX is a real ZIP-based file');
    const workbook = new ExcelJS.Workbook(); await workbook.xlsx.load(buffer);
    assert.ok(workbook.worksheets.length, 'Generated file has readable worksheets');
    return workbook;
}

function fixture() {
    const state = { empty: false, xnbQuantity: 2, calls: [], rowsRead: [] };
    const store = id(1), otherStore = id(2), supplierId = id(3), otherSupplierId = id(4);
    const supplier = { _id: supplierId, cua_hang_id: store, ma_ncc: 'NCC0001', ten_ncc: 'Nhà cung cấp kiểm thử',
        sdt: '0901234567', email: 'ncc@example.test', ten_cong_ty: 'Công ty mẫu', ma_so_thue: '0123456789',
        tong_mua: 999999, tong_no: 888888, ghi_chu: 'Thông tin giữ nguyên', trang_thai: 'inactive' };
    const products = [
        { _id: id(201), cua_hang_id: store, nha_cung_cap_id: { _id: supplierId, ten_ncc: supplier.ten_ncc }, ma_hang: 'HH001', ten_hang: 'Gạo',
            don_vi_tinh_id: { ma_don_vi: 'KG', ten_don_vi: 'kg' }, gia_von: 100, gia_nhap_cuoi: 100, trang_thai: 'active', ban_truc_tiep: true },
        { _id: id(202), cua_hang_id: store, nha_cung_cap_id: { _id: supplierId, ten_ncc: supplier.ten_ncc }, ma_hang: 'HH002', ten_hang: 'Đậu',
            don_vi_tinh_id: { ma_don_vi: 'KG', ten_don_vi: 'kg' }, gia_von: 200, gia_nhap_cuoi: 200, trang_thai: 'inactive', ban_truc_tiep: false }
    ];
    const purchases = [
        { _id: id(101), ma_phieu_nhap: 'PN_RIENG', tong_tien: 200, can_tra_ncc: 200, da_tra_ncc: 50, con_no_ncc: 130 },
        { _id: id(102), ma_phieu_nhap: 'PN_NGUON_GPN_1', tong_tien: 600, can_tra_ncc: 600, da_tra_ncc: 100, con_no_ncc: 440, phieu_nhap_tong_hop_id: id(150) },
        { _id: id(103), ma_phieu_nhap: 'PN_NGUON_GPN_2', tong_tien: 200, can_tra_ncc: 200, da_tra_ncc: 0, con_no_ncc: 160, phieu_nhap_tong_hop_id: id(150) },
        { _id: id(104), ma_phieu_nhap: 'PN_FOREIGN_STORE', tong_tien: 9000, can_tra_ncc: 9000, con_no_ncc: 9000, cua_hang_id: otherStore },
        { _id: id(105), ma_phieu_nhap: 'PN_INACTIVE', tong_tien: 9000, can_tra_ncc: 9000, con_no_ncc: 9000, trang_thai_du_lieu: 'inactive' }
    ].map(row => ({ nha_cung_cap_id: supplierId, cua_hang_id: store, trang_thai: 'completed', trang_thai_du_lieu: 'active', ngay_nhap: '2026-01-10T08:00:00Z', ...row }));
    const details = [
        { _id: id(301), phieu_nhap_id: id(101), hang_hoa_id: products[0], so_luong: 2, don_gia_nhap: 100, thanh_tien: 200 },
        { _id: id(302), phieu_nhap_id: id(102), hang_hoa_id: products[1], so_luong: 3, don_gia_nhap: 200, thanh_tien: 600 },
        { _id: id(303), phieu_nhap_id: id(103), hang_hoa_id: products[0], so_luong: 4, don_gia_nhap: 50, thanh_tien: 200,
            lot_info: { ma_lo: 'LO_GPN', quy_cach_items: [{ ten_quy_cach: 'Lớn', so_luong: 2, don_gia_nhap: 50, thanh_tien: 100 }, { ten_quy_cach: 'Nhỏ', so_luong: 2, don_gia_nhap: 50, thanh_tien: 100 }] } }
    ].map(row => ({ don_vi_tinh_id: { ten_don_vi: 'kg' }, ...row }));
    const returns = [
        { _id: id(401), ma_phieu_tra_nhap: 'THN_RIENG', phieu_nhap_id: id(101), tong_tien_tra: 20, gia_tri_can_tru_cong_no: 20, ncc_can_tra: 0, ncc_da_tra: 0, ncc_con_phai_tra: 0 },
        { _id: id(402), ma_phieu_tra_nhap: 'THN_NGUON_THG_1', phieu_nhap_id: id(102), phieu_tra_tong_hop_id: id(450), tong_tien_tra: 60, gia_tri_can_tru_cong_no: 60, ncc_can_tra: 0, ncc_da_tra: 0, ncc_con_phai_tra: 0 },
        { _id: id(403), ma_phieu_tra_nhap: 'THN_NGUON_THG_2', phieu_nhap_id: id(103), phieu_tra_tong_hop_id: id(450), tong_tien_tra: 40, gia_tri_can_tru_cong_no: 40, ncc_can_tra: 0, ncc_da_tra: 0, ncc_con_phai_tra: 0 }
    ].map(row => ({ nha_cung_cap_id: supplierId, cua_hang_id: store, trang_thai: 'completed', trang_thai_du_lieu: 'active', ngay_tra: '2026-01-11T08:00:00Z', ...row }));
    const ledger = purchases.slice(0, 3).map(row => ({ _id: id(500 + Number(row._id.slice(-3))), nha_cung_cap_id: supplierId, cua_hang_id: store,
        loai: 'tang_no', so_tien: row.can_tra_ncc, phieu_nhap_id: { _id: row._id, ma_phieu_nhap: row.ma_phieu_nhap }, ngay: '2026-01-10T08:00:00Z' }));
    ledger.push({ _id: id(600), nha_cung_cap_id: supplierId, cua_hang_id: store, loai: 'thanh_toan', so_tien: 150, ngay: '2026-01-11T09:00:00Z', phieu_thu_chi_id: { ma_phieu: 'PC001', loai_phieu: 'chi' } },
        ...returns.map(row => ({ _id: id(600 + Number(row._id.slice(-3))), nha_cung_cap_id: supplierId, cua_hang_id: store,
            loai: 'giam_no', so_tien: row.gia_tri_can_tru_cong_no, phieu_tra_nhap_id: row, ngay: '2026-01-12T09:00:00Z' })));
    const addresses = [{ _id: id(701), nha_cung_cap_id: supplierId, ma_dia_chi: 'DCNCC001', ten_nguoi_nhan: 'Người nhận', sdt_nguoi_nhan: '0901234567',
        dia_chi_day_du: '12 Đường mẫu', loai_dia_chi: 'kho_giao_hang', mac_dinh: true, trang_thai: 'active' }];
    const datasets = { HangHoa: products, PhieuNhap: purchases, CTPhieuNhap: details, PhieuTraHangNhap: returns,
        CongNoNhaCungCap: ledger, GiaoDichCongNoNhaCungCap: [], DiaChiNhaCungCap: addresses,
        BangGia: [{ _id: id(801), cua_hang_id: store, ten_bang_gia: 'Giá bán lẻ', trang_thai: 'active' }],
        CTBangGia: [{ hang_hoa_id: id(201), bang_gia_id: id(801), gia_ban: 150 }] };
    const models = {};
    for (const [name, rows] of Object.entries(datasets)) models[name] = {
        find(filter = {}) { state.rowsRead.push([name, filter]); return query(state.empty ? [] : rows.filter(row => matches(row, filter))); },
        async distinct(key, filter) { return state.empty ? [] : [...new Set(rows.filter(row => matches(row, filter)).map(row => oid(row[key])))]; }
    };
    models.TonKho = { aggregate: async () => state.empty ? [] : [{ _id: id(201), total: 5 }, { _id: id(202), total: 3 }] };
    models.TonKhoLo = { aggregate: async () => [] }; models.CTHoaDonBanHang = { aggregate: async () => [] };
    models.NhaCungCap = {
        find: filter => query(state.empty ? [] : [supplier].filter(row => matches(row, filter))),
        findOne: filter => query([supplier, { _id: otherSupplierId, cua_hang_id: otherStore }].find(row => matches(row, filter)) || null)
    };
    const purchaseExport = load('services/supplierPurchaseInvoiceExport.service.js', { mongoose, exceljs: ExcelJS, '../models/kiot.model': models });
    const productExport = load('services/supplierHangHoaExport.service.js', { mongoose, exceljs: ExcelJS, '../models/kiot.model': models });
    const debtExport = load('services/supplierDebtExport.service.js', { mongoose, exceljs: ExcelJS, archiver: require('archiver'),
        '../models/kiot.model': models, '../utils/debtPeriodExport': require('../../utils/debtPeriodExport') });
    const totals = () => state.empty ? {} : { [supplierId]: { tong_mua: 1000, tong_no: 730, da_tra_tong: 150 } };
    const metrics = { aggregateSupplierPurchaseTotals: async requested => { assert.equal(oid(requested), store); return totals(); },
        applySupplierTotalsFromMap(row, map) { Object.assign(row, map[row._id] || { tong_mua: 0, tong_no: 0, da_tra_tong: 0 }); },
        aggregateSupplierDebtDayInfo: async () => ({}), applySupplierDebtDayInfo() {}, normalizeDebtWarnSettings: () => ({}),
        applySupplierDebtWarning() {}, filterSuppliersByDebtWarning: value => value, sortSuppliersByDebtDaySort: value => value };
    const detail = { mapNhapHangStatus: status => status === 'completed' ? 'Hoàn thành' : status, mapTraHangStatus: status => status === 'completed' ? 'Hoàn thành' : status,
        mapSupplierPurchaseHistoryType: value => value, mapXuatNoiBoStatus: status => status === 'completed' ? 'Hoàn thành' : status,
        loadSupplierInternalExportHistory: async (row, requested) => { assert.equal(row._id, supplierId); assert.equal(requested, store); return state.empty ? [] : [{ ma_xuat_noi_bo: 'XNB001', loai_xuat: 'Dùng nội bộ', kho: 'Kho A', ten_hang_hoa: 'Gạo, Đậu', tong_so_luong: state.xnbQuantity, tong_gia_tri: 250, thoi_gian: '2026-01-12T08:00:00Z', nguoi_tao: 'Quản trị', nguoi_nhan: supplier.ten_ncc, trang_thai: 'completed' }]; } };
    const debtHelper = { resolveSupplierDaThanhToan: row => Number(row.da_tra_tong || 0) };
    const common = { ...models, mongoose, ExcelJS, buildSupplierHangHoaExportPack: productExport.buildSupplierHangHoaExportPack,
        buildSupplierPurchaseInvoiceExportPack: purchaseExport.buildSupplierPurchaseInvoiceExportPack, handleSupplierDebtExport: debtExport.handleSupplierDebtExport,
        getUserName: user => user && user.ho_ten || '', normalizeIdParam: value => String(value || '').trim(), resolveStoreId: async req => req.session.cua_hang_id,
        buildSupplierStoreAccessQuery: requested => ({ $or: [{ cua_hang_id: requested }, { cua_hang_id: null }] }) };
    const filter = { getDateRange: () => ({}), normalizeFilterQuery: value => value || {}, buildSupplierQueryFromFilter: () => ({}), filterSuppliersByComputedTotals: value => value };
    const helper = load('controllers/nhacungcapcontroller/helpers/excel.helper.js', { './common.helper': common,
        '../../../services/addressTypeLifecycle.service': { loadAddressTypes: async options => { assert.equal(options.includeInactive, true); return [{ ma_loai: 'kho_giao_hang', ten_loai: 'Kho giao hàng', trang_thai: 'inactive' }]; } },
        './filter.helper': filter, './debt.helper': debtHelper, './detail.helper': detail, './metrics.helper': metrics });
    const controller = load('controllers/nhacungcapcontroller/export.controller.js', { './helpers/common.helper': common, './helpers/filter.helper': filter,
        './helpers/metrics.helper': metrics, './helpers/excel.helper': helper, '../../utils/supplierPermission': require('../../utils/supplierPermission') });
    return { state, supplier, store, otherStore, supplierId, otherSupplierId, helper, controller, purchaseExport, productExport, debtExport };
}

async function main() {
    const f = fixture(); let checks = 0;
    const verify = async (name, work) => { await work(); checks++; console.log('PASS ' + name); };
    await verify('real purchase-invoice workbook retains standalone and GPN source lines once, including split lot specifications', async () => {
        const pack = await f.purchaseExport.buildSupplierPurchaseInvoiceExportPack(f.supplier, f.store);
        assert.deepEqual({ ...pack.meta }, { phieuCount: 3, lineCount: 4, totalQty: 9, totalAmount: 1000 });
        const workbook = await readWorkbook(await pack.workbook.xlsx.writeBuffer()); const sheet = workbook.getWorksheet('Chi tiết hóa đơn gộp');
        assert.equal(cell(sheet, 2, 'Mã phiếu nhập'), 'PN_RIENG'); assert.equal(cell(sheet, 3, 'Mã phiếu nhập'), 'PN_NGUON_GPN_1');
        assert.equal(cell(sheet, 4, 'Mã phiếu nhập'), 'PN_NGUON_GPN_2'); assert.equal(cell(sheet, 5, 'Mã phiếu nhập'), 'PN_NGUON_GPN_2');
        assert.equal(cell(sheet, 2, 'Mã NCC'), 'NCC0001'); assert.equal(cell(sheet, 2, 'Mã hàng'), 'HH001'); assert.equal(cell(sheet, 2, 'Đơn giá'), 100);
        assert.equal(cell(sheet, 7, 'Số lượng'), 9); assert.equal(cell(sheet, 7, 'Thành tiền'), 1000);
    });
    await verify('real product workbook deduplicates direct and purchase product membership and preserves historical inactive goods', async () => {
        const pack = await f.productExport.buildSupplierHangHoaExportPack(f.supplier, f.store);
        const workbook = await readWorkbook(await pack.workbook.xlsx.writeBuffer()); const sheet = workbook.getWorksheet('Danh sách hàng hóa');
        assert.equal(sheet.rowCount, 3); assert.equal(cell(sheet, 2, 'Mã hàng'), 'HH001'); assert.equal(cell(sheet, 3, 'Mã hàng'), 'HH002');
        assert.equal(cell(sheet, 2, 'Tồn kho'), 5); assert.equal(cell(sheet, 2, 'Giá cố định'), 0); assert.equal(cell(sheet, 2, 'Giá bán lẻ'), 150);
    });
    await verify('real partner debt workbook counts THN and THG source offsets once and keeps stored outstanding balances', async () => {
        const pack = await f.debtExport.buildSupplierDebtPartnerPack(f.supplier, f.store);
        assert.equal(pack.meta.purchaseCount, 3); assert.equal(pack.meta.totalConPhaiTra, 730);
        const workbook = await readWorkbook(await pack.workbook.xlsx.writeBuffer()); const sheet = workbook.getWorksheet('Gửi đối tác');
        assert.equal(cell(sheet, 2, 'Giảm trừ / trả hàng'), 20); assert.equal(cell(sheet, 3, 'Giảm trừ / trả hàng'), 60); assert.equal(cell(sheet, 4, 'Giảm trừ / trả hàng'), 40);
        assert.equal(cell(sheet, 6, 'Còn phải trả'), 730);
    });
    const app = express();
    app.use((req, _res, next) => { req.isAuthenticated = () => true; req.user = { vai_tro: 'admin', trang_thai: 'active', cua_hang_id: f.store }; req.session = { cua_hang_id: f.store }; next(); });
    const routes = load('routes/nhaCungCap.js', { express, multer: require('multer'),
        '../middlewares/auth.middleware': require('../../middlewares/auth.middleware'),
        '../controllers/nhacungcapcontroller': new Proxy(f.controller, { get: (target, name) => target[name] || ((_req, res) => res.sendStatus(204)) }) });
    app.use('/nha-cung-cap', routes);
    app.use((error, _req, res, _next) => res.status(error.status || error.statusCode || 500).json({ error: error.message }));
    const server = app.listen(0, '127.0.0.1');
    try {
        await once(server, 'listening'); const base = 'http://127.0.0.1:' + server.address().port;
        const sections = ['info', 'address', 'history', 'xnb', 'hang-hoa', 'hang_hoa', 'hoa-don-gop', 'hoa_don_gop', 'chi-tiet-nhap'];
        for (const empty of [false, true]) {
            f.state.empty = empty;
            for (const section of sections) await verify('HTTP ' + section + ' downloads readable Excel, ' + (empty ? 'no activity' : 'with activity'), async () => {
                const response = await fetch(base + '/nha-cung-cap/' + f.supplierId + '/export/' + section, { redirect: 'manual' });
                assert.equal(response.status, 200, await response.clone().text());
                assert.match(response.headers.get('content-type'), /spreadsheetml/); assert.match(response.headers.get('content-disposition'), /attachment; filename=".*\.xlsx"/);
                const workbook = await readWorkbook(Buffer.from(await response.arrayBuffer()));
                if (section === 'info') {
                    const sheet = workbook.getWorksheet('Thông tin'); assert.equal(cell(sheet, 2, 'Mã NCC'), 'NCC0001');
                    assert.equal(cell(sheet, 2, 'Tổng mua'), empty ? 0 : 1000); assert.equal(cell(sheet, 2, 'Tổng nợ'), empty ? 0 : 730); assert.equal(cell(sheet, 2, 'Đã thanh toán'), empty ? 0 : 150);
                }
                if (section === 'address' && !empty) assert.equal(cell(workbook.getWorksheet('Địa chỉ'), 2, 'Loại địa chỉ'), 'Kho giao hàng');
                if (section === 'history') assert.equal(workbook.getWorksheet('Lịch sử').rowCount, empty ? 1 : 7);
                if (section === 'xnb' && !empty) { const sheet = workbook.getWorksheet('Xuat dung noi bo'); assert.equal(cell(sheet, 2, 'Tổng SL'), 2); assert.equal(cell(sheet, 2, 'Tổng giá trị'), 250); assert.equal(cell(sheet, 2, 'Tên hàng hóa'), 'Gạo, Đậu'); }
                if (section === 'hoa-don-gop' && empty) assert.equal(workbook.getWorksheet('Chi tiết hóa đơn gộp').rowCount, 1);
            });
            await verify('HTTP supplier list downloads readable Excel, ' + (empty ? 'empty list' : 'with supplier'), async () => {
                const response = await fetch(base + '/nha-cung-cap/export.xlsx'); assert.equal(response.status, 200);
                const workbook = await readWorkbook(Buffer.from(await response.arrayBuffer())); assert.equal(workbook.getWorksheet('Nhà cung cấp').rowCount, empty ? 1 : 2);
            });
            for (const period of ['', '&periodMode=range&dateFrom=2026-01-01&dateTo=2026-01-31']) for (const variant of ['quan-tri', 'doi-tac', 'both']) {
                await verify('HTTP debt ' + variant + (period ? ' period' : ' all') + ', ' + (empty ? 'no activity' : 'with activity'), async () => {
                    const response = await fetch(base + '/nha-cung-cap/' + f.supplierId + '/export/debt?file=' + variant + period);
                    assert.equal(response.status, 200, await response.clone().text()); const buffer = Buffer.from(await response.arrayBuffer());
                    if (variant === 'both') {
                        assert.match(response.headers.get('content-type'), /zip/); const zip = await JSZip.loadAsync(buffer);
                        const files = Object.values(zip.files).filter(file => !file.dir); assert.equal(files.length, 2);
                        for (const file of files) { assert.match(file.name, /\.xlsx$/); await readWorkbook(await file.async('nodebuffer')); }
                    } else { assert.match(response.headers.get('content-type'), /spreadsheetml/); await readWorkbook(buffer); }
                });
            }
        }
        await verify('HTTP internal export preserves fractional quantity and displays its decimal without changing money format', async () => {
            f.state.empty = false; f.state.xnbQuantity = 2.5;
            const response = await fetch(base + '/nha-cung-cap/' + f.supplierId + '/export/xnb');
            assert.equal(response.status, 200);
            const workbook = await readWorkbook(Buffer.from(await response.arrayBuffer())); const sheet = workbook.getWorksheet('Xuat dung noi bo');
            assert.equal(cell(sheet, 2, 'Tổng SL'), 2.5);
            const quantityIndex = sheet.getRow(1).values.findIndex(value => value === 'Tổng SL');
            const moneyIndex = sheet.getRow(1).values.findIndex(value => value === 'Tổng giá trị');
            assert.ok(sheet.getRow(2).getCell(quantityIndex).numFmt.includes('.'), 'Fractional quantity is visible in Excel');
            assert.equal(sheet.getRow(2).getCell(moneyIndex).numFmt, '#,##0');
            assert.equal(cell(sheet, 2, 'Tổng giá trị'), 250);
            f.state.xnbQuantity = 2;
        });
        await verify('invalid supplier/section and invalid debt dates keep existing redirects, foreign private supplier denied', async () => {
            for (const url of ['/nha-cung-cap/bad/export/info', '/nha-cung-cap/' + f.supplierId + '/export/not-a-section',
                '/nha-cung-cap/' + f.supplierId + '/export/debt?periodMode=range']) {
                const response = await fetch(base + url, { redirect: 'manual' }); assert.equal(response.status, 302); assert.match(response.headers.get('location'), /error=/);
            }
            assert.equal((await fetch(base + '/nha-cung-cap/' + f.otherSupplierId + '/export/info', { redirect: 'manual' })).status, 404);
        });
        console.log(`RESULT: ${checks} supplier Excel checks passed; all files generated and reloaded in memory, no DB/environment.`);
    } finally { await new Promise(resolve => server.close(resolve)); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
