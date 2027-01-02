var { KhachHang, DiaChiKhachHang, DonHang, HoaDonBanHang, PhieuTraHang, CongNoKhachHang } = require('../../../models/kiot.model');
var {
    normalizeIdParam,
    formatDate,
    formatDateOnly
} = require('../helpers/common.helper');
var {
    formatGenderLabel,
    formatCustomerStatusLabel,
    formatDetailText,
    getCreatorName
} = require('../helpers/customer.helper');
var {
    normalizeFilterQuery,
    buildFilterQueryString
} = require('../helpers/filter.helper');
var { loadCustomerFinancialMetrics } = require('./metrics.service');
var { loadCustomerGroups } = require('./group.service');
var { loadAddressTypes } = require('./addressType.service');

var { resolveCurrentStoreId } = require('../../../utils/storeScope');
var { loadCustomerContainerHistory } = require('../../../services/supplierContainerHistory.service');

var TAB_PAGE_SIZE = 10;

function parsePage(value) {
    var page = parseInt(value, 10);
    if (!Number.isFinite(page) || page < 1) return 1;
    return page;
}

function buildPagination(page, total, limit) {
    var totalPages = Math.max(1, Math.ceil(Number(total || 0) / limit));
    page = Math.min(Math.max(1, page), totalPages);
    var from = total > 0 ? ((page - 1) * limit) + 1 : 0;
    var to = total > 0 ? Math.min(total, page * limit) : 0;
    return {
        page: page,
        limit: limit,
        total: Number(total || 0),
        totalPages: totalPages,
        from: from,
        to: to,
        hasPrev: page > 1,
        hasNext: page < totalPages
    };
}

function makeTabContext(options) {
    options = options || {};
    var customerId = String(options.customerId || '');
    var tab = options.tab || '';
    return {
        selectedCustomer: options.selectedCustomer,
        baseUrl: '/khach-hang/api/' + encodeURIComponent(customerId) + '/' + tab,
        formatDate: formatDate,
        formatDateOnly: formatDateOnly,
        formatDetailText: formatDetailText
    };
}

async function findCustomer(customerId) {
    var cid = normalizeIdParam(customerId);
    if (!cid || !/^[a-f0-9]{24}$/i.test(cid)) return null;
    return KhachHang.findOne({ _id: cid }).lean();
}

async function loadCustomerDetail(options) {
    options = options || {};
    var cid = normalizeIdParam(options.customerId);
    if (!cid || !/^[a-f0-9]{24}$/i.test(cid)) return null;

    var selectedCustomer = await KhachHang.findOne({ _id: cid })
        .populate({ path: 'nguoi_tao_id', select: 'ho_ten email username' })
        .lean();
    if (!selectedCustomer) return null;

    var [customerGroups, metrics] = await Promise.all([
        loadCustomerGroups(),
        loadCustomerFinancialMetrics([selectedCustomer._id])
    ]);
    selectedCustomer.tong_ban = metrics[String(selectedCustomer._id)].tong_ban;
    var groupMap = customerGroups.reduce(function(map, group) {
        map[String(group._id)] = group.ten_nhom || '---';
        return map;
    }, {});
    selectedCustomer.nhom_khach_hang_ten = groupMap[String(selectedCustomer.nhom_khach_hang_id || '')] || '---';
    selectedCustomer.nguoi_tao_ten = getCreatorName(selectedCustomer);

    var filter = normalizeFilterQuery(options.query || {});
    var filterQueryString = buildFilterQueryString(filter);

    return {
        selectedCustomer: selectedCustomer,
        filterQueryString: filterQueryString,
        formatDate: formatDate,
        formatDateOnly: formatDateOnly,
        formatGenderLabel: formatGenderLabel,
        formatCustomerStatusLabel: formatCustomerStatusLabel,
        formatDetailText: formatDetailText,
        formatCreatorName: getCreatorName
    };
}

async function loadCustomerAddressesTab(options) {
    options = options || {};
    var selectedCustomer = await findCustomer(options.customerId);
    if (!selectedCustomer) return null;
    var filter = normalizeFilterQuery(options.query || {});
    var [customerAddresses, addressTypesAll] = await Promise.all([
        DiaChiKhachHang.find({ khach_hang_id: selectedCustomer._id, trang_thai: 'active' }).sort({ created_at: -1 }).lean(),
        loadAddressTypes({ includeInactive: true })
    ]);
    var addressTypes = addressTypesAll.filter(function(type) { return type.trang_thai === 'active'; });

    return Object.assign(makeTabContext({
        selectedCustomer: selectedCustomer,
        customerId: selectedCustomer._id,
        tab: 'addresses'
    }), {
        customerAddresses: customerAddresses,
        addressTypes: addressTypes,
        addressTypesAll: addressTypesAll,
        filterQueryString: buildFilterQueryString(filter)
    });
}

