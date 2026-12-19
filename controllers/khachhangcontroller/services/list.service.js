const permissionCore = require('../../../public/javascripts/permission-core');
var { KhachHang } = require('../../../models/kiot.model');
var {
    normalizeFilterQuery,
    buildCustomerQueryFromFilter,
    applyCreatorFilter,
    makeRangeFilter,
    buildFilterQueryString
} = require('../helpers/filter.helper');
var {
    formatDate,
    formatDateOnly
} = require('../helpers/common.helper');
var {
    formatGenderLabel,
    formatCustomerStatusLabel,
    formatDetailText,
    getCreatorName
} = require('../helpers/customer.helper');
var { loadCustomerFinancialMetrics, aggregateCustomerAdvanceBalances, applyCustomerAdvanceFromMap } = require('./metrics.service');
var { resolveStoreId } = require('../../../utils/storeScope');
var { loadCustomerGroups } = require('./group.service');
var { loadAddressTypes } = require('./addressType.service');

var CUSTOMER_PAGE_SIZE = 10;

var LIST_FIELDS = '_id ma_khach_hang ten_khach_hang sdt';

async function buildListCriteria(query) {
    var filter = normalizeFilterQuery(query || {});
    var customerQuery = buildCustomerQueryFromFilter(filter);
    await applyCreatorFilter(customerQuery, filter.creatorKeyword);
    return {
        filter: filter,
        customerQuery: customerQuery,
        salesRange: makeRangeFilter(filter.totalSalesFrom, filter.totalSalesTo),
        debtRange: makeRangeFilter(filter.currentDebtFrom, filter.currentDebtTo)
    };
}

function matchesRange(value, range) {
    return !range || ((range.$gte === undefined || value >= range.$gte) &&
        (range.$lte === undefined || value <= range.$lte));
}

function emptyTotals() {
    return { totalDebt: 0, totalAdvance: 0, totalFinalDebt: 0, totalSales: 0, totalNetSales: 0 };
}

// Keep the existing financial formulas and store scope. The totals cover ALL
// matching customers, not just the visible page.
async function loadMatchingMetrics(criteria, storeId) {
    var rows = await KhachHang.find(criteria.customerQuery).select('_id').lean();
    var ids = rows.map(function(row) { return row._id; });
    var maps = await Promise.all([
        loadCustomerFinancialMetrics(ids),
        aggregateCustomerAdvanceBalances(ids, storeId)
    ]);
    var metrics = {};
    var matchingIds = [];
    var totals = emptyTotals();
    ids.forEach(function(id) {
        var metric = maps[0][String(id)] || {};
        var row = { _id: id, tong_ban: Number(metric.tong_ban || 0),
            tong_no: Number(metric.tong_no || 0), tong_ban_tru_tra_hang: Number(metric.tong_ban_tru_tra_hang || 0) };
        if (!matchesRange(row.tong_ban, criteria.salesRange) || !matchesRange(row.tong_no, criteria.debtRange)) return;
        applyCustomerAdvanceFromMap(row, maps[1]);
        matchingIds.push(id);
        metrics[String(id)] = row;
        totals.totalDebt += row.tong_no;
        totals.totalAdvance += row.tam_ung;
        totals.totalFinalDebt += row.tong_no_cuoi;
        totals.totalSales += row.tong_ban;
        totals.totalNetSales += row.tong_ban_tru_tra_hang;
    });
    return { metrics: metrics, matchingIds: matchingIds, summaryTotals: totals };
}

async function loadCustomerTableMetrics(options) {
    var criteria = await buildListCriteria(options.query);
    var storeId = options.storeId || (options.req ? await resolveStoreId(options.req) : null);
    var result = await loadMatchingMetrics(criteria, storeId);
    var ids = options.ids || [];
    var rows = ids.map(function(id) { return result.metrics[String(id)]; }).filter(Boolean);
    return { rows: rows, summaryTotals: result.summaryTotals };
}

async function loadCustomerListPage(options) {
    options = options || {};
    var requestQuery = options.query || {};
    var criteria = await buildListCriteria(requestQuery);
    var filter = criteria.filter;
    var needsFinancialFilter = Boolean(criteria.salesRange || criteria.debtRange);
    var baseData = await Promise.all([
        loadCustomerGroups(),
        loadAddressTypes({ includeInactive: true }),
        needsFinancialFilter ? (async function() {
            var storeId = options.storeId || (options.req ? await resolveStoreId(options.req) : null);
            return loadMatchingMetrics(criteria, storeId);
        })() : KhachHang.countDocuments(criteria.customerQuery)
    ]);
    var customerGroups = baseData[0];
    var addressTypeManagement = baseData[1];
    var addressTypes = addressTypeManagement.filter(function(type) { return type.trang_thai === 'active'; });
    var financial = needsFinancialFilter ? baseData[2] : null;
    var totalCustomers = financial ? financial.matchingIds.length : baseData[2];
    var totalPages = Math.max(1, Math.ceil(totalCustomers / CUSTOMER_PAGE_SIZE));
    var page = parseInt(requestQuery.page, 10);
    if (!Number.isFinite(page) || page < 1) page = 1;
    if (page > totalPages) page = totalPages;
    var start = (page - 1) * CUSTOMER_PAGE_SIZE;
    var pageQuery = financial ? { $and: [criteria.customerQuery, { _id: { $in: financial.matchingIds } }] } : criteria.customerQuery;
    var pageCustomers = totalCustomers ? await KhachHang.find(pageQuery)
        .select(LIST_FIELDS)
        .sort({ created_at: -1, ma_khach_hang: 1 })
        .skip(start).limit(CUSTOMER_PAGE_SIZE).lean() : [];
    pageCustomers.forEach(function(customer) {
        if (financial) Object.assign(customer, financial.metrics[String(customer._id)]);
        else customer.metrics_pending = true;
    });
    var summaryTotals = financial ? financial.summaryTotals : emptyTotals();

    return {
        pageTitle: 'Khách hàng',
        activeMenu: 'khach-hang',
        user: options.user,
        flash: requestQuery,
        customers: pageCustomers,
        customerGroups: customerGroups,
        addressTypes: addressTypes,
        addressTypeManagement: addressTypeManagement,
        addressTypesAll: addressTypeManagement,
        canManageAddressTypes: Boolean(options.user && options.user.trang_thai === 'active' && ['create','update','delete'].some(action => permissionCore.can(options.user,'khach_hang.'+action))
            && !(options.req && options.req.storeHistory)),
        summaryTotals: summaryTotals,
        metricsLazyLoad: !needsFinancialFilter && totalCustomers > 0,
        financialFilterActive: needsFinancialFilter,
        formMode: requestQuery.mode === 'create' ? 'create' : '',
        formatDate: formatDate,
        formatDateOnly: formatDateOnly,
        formatGenderLabel: formatGenderLabel,
        formatCustomerStatusLabel: formatCustomerStatusLabel,
        formatDetailText: formatDetailText,
        formatCreatorName: getCreatorName,
        filter: filter,
        filterQueryString: buildFilterQueryString(filter),
        pagination: {
            page: page,
            limit: CUSTOMER_PAGE_SIZE,
            total: totalCustomers,
            totalPages: totalPages,
            from: totalCustomers ? start + 1 : 0,
            to: Math.min(start + CUSTOMER_PAGE_SIZE, totalCustomers)
        }
    };
}

module.exports = {
    loadCustomerListPage,
    loadCustomerTableMetrics
};
