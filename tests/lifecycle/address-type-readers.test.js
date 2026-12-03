const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const mongoose = require('mongoose');
const ExcelJS = require('exceljs');

// Execute the real list/tab/export orchestration against memory collaborators.
// No environment, application bootstrap, DB model or connected session is read.
const root = path.resolve(__dirname, '../..');
const id = number => String(number).padStart(24, '0');
const storeId = id(1), entityId = id(2);
const types = [
    { _id: id(11), ma_loai: 'khac', ten_loai: 'Khác', trang_thai: 'active', usage: { customers: 0, suppliers: 0, total: 0 } },
    { _id: id(12), ma_loai: 'kho_giao', ten_loai: 'Kho giao hàng', trang_thai: 'inactive', usage: { customers: 5, suppliers: 3, total: 8 } }
];
const addresses = [{ _id: id(21), khach_hang_id: entityId, nha_cung_cap_id: entityId,
    loai_dia_chi: 'kho_giao', trang_thai: 'active', dia_chi_day_du: 'Địa chỉ giữ nguyên', sdt_nguoi_nhan: '0901234567' }];
const originalAddresses = JSON.stringify(addresses);
const loadCalls = [];
const clone = value => JSON.parse(JSON.stringify(value));
async function loadAddressTypes(options) { loadCalls.push(options); return clone(options && options.includeInactive ? types : types.filter(type => type.trang_thai === 'active')).map(type => { if (!options.withUsage) delete type.usage; return type; }); }
function query(value) { return { populate() { return this; }, select() { return this; }, sort() { return this; }, skip() { return this; }, limit() { return this; }, async lean() { return clone(value); } }; }
function load(relative, dependencies) {
    const module = { exports: {} };
    vm.runInNewContext(fs.readFileSync(path.join(root, relative), 'utf8'), { module, exports: module.exports, console, URLSearchParams, Date,
        require(name) { assert(Object.hasOwn(dependencies, name), 'Unexpected dependency ' + name); return dependencies[name]; }
    }, { filename: relative });
    return module.exports;
}
const normalizeIdParam = value => String(value || '').trim();
const filter = { normalizeFilterQuery: value => value || {}, buildFilterQueryString: () => '', buildCustomerQueryFromFilter: () => ({}),
    applyCreatorFilter: async () => {}, makeRangeFilter: () => null, buildSupplierQueryFromFilter: () => ({}),
    hasFilterQueryValue: value => value !== undefined && value !== '', formatFilterMoneyDisplay: String };
const customerHelper = { getCreatorName: () => '', formatGenderLabel: String, formatCustomerStatusLabel: String, formatDetailText: value => value || '' };
const common = { normalizeIdParam, formatDate: () => '', formatDateOnly: () => '' };
const customerModel = { countDocuments: async () => 0, find: () => query([]), findOne: () => query({ _id: entityId, ma_khach_hang: 'KH_TEST', ten_khach_hang: 'Khách hàng' }) };
const addressModel = { find: criteria => { assert.equal(criteria.trang_thai, 'active', 'Existing active address filter is unchanged'); return query(addresses); } };
const typeService = { loadAddressTypes };
const request = { query: {}, session: { cua_hang_id: storeId }, user: { trang_thai: 'active', vai_tro: 'admin' } };
function checkLists(locals, management) {
    assert.deepEqual(Array.from(locals.addressTypes, row => row.ma_loai), ['khac']);
    assert.equal(locals.addressTypesAll.find(row => row.ma_loai === 'kho_giao').ten_loai, 'Kho giao hàng');
    if (management) assert.equal(locals.addressTypeManagement.find(row => row.ma_loai === 'kho_giao').usage.total, 8);
}