async function loadCustomerOrdersTab(options) {
    options = options || {};
    var selectedCustomer = await findCustomer(options.customerId);
    if (!selectedCustomer) return null;
    var page = parsePage((options.query || {}).page);
    var query = { khach_hang_id: selectedCustomer._id };
    var total = await DonHang.countDocuments(query);
    var pagination = buildPagination(page, total, TAB_PAGE_SIZE);
    var historyOrders = await DonHang.find(query)
        .sort({ ngay_dat: -1, created_at: -1 })
        .skip((pagination.page - 1) * TAB_PAGE_SIZE)
        .limit(TAB_PAGE_SIZE)
        .lean();

    return Object.assign(makeTabContext({
        selectedCustomer: selectedCustomer,
        customerId: selectedCustomer._id,
        tab: 'orders'
    }), {
        historyOrders: historyOrders,
        pagination: pagination
    });
}

async function loadCustomerInvoicesTab(options) {
    options = options || {};
    var selectedCustomer = await findCustomer(options.customerId);
    if (!selectedCustomer) return null;
    var page = parsePage((options.query || {}).page);
    var query = { khach_hang_id: selectedCustomer._id };
    var total = await HoaDonBanHang.countDocuments(query);
    var pagination = buildPagination(page, total, TAB_PAGE_SIZE);
    var historyInvoices = await HoaDonBanHang.find(query)
        .populate('don_hang_id')
        .sort({ ngay_ban: -1, created_at: -1 })
        .skip((pagination.page - 1) * TAB_PAGE_SIZE)
        .limit(TAB_PAGE_SIZE)
        .lean();

    return Object.assign(makeTabContext({
        selectedCustomer: selectedCustomer,
        customerId: selectedCustomer._id,
        tab: 'invoices'
    }), {
        historyInvoices: historyInvoices,
        pagination: pagination
    });
}

async function loadCustomerReturnsTab(options) {
    options = options || {};
    var selectedCustomer = await findCustomer(options.customerId);
    if (!selectedCustomer) return null;
    var page = parsePage((options.query || {}).page);
    var query = { khach_hang_id: selectedCustomer._id };
    var total = await PhieuTraHang.countDocuments(query);
    var pagination = buildPagination(page, total, TAB_PAGE_SIZE);
    var historyReturns = await PhieuTraHang.find(query)
        .populate('hoa_don_id')
        .sort({ ngay_tra: -1, created_at: -1 })
        .skip((pagination.page - 1) * TAB_PAGE_SIZE)
        .limit(TAB_PAGE_SIZE)
        .lean();

    return Object.assign(makeTabContext({
        selectedCustomer: selectedCustomer,
        customerId: selectedCustomer._id,
        tab: 'returns'
    }), {
        historyReturns: historyReturns,
        pagination: pagination
    });
}

async function loadCustomerVatChuaTab({ customerId, req, query = {} }) {
    const cid = normalizeIdParam(customerId);
    if (!cid || !/^[a-f0-9]{24}$/i.test(cid)) return null;
    const storeId = await resolveCurrentStoreId(req);
    const customer = await KhachHang.findOne({
        _id: cid, deleted_at: null,
        $or: [{ cua_hang_id: storeId }, { cua_hang_id: null }]
    }).select('_id trang_thai').lean();
    if (!customer) return null;

    const history = await loadCustomerContainerHistory(storeId, customer._id, query.page);
    return {
        selectedCustomer: customer,
        customerVatChuaHistory: history.lines,
        customerContainerTotals: history.totals,
        customerContainerPagination: history.pagination,
        canReturnContainers: !req.storeHistory && customer.trang_thai === 'active' && history.canReturn,
        canCancelContainerReturn: !req.storeHistory
    };
}

async function loadCustomerDebtsTab(options) {
    options = options || {};
    var selectedCustomer = await findCustomer(options.customerId);
    if (!selectedCustomer) return null;
    var page = parsePage((options.query || {}).page);
    var query = { khach_hang_id: selectedCustomer._id };
    var total = await CongNoKhachHang.countDocuments(query);
    var pagination = buildPagination(page, total, TAB_PAGE_SIZE);
    var historyDebts = await CongNoKhachHang.find(query)
        .populate('hoa_don_id')
        .populate('don_hang_id')
        .populate('phieu_thu_chi_id')
        .sort({ ngay: -1, created_at: -1 })
        .skip((pagination.page - 1) * TAB_PAGE_SIZE)
        .limit(TAB_PAGE_SIZE)
        .lean();

    var debtHelper = require('../helpers/debt.helper');
    var [cashBooks, customerUnpaidInvoices] = await Promise.all([
        debtHelper.loadActiveCashBooks(),
        debtHelper.loadCustomerUnpaidInvoices(selectedCustomer._id)
    ]);
    var currentUserName = '';
    if (options.req && options.req.user) {
        currentUserName = options.req.user.ho_ten || options.req.user.username || options.req.user.email || '';
    }

    return Object.assign(makeTabContext({
        selectedCustomer: selectedCustomer,
        customerId: selectedCustomer._id,
        tab: 'debts'
    }), {
        historyDebts: historyDebts,
        pagination: pagination,
        cashBooks: cashBooks,
        customerUnpaidInvoices: customerUnpaidInvoices,
        currentUserName: currentUserName || '—'
    });
}

module.exports = {
    loadCustomerDetail,
    loadCustomerAddressesTab,
    loadCustomerOrdersTab,
    loadCustomerInvoicesTab,
    loadCustomerReturnsTab,
    loadCustomerVatChuaTab,
    loadCustomerDebtsTab
};
