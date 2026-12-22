'use strict';

const { VatChua, PhieuThuChi, PhieuTraHangTongHop } = require('../models/kiot.model');
const { loadBalances, supplierBalances } = require('./vatChuaIndependentReturn.service');
const { loadNhapVatChuaPaymentTotals } = require('./vatChuaPaymentTotals.service');

const ref = value => String(value?._id || value || '');
const key = (movement, container) => ref(movement) + ':' + ref(container);
const codeOf = doc => doc.ma_nhap_vat_chua || doc.ma_xuat_vat_chua || '';
const dateOf = doc => doc.ngay_thuc_hien || doc.created_at;
const pageSize = 20;

function movementHref(doc) {
  const code = encodeURIComponent(codeOf(doc));
  if (doc.ma_xuat_vat_chua) return '/vat-chua/tra-ncc?keyword=' + code;
  if (doc.source_type === 'manual') return '/vat-chua/nhap?nhap_vat_chua=' + encodeURIComponent(ref(doc));
  return '/vat-chua/nhap-tu-ncc?keyword=' + code;
}

function sourceLink(doc, groups) {
  const root = doc.root || {};
  const id = ref(doc.source_id);
  const groupId = ref(doc.phieu_tra_tong_hop_id);
  if (groupId && groups.has(groupId)) {
    const code = groups.get(groupId);
    return { code, href: '/tra-hang-nhap?q=' + encodeURIComponent(code) + '&openReturn=' + groupId };
  }
  if (doc.source_type === 'phieu_nhap') {
    return { code: root.ma_phieu_nhap || doc.source_code, href: id && '/nhap-hang?purchase=' + id };
  }
  if (doc.source_type === 'phieu_tra_hang_nhap') {
    const code = root.ma_phieu_tra_nhap || doc.source_code;
    return { code, href: id && '/tra-hang-nhap?q=' + encodeURIComponent(code || '') + '&openReturn=' + id };
  }
  if (doc.source_type === 'phieu_nhap_tong_hop') {
    return { code: root.ma_phieu_tong_hop || doc.source_code, href: id && '/nhap-hang?group=' + id };
  }
  return null;
}

// Legacy manual transactions recorded their negotiated unit price in gia_von.
// Linked documents can have a zero transaction price and a non-zero stock cost.
function linePrice(doc, item) {
  const amount = doc.source_type === 'manual' ? item.gia_von ?? item.don_gia_giao_dich : item.don_gia_giao_dich;
  if (amount != null && Number.isFinite(Number(amount))) return Number(amount);
  const total = doc.source_type === 'manual' ? item.thanh_tien : item.thanh_tien_giao_dich;
  return total != null && item.so_luong > 0 ? Number(total) / item.so_luong : null;
}

async function pageLookups(docs, storeId) {
  const ids = new Set(), groupIds = new Set();
  for (const doc of docs) {
    if (doc.phieu_tra_tong_hop_id) groupIds.add(ref(doc.phieu_tra_tong_hop_id));
    for (const item of doc.items || []) {
      if (item.vat_chua_id && (!item.ten_vat_chua || !item.ma_vat_chua)) ids.add(ref(item.vat_chua_id));
    }
  }
  const legacy = docs.filter(doc => !doc.che_do_ghi_so && !doc.ghi_nhan_thu_chi && !doc.so_quy_noi_bo_id);
  const outgoing = legacy.filter(doc => doc.ma_xuat_vat_chua);
  const [catalog, groups, paid, receipts] = await Promise.all([
    ids.size ? VatChua.find({ cua_hang_id: storeId, _id: { $in: [...ids] } }).select('ma_vat_chua ten_vat_chua').lean() : [],
    groupIds.size ? PhieuTraHangTongHop.find({ cua_hang_id: storeId, _id: { $in: [...groupIds] } }).select('ma_phieu_tra_tong_hop').lean() : [],
    loadNhapVatChuaPaymentTotals(legacy.filter(doc => doc.ma_nhap_vat_chua), { storeId }),
    outgoing.length ? PhieuThuChi.find({ cua_hang_id: storeId, loai_phieu: 'thu', deleted_at: null,
      trang_thai_du_lieu: { $ne: 'inactive' }, trang_thai: { $nin: ['cancelled', 'inactive'] },
      $or: [{ xuat_vat_chua_id: { $in: outgoing.map(d => d._id) } }, { ma_chung_tu_goc: { $in: outgoing.map(codeOf) } }]
    }).select('xuat_vat_chua_id ma_chung_tu_goc').lean() : []
  ]);
  const cashIds = new Set(receipts.map(r => ref(r.xuat_vat_chua_id)).filter(Boolean));
  const cashCodes = new Set(receipts.filter(r => !r.xuat_vat_chua_id).map(r => r.ma_chung_tu_goc));
  return {
    catalog: new Map(catalog.map(row => [ref(row), row])),
    groups: new Map(groups.map(row => [ref(row), row.ma_phieu_tra_tong_hop])),
    book(doc) {
      if (doc.che_do_ghi_so) return doc.che_do_ghi_so;
      if (doc.so_quy_noi_bo_id) return 'noi_bo';
      const hasPayment = doc.ma_nhap_vat_chua ? paid.get(ref(doc)) > 0 : cashIds.has(ref(doc)) || cashCodes.has(codeOf(doc));
      return doc.ghi_nhan_thu_chi || hasPayment ? 'thuc_te' : 'none';
    }
  };
}