async function main() {
    const khList = load('controllers/khachhangcontroller/services/list.service.js', {
        '../../../models/kiot.model': { KhachHang: customerModel }, '../helpers/filter.helper': filter,
        '../helpers/common.helper': common, '../helpers/customer.helper': customerHelper,
        './metrics.service': { loadCustomerFinancialMetrics: async () => ({}), aggregateCustomerAdvanceBalances: async () => ({}), applyCustomerAdvanceFromMap: () => {} },
        '../../../utils/storeScope': { resolveStoreId: async () => storeId }, './group.service': { loadCustomerGroups: async () => [] }, './addressType.service': typeService
    });
    const khListLocals = await khList.loadCustomerListPage({ req: request, user: request.user });
    checkLists(khListLocals); assert.equal(khListLocals.addressTypeManagement[1].usage, undefined); assert.equal(loadCalls.at(-1).withUsage, undefined); assert.equal(khListLocals.canManageAddressTypes, true);
    assert.equal((await khList.loadCustomerListPage({ req: { ...request, storeHistory: true }, user: request.user })).canManageAddressTypes, false);
    const khDetail = load('controllers/khachhangcontroller/services/detail.service.js', {
        '../../../models/kiot.model': { KhachHang: customerModel, DiaChiKhachHang: addressModel }, '../helpers/common.helper': common,
        '../helpers/customer.helper': customerHelper, '../helpers/filter.helper': filter,
        './group.service': { loadCustomerGroups: async () => [] }, './addressType.service': typeService
    });
    const khTab = await khDetail.loadCustomerAddressesTab({ customerId: entityId });
    checkLists(khTab); assert.equal(khTab.customerAddresses[0].loai_dia_chi, 'kho_giao');
    const supplier = { _id: entityId, cua_hang_id: storeId, ma_ncc: 'NCC_TEST', ten_ncc: 'NCC' };
    const supplierModel = { countDocuments: async () => 0, find: () => query([]), findById: () => query(supplier) };
    const supplierCommon = { ...common, NhaCungCap: supplierModel, DiaChiNhaCungCap: addressModel, mongoose,
        measureAsync: (_label, fn) => fn(), resolveStoreId: async () => storeId, loadAddressTypes, loadSupplierGroups: async () => [], buildSupplierStoreAccessQuery: () => ({}),
        SUPPLIER_DEBT_WARN_DEFAULT_DAYS: 10, getUserName: () => 'Fixture Admin' };
    const metrics = { SUPPLIER_DEBT_WARN_DEFAULT_DAYS: 10, normalizeDebtWarnSettings: () => ({ warnMinDays: 10 }),
        aggregateSupplierPurchaseTotals: async () => ({}), applySupplierTotalsFromMap: () => {} };
    const debt = { resolveSupplierDaThanhToan: () => 0, buildDebtReconciliation: () => ({}) };
    const nccList = load('controllers/nhacungcapcontroller/list.controller.js', {
        './helpers/common.helper': supplierCommon, './helpers/filter.helper': filter,
        './helpers/metrics.helper': metrics, './helpers/debt.helper': debt, './helpers/detail.helper': {}
    });
    let rendered;
    await nccList.index(request, { render(_view, locals) { rendered = locals; } }, error => { throw error; });
    checkLists(rendered); assert.equal(rendered.canManageAddressTypes, true);
    assert.equal(loadCalls.at(-1).withUsage, undefined);
    assert.equal(rendered.addressTypeManagement[1].usage, undefined);
    await nccList.index({ ...request, storeHistory: true }, { render(_view, locals) { rendered = locals; } }, error => { throw error; });
    assert.equal(rendered.canManageAddressTypes, false);
    const nccDetail = load('controllers/nhacungcapcontroller/helpers/detail.helper.js', {
        './common.helper': supplierCommon, './filter.helper': filter, './metrics.helper': metrics, './debt.helper': debt,
        '../../../services/profitReport.service': { buildProfitBySupplierAddressReport: async () => ({ rows: [] }) },
        '../../../models/phieunhap.model': {}, '../../../models/kiot.model': {}, '../../../services/purchaseReturnGroupList.service': {}
    });
    const nccTab = await nccDetail.loadSupplierDetailTabRenderLocals(request, entityId, 'address');
    checkLists(nccTab); assert.equal(nccTab.supplierAddresses[0].loai_dia_chi, 'kho_giao');

    const excel = { ExcelJS, exportText: value => value == null ? '' : value, exportMoney: Number, exportDate: () => '',
        exportCustomerType: String, exportGender: String, exportStatus: String, exportAddress: address => address.dia_chi_day_du,
        exportRelatedCode: () => '', safeExportFilenamePart: String, addInfoSheet: () => {},
        addExportSheet(workbook, name, columns, rows) { const sheet = workbook.addWorksheet(name); sheet.columns = columns; sheet.addRows(rows); return sheet; } };
    const exportDependencies = { '../../../../models/kiot.model': { KhachHang: customerModel, DiaChiKhachHang: addressModel },
        '../../helpers/common.helper': common, '../group.service': { loadCustomerGroups: async () => [] },
        '../addressType.service': typeService, '../../helpers/excel.helper': excel };
    const khSection = load('controllers/khachhangcontroller/services/export/customerSectionExport.service.js', exportDependencies);
    const section = await khSection.buildCustomerSectionWorkbook(entityId, 'address');
    assert.equal(section.workbook.getWorksheet('Danh sách địa chỉ').getRow(2).getCell('loai_dia_chi').value, 'Kho giao hàng');
    const khWorkbook = load('controllers/khachhangcontroller/services/export/customerDetailExport.service.js', {
        ...exportDependencies, '../history.service': { loadFullCustomerHistory: async () => ({ orders: [], invoices: [], returns: [], debts: [] }) }
    });
    const workbook = await khWorkbook.buildCustomerDetailWorkbook(entityId);
    assert.equal(workbook.workbook.getWorksheet('Danh sách địa chỉ').getRow(2).getCell('loai_dia_chi').value, 'Kho giao hàng');
    const nccWorkbook = load('controllers/nhacungcapcontroller/helpers/excel.helper.js', {
        './common.helper': { ...supplierCommon, ExcelJS }, './filter.helper': filter, './debt.helper': debt, './detail.helper': {},
        './metrics.helper': metrics,
        '../../../services/addressTypeLifecycle.service': typeService
    });
    const supplierExport = await nccWorkbook.exportSupplierDetailWorkbook('address', supplier, storeId);
    assert.equal(supplierExport.workbook.getWorksheet('Địa chỉ').getRow(2).getCell('loai_dia_chi').value, 'Kho giao hàng');
    assert.ok(loadCalls.length >= 7);
    assert.equal(loadCalls.every(options => options && options.includeInactive === true), true);
    assert.equal(JSON.stringify(addresses), originalAddresses, 'All render/export paths are read-only for address classification');
    console.log('PASS address type readers: customer/supplier lists keep active choices and all-state types without eager usage counts; both lazy tabs retain inactive names/codes; customer full/section and supplier address exports keep inactive labels; history mode is read-only; no DB.');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
