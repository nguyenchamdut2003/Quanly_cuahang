const mongoose = require('mongoose');
const { NhapVatChua, NhaCungCap } = require('../models/kiot.model');
const { loadNhapVatChuaPaymentTotals, loadNhapVatChuaReturnTotals } = require('./vatChuaPaymentTotals.service');

const PAGE_SIZE = 10;
const SUMMARY_FIELDS = 'ma_nhap_vat_chua created_at doi_tuong_id doi_tuong_ten items tong_so_luong tong_tien trang_thai cua_hang_id';

function normalizeImportFilter(query = {}) {
  const pick = (value, choices, fallback) => choices.includes(value) ? value : fallback;
  const date = value => {
    const raw = String(value || '').trim();
    return /^\d{4}-\d{2}-\d{2}$/.test(raw) && !isNaN(new Date(raw).getTime())
      && new Date(raw).toISOString().slice(0, 10) === raw ? raw : '';
  };
  const supplier = String(query.supplier || '').trim();
  return {
    keyword: String(query.keyword || '').trim(),
    created: pick(query.created, ['all', 'today', '7days', '30days', 'custom'], 'all'),
    createdFrom: date(query.createdFrom),
    createdTo: date(query.createdTo),
    supplier: mongoose.Types.ObjectId.isValid(supplier) ? supplier : '',
    status: pick(query.status, ['all', 'active', 'cancelled'], 'all'),
    payment: pick(query.payment, ['all', 'unpaid', 'partial', 'paid', 'debt'], 'all')
  };
}

function buildImportFilterQueryString(filter) {
  const params = new URLSearchParams();
  for (const key of ['keyword', 'supplier', 'status', 'payment', 'created']) {
    if (filter[key] && filter[key] !== 'all') params.set(key, filter[key]);
  }
  if (filter.created === 'custom') {
    for (const key of ['createdFrom', 'createdTo']) if (filter[key]) params.set(key, filter[key]);
  }
  return params.toString();
}

function buildManualImportQuery(storeId, filter = normalizeImportFilter(), now = new Date()) {
  // Stocktakes also use source_type=manual; only supplier purchases belong here.
  const query = {
    cua_hang_id: storeId,
    source_type: 'manual',
    loai_nhap: 'mua_moi',
    doi_tuong_type: 'nha_cung_cap',
    deleted_at: null,
    trang_thai_du_lieu: { $ne: 'inactive' }
  };
  if (filter.keyword) query.ma_nhap_vat_chua = { $regex: filter.keyword.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), $options: 'i' };
  if (filter.supplier) query.doi_tuong_id = filter.supplier;
  if (filter.status !== 'all') query.trang_thai = filter.status;
  let from = filter.createdFrom, to = filter.createdTo;
  if (['today', '7days', '30days'].includes(filter.created)) {
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Bangkok', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
    const start = new Date(today + 'T00:00:00+07:00');
    const days = filter.created === '7days' ? 7 : filter.created === '30days' ? 30 : 1;
    start.setUTCDate(start.getUTCDate() - days + 1);
    from = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Bangkok', year: 'numeric', month: '2-digit', day: '2-digit' }).format(start);
    to = today;
  }
  if (filter.created !== 'all' && (from || to)) {
    query.created_at = {};
    if (from) query.created_at.$gte = new Date(from + 'T00:00:00+07:00');
    if (to) query.created_at.$lte = new Date(to + 'T23:59:59.999+07:00');
  }
  return query;
}

async function addPaymentSummary(docs, storeId) {
  const [paid, returned] = await Promise.all([
    loadNhapVatChuaPaymentTotals(docs, { storeId }),
    loadNhapVatChuaReturnTotals(docs, { storeId })
  ]);
  return docs.map(doc => {
    const key = String(doc._id);
    const paidAmount = Number(paid.get(key) || 0);
    const returnedAmount = Number(returned.get(key) || 0);
    const remainingAmount = doc.trang_thai === 'cancelled' ? 0 : Math.max(0, Number(doc.tong_tien || 0) - paidAmount - returnedAmount);
    return { ...doc, paid_amount: paidAmount, returned_amount: returnedAmount, remaining_amount: remainingAmount,
      payment_status: doc.trang_thai === 'cancelled' ? 'cancelled' : remainingAmount === 0 ? 'paid' : paidAmount > 0 ? 'partial' : 'unpaid' };
  });
}

async function loadManualImportList(storeId, requestQuery = {}) {
  const filter = normalizeImportFilter(requestQuery);
  let items = [], total = 0;
  let page = Math.max(1, parseInt(requestQuery.page, 10) || 1);
  let suppliers = [];
  if (storeId) {
    const query = buildManualImportQuery(storeId, filter);
    const read = () => NhapVatChua.find(query).setOptions({ strictQuery: false })
      .select(SUMMARY_FIELDS).sort({ created_at: -1, _id: -1 });
    if (filter.payment === 'all') {
      total = await NhapVatChua.countDocuments(query).setOptions({ strictQuery: false });
      page = Math.min(page, Math.max(1, Math.ceil(total / PAGE_SIZE)));
      items = await addPaymentSummary(await read().skip((page - 1) * PAGE_SIZE).limit(PAGE_SIZE).lean(), storeId);
    } else {
      // Apply derived balances before pagination, using the same accounting as edit/pay.
      const candidates = await addPaymentSummary(await read().lean(), storeId);
      const matches = candidates.filter(doc => filter.payment === 'debt' ? doc.remaining_amount > 0 : doc.payment_status === filter.payment);
      total = matches.length;
      page = Math.min(page, Math.max(1, Math.ceil(total / PAGE_SIZE)));
      items = matches.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
    }
    // Include inactive suppliers so historical purchases remain searchable.
    suppliers = await NhaCungCap.find({ deleted_at: null, $or: [
      { cua_hang_id: storeId }, { cua_hang_id: null }, { cua_hang_id: { $exists: false } }
    ] }).setOptions({ strictQuery: false }).select('ten_ncc ma_ncc trang_thai').sort({ ten_ncc: 1, ma_ncc: 1 }).lean();
  } else page = 1;
  return { items, filter, supplierFilterOptions: suppliers, filterQueryString: buildImportFilterQueryString(filter),
    pagination: { page, limit: PAGE_SIZE, total, totalPages: Math.max(1, Math.ceil(total / PAGE_SIZE)),
      from: total ? (page - 1) * PAGE_SIZE + 1 : 0, to: Math.min(page * PAGE_SIZE, total) } };
}

module.exports = { normalizeImportFilter, buildImportFilterQueryString, buildManualImportQuery, loadManualImportList };