async function loadSupplierContainerHistory(storeId, partyId, requestedPage) {
  // Reconcile before paging. A return on another page still reduces its source.
  const { sources, returns, rows } = await loadBalances({ storeId, partyId, direction: 'supplier', supplierHistory: true });
  const actualReturns = returns.filter(doc => doc.trang_thai_du_lieu !== 'inactive' && !doc.deleted_at);
  const docs = [...sources, ...actualReturns].sort((a, b) =>
    new Date(dateOf(b) || 0) - new Date(dateOf(a) || 0) || ref(b).localeCompare(ref(a)));
  const totalPages = Math.max(1, Math.ceil(docs.length / pageSize));
  const page = Math.min(totalPages, Math.max(1, parseInt(requestedPage, 10) || 1));
  const start = (page - 1) * pageSize;
  const visible = docs.slice(start, start + pageSize);
  const lookups = await pageLookups(visible, storeId);
  const balances = new Map(), applied = new Map();
  const byId = new Map(docs.map(doc => [ref(doc), doc]));
  for (const row of rows) {
    balances.set(key(row.movement_id, row.vat_chua_id), row);
    for (const event of row.history) {
      const k = key(event.id, row.vat_chua_id);
      if (!applied.has(k)) applied.set(k, []);
      applied.get(k).push({ id: row.movement_id, quantity: event.quantity });
    }
  }

  const lines = [];
  for (const doc of visible) {
    const incoming = !!doc.ma_nhap_vat_chua;
    const cancelled = doc.trang_thai === 'cancelled' || doc.root?.trang_thai === 'cancelled'
      || doc.root?.trang_thai_du_lieu === 'inactive' || !!doc.root?.deleted_at;
    const mainSource = sourceLink(doc, lookups.groups);
    const independent = doc.source_type === 'independent_return';
    const book = lookups.book(doc);
    for (const item of doc.items || []) {
      const containerId = ref(item.vat_chua_id);
      const catalog = lookups.catalog.get(containerId);
      const k = key(doc, containerId);
      const balance = balances.get(k);
      const qty = Number(item.so_luong || 0);
      const price = linePrice(doc, item);
      const related = incoming ? balance?.history || [] : applied.get(k) || [];
      const links = mainSource?.code ? [mainSource] : [];
      const matches = [];
      for (const event of related) {
        const other = byId.get(event.id);
        if (!other) continue;
        matches.push({ code: codeOf(other), href: movementHref(other), quantity: event.quantity });
        if (!incoming && !mainSource) {
          const source = sourceLink(other, lookups.groups);
          if (source?.code && !links.some(link => link.href === source.href)) links.push(source);
        }
      }
      const allocated = matches.reduce((sum, event) => sum + event.quantity, 0);
      const explicit = doc.source_type === 'phieu_tra_hang_nhap' && typeof doc.tu_dong_phan_bo === 'boolean';
      lines.push({
        id: ref(doc), code: codeOf(doc), href: movementHref(doc), incoming, cancelled, independent,
        links, date: dateOf(doc), containerId, containerCode: item.ma_vat_chua || catalog?.ma_vat_chua,
        name: item.ten_vat_chua || catalog?.ten_vat_chua, qty, price, book, matches,
        total: price == null ? null : Math.round(price * qty),
        received: incoming ? qty : null,
        remaining: incoming && balance?.reconciled ? balance.remaining : null,
        returned: incoming ? (balance?.reconciled ? balance.returned : null) : qty,
        unallocated: explicit && !cancelled ? Math.max(0, qty - allocated) : null,
        warning: incoming && !balance?.reconciled ? balance?.warning || 'Chưa đối chiếu được phiếu nhập.' : '',
        purchaseId: incoming && doc.source_type === 'phieu_nhap' ? ref(doc.source_id) : '',
        note: doc.ghi_chu || ''
      });
    }
  }
  return { lines, totals: supplierBalances(sources, actualReturns),
    pagination: { page, totalPages, total: docs.length, from: docs.length ? start + 1 : 0, to: start + visible.length },
    canReturn: rows.some(row => row.reconciled && row.remaining > 0) };
}

module.exports = { loadSupplierContainerHistory };
