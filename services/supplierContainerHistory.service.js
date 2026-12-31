'use strict';

const { VatChua, PhieuThuChi, PhieuTraHangTongHop } = require('../models/kiot.model');
const { loadBalances, supplierBalances: physicalBalances, containerUnitPrice } = require('./vatChuaIndependentReturn.service');
const { loadNhapVatChuaPaymentTotals } = require('./vatChuaPaymentTotals.service');

const ref = value => String(value?._id || value || '');
const key = (movement, container) => ref(movement) + ':' + ref(container);
const codeOf = doc => doc.ma_nhap_vat_chua || doc.ma_xuat_vat_chua || '';
const dateOf = doc => doc.ngay_thuc_hien || doc.created_at;
const pageSize = 20;

function movementHref(doc, customer) {
  const code = encodeURIComponent(codeOf(doc));
  if (customer) {
    if (doc.ma_nhap_vat_chua) return '/vat-chua/khach-tra?keyword=' + code;
    return (doc.source_type === 'manual' ? '/vat-chua/xuat' : '/vat-chua/xuat-tu-khach-hang') + '?keyword=' + code;
  }
  if (doc.ma_xuat_vat_chua) return '/vat-chua/tra-ncc?keyword=' + code;
  if (doc.source_type === 'manual') return '/vat-chua/nhap?nhap_vat_chua=' + encodeURIComponent(ref(doc));
  return '/vat-chua/nhap-tu-ncc?keyword=' + code;
}

function sourceLink(doc, groups) {
  const root = doc.root || {};
  const id = ref(doc.source_id);
  if (doc.source_type === 'hoa_don_tong_hop') {
    const code = root.ma_phieu_tong_hop || doc.source_code;
    return { code, href: code && '/don-hang/hoa-don?q=' + encodeURIComponent(code) };
  }
  const sales = {
    hoa_don: [root.ma_hoa_don, '/don-hang/hoa-don', 'invoice'],
    don_hang: [root.ma_don_hang, '/don-hang', 'order'],
    tra_hang_ban: [root.ma_phieu_tra, '/don-hang/tra-hang', 'return']
  };
  if (Object.hasOwn(sales, doc.source_type)) {
    const [rootCode, path, param] = sales[doc.source_type];
    const code = rootCode || doc.source_code;
    return { code, href: id && path + '?q=' + encodeURIComponent(code || '') + '&' + param + '=' + encodeURIComponent(id) };
  }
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

async function loadContainerHistory(storeId, partyId, requestedPage, direction) {
  // Reconcile before paging. A return on another page still reduces its source.
  const customer = direction === 'customer';
  const { sources, returns, rows } = await loadBalances({ storeId, partyId, direction,
    supplierHistory: !customer, customerHistory: customer });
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
      applied.get(k).push({ id: row.movement_id, quantity: event.quantity, price: event.price, excess: event.excess });
    }
  }

  const lines = [];
  for (const doc of visible) {
    // A customer receives an issue and returns an intake. Supplier documents run the other way.
    const isSource = customer ? !!doc.ma_xuat_vat_chua : !!doc.ma_nhap_vat_chua;
    const cancelled = doc.trang_thai === 'cancelled' || doc.root?.trang_thai === 'cancelled'
      || doc.root?.trang_thai_du_lieu === 'inactive' || !!doc.root?.deleted_at;
    const mainSource = sourceLink(doc, lookups.groups);
    const independent = doc.source_type === 'independent_return';
    const book = lookups.book(doc);
    // A delivery can contain the same type at several prices. Allocations
    // refer to (movement, type), not to the individual price lines.
    const seenBalances = new Set();
    for (const item of doc.items || []) {
      const containerId = ref(item.vat_chua_id);
      const catalog = lookups.catalog.get(containerId);
      const k = key(doc, containerId);
      const balance = balances.get(k);
      const repeat = customer && isSource && seenBalances.has(k);
      if (customer && isSource) seenBalances.add(k);
      const qty = Number(item.so_luong || 0);
      const price = containerUnitPrice(doc, item);
      const related = isSource ? (repeat ? [] : balance?.history || []) : (applied.get(k) || [])
        .filter(event => event.price == null || event.price === price);
      const links = mainSource?.code ? [mainSource] : [];
      const matches = [];
      for (const event of related) {
        const other = byId.get(event.id);
        if (!other) continue;
        matches.push({ code: codeOf(other), href: movementHref(other, customer), quantity: event.quantity, excess: event.excess || 0 });
        if (!isSource && !mainSource) {
          const source = sourceLink(other, lookups.groups);
          if (source?.code && !links.some(link => link.href === source.href)) links.push(source);
        }
      }
      const allocated = matches.reduce((sum, event) => sum + event.quantity, 0);
      const explicit = doc.source_type === 'phieu_tra_hang_nhap' && typeof doc.tu_dong_phan_bo === 'boolean';
      lines.push({
        id: ref(doc), code: codeOf(doc), href: movementHref(doc, customer), incoming: !!doc.ma_nhap_vat_chua, isSource, cancelled, independent,
        links, date: dateOf(doc), containerId, containerCode: item.ma_vat_chua || catalog?.ma_vat_chua,
        name: item.ten_vat_chua || catalog?.ten_vat_chua, qty, price, book, matches,
        total: price == null ? null : Math.round(price * qty),
        received: isSource ? qty : null,
        remaining: isSource && !repeat && balance?.reconciled ? balance.remaining : null,
        returned: isSource ? (!repeat && balance?.reconciled ? balance.returned : null) : qty,
        excess: !isSource && independent && !cancelled
          ? related.reduce((sum, event) => sum + (event.excess || 0), 0) : 0,
        unallocated: explicit && !cancelled ? Math.max(0, qty - allocated) : null,
        warning: isSource && !repeat && !balance?.reconciled && !doc.historyOnly
          ? balance?.warning || (customer ? 'Chưa đối chiếu được phiếu giao.' : 'Chưa đối chiếu được phiếu nhập.') : '',
        typeQuantity: customer && isSource && !repeat && balance && balance.original !== qty ? balance.original : null,
        warehouseId: customer && isSource ? ref(doc.kho_id || doc.root?.kho_id) : '',
        purchaseId: isSource && doc.source_type === 'phieu_nhap' ? ref(doc.source_id) : '',
        note: doc.ghi_chu || ''
      });
    }
  }
  return { lines, totals: physicalBalances(sources, actualReturns),
    pagination: { page, totalPages, total: docs.length, from: docs.length ? start + 1 : 0, to: start + visible.length },
    canReturn: rows.some(row => row.reconciled && (!customer || row.remaining > 0)) };
}

function loadSupplierContainerHistory(storeId, partyId, page) {
  return loadContainerHistory(storeId, partyId, page, 'supplier');
}

function loadCustomerContainerHistory(storeId, partyId, page) {
  return loadContainerHistory(storeId, partyId, page, 'customer');
}

module.exports = { loadSupplierContainerHistory, loadCustomerContainerHistory };
