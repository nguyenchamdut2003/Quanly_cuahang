const mongoose = require('mongoose');
const crypto = require('node:crypto');
const internal = require('./giaoDichSoQuyNoiBo.service');
const models = require('../models/kiot.model');
const { inTransaction, money } = require('./vatChuaLinkedMoney.service');
const ref = value => String(value && value._id || value || '');
const active = row => row && row.trang_thai !== 'cancelled' && row.trang_thai !== 'draft'
  && row.trang_thai_du_lieu !== 'inactive' && !row.deleted_at;
const SOURCE_MODELS = { phieu_nhap: 'PhieuNhap', hoa_don: 'HoaDonBanHang', don_hang: 'DonHang',
  tra_hang_ban: 'PhieuTraHang', phieu_tra_hang_nhap: 'PhieuTraHangNhap', phieu_nhap_tong_hop: 'PhieuNhapTongHop' };
function fail(message, statusCode = 400) { return Object.assign(new Error(message), { statusCode }); }
function id(value, label) {
  if (!mongoose.isObjectIdOrHexString(ref(value))) throw fail(label + ' không hợp lệ.');
  return ref(value);
}
function config(direction) {
  if (direction === 'supplier') return { Source: models.NhapVatChua, Return: models.XuatVatChua, kind: 'xuat', party: 'nha_cung_cap' };
  if (direction === 'customer') return { Source: models.XuatVatChua, Return: models.NhapVatChua, kind: 'nhap', party: 'khach_hang' };
  throw fail('Chiều trả vật chứa không hợp lệ.');
}
function scope(options) {
  const cfg = config(options.direction);
  return { ...cfg, store: id(options.storeId, 'Cửa hàng'), partyId: id(options.partyId, 'Đối tượng') };
}
function sourceHref(type, sourceId) {
  if (type === 'don_hang') return '/don-hang/' + encodeURIComponent(ref(sourceId));
  if (type === 'hoa_don') return '/don-hang/hoa-don/' + encodeURIComponent(ref(sourceId));
  return ({ phieu_nhap: '/nhap-hang?purchase=', tra_hang_ban: '/don-hang/tra-hang?return=',
    phieu_tra_hang_nhap: '/tra-hang-nhap?openReturn=' }[type] || '') + encodeURIComponent(ref(sourceId));
}

// Legacy manual transactions recorded their negotiated unit price in gia_von.
// Linked documents can have a zero transaction price and a non-zero stock cost.
function containerUnitPrice(doc, item) {
  const amount = doc.source_type === 'manual' ? item.gia_von ?? item.don_gia_giao_dich : item.don_gia_giao_dich;
  if (amount != null && Number.isFinite(Number(amount))) return Number(amount);
  const total = doc.source_type === 'manual' ? item.thanh_tien : item.thanh_tien_giao_dich;
  return total != null && item.so_luong > 0 ? Number(total) / item.so_luong : null;
}

// Pure reconciliation: uncertain historical returns block their candidate sources.
// No FIFO or fabricated allocation is used for historical documents with multiple deliveries.
function reconcile(sources, returns) {
  const flat = sources.flatMap(doc => (doc.items || []).map(line => ({
    movement_id: ref(doc._id), vat_chua_id: ref(line.vat_chua_id),
    ...(doc.doi_tuong_type === 'nha_cung_cap' ? {
      don_gia: containerUnitPrice(doc, line),
      che_do_ghi_so: doc.che_do_ghi_so || (doc.so_quy_noi_bo_id ? 'noi_bo' : doc.ghi_nhan_thu_chi ? 'thuc_te' : 'none'),
      so_quy_noi_bo_id: ref(doc.so_quy_noi_bo_id)
    } : {}),
    ten_vat_chua: line.ten_vat_chua || line.ma_vat_chua || '',
    movement_code: doc.ma_nhap_vat_chua || doc.ma_xuat_vat_chua,
    source_type: doc.source_type, source_id: ref(doc.source_id), source_code: doc.source_code || '',
    source_href: doc.source_type === 'manual' ? '' : sourceHref(doc.source_type, doc.source_id),
    kho_id: ref(doc.kho_id || doc.root && doc.root.kho_id),
    original: Number(line.so_luong || 0), returned: 0, remaining: 0,
    reconciled: !doc.unresolved, warning: doc.unresolved || '', history: [],
    don_hang_id: ref(doc.don_hang_id || doc.root && doc.root.don_hang_id),
    hoa_don_id: ref(doc.hoa_don_id || (doc.source_type === 'hoa_don' && doc.source_id))
  })));
  const grouped = new Map();
  for (const row of flat) {
    const key = row.movement_id + ':' + row.vat_chua_id;
    if (grouped.has(key)) grouped.get(key).original += row.original;
    else grouped.set(key, row);
  }
  const rows = [...grouped.values()];
  for (const doc of returns.filter(active)) {
    // New independent returns may have several price lines for the same type.
    // Their allocation list already identifies each source once.
    if (doc.source_type === 'independent_return' && doc.return_allocations?.length) {
      for (const a of doc.return_allocations) {
        const row = grouped.get(ref(a.movement_id) + ':' + ref(a.vat_chua_id));
        if (row) record(row, doc, Number(a.so_luong), a.don_gia_giao_dich, a.so_luong_tra_du);
      }
      continue;
    }
    for (const line of doc.items || []) {
      const vc = ref(line.vat_chua_id);
      if (doc.source_type === 'phieu_nhap_tong_hop') {
        const ids = new Set((doc.root?.phieu_nguon_ids || []).map(ref));
        for (const row of rows) if (row.vat_chua_id === vc && (!doc.root || ids.has(row.source_id))) {
          row.reconciled = false; row.warning = 'Đã có lượt trả trực tiếp theo phiếu tổng hợp; đối chiếu tại GPN, không tự phân bổ về PN.';
        }
        continue;
      }
      // Explicit THN decisions never fall back to linking the full physical
      // quantity via phieu_nhap_id, even if this particular item has no match.
      const explicitReturn = doc.source_type === 'phieu_tra_hang_nhap' && typeof doc.tu_dong_phan_bo === 'boolean';
      if (explicitReturn && doc.root && !active(doc.root)) continue;
      const allocations = (doc.return_allocations || []).filter(a => ref(a.vat_chua_id) === vc);
      let matches;
      if (explicitReturn || allocations.length) {
        for (const a of allocations) {
          const row = grouped.get(ref(a.movement_id) + ':' + vc);
          if (row) record(row, doc, Number(a.so_luong));
        }
        continue;
      }
      if (doc.source_type === 'manual' && doc.source_id) matches = rows.filter(r => r.movement_id === ref(doc.source_id) && r.vat_chua_id === vc);
      else {
        const root = doc.root || {};
        const pn = ref(root.phieu_nhap_id), invoice = ref(root.hoa_don_id), order = ref(root.don_hang_id);
        matches = rows.filter(r => r.vat_chua_id === vc && (pn && r.source_type === 'phieu_nhap' && r.source_id === pn
          || invoice && r.hoa_don_id === invoice || !invoice && order && (r.don_hang_id === order || r.source_type === 'don_hang' && r.source_id === order)));
        // A THN may intentionally return stock not present in its PN. Never
        // assign that quantity to unrelated purchase sources.
        if (!matches.length && doc.source_type === 'phieu_tra_hang_nhap' && doc.root && !doc.unresolved) continue;
        if (!matches.length) {
          matches = rows.filter(r => r.vat_chua_id === vc);
          doc.unresolved = 'Không xác định được chứng từ nguồn của lần trả cũ.';
        }
      }
      if (matches.length === 1 && !doc.unresolved) record(matches[0], doc, Number(line.so_luong));
      else for (const row of matches) {
        row.reconciled = false;
        row.warning = 'Chưa đối chiếu được lần trả ' + (doc.ma_nhap_vat_chua || doc.ma_xuat_vat_chua || '') + '; cần xác định đúng nguồn.';
      }
    }
  }
  for (const row of rows) {
    row.remaining = Math.max(0, row.original - row.returned);
    if (row.returned > row.original) { row.reconciled = false; row.warning = 'Lịch sử trả vượt số lượng nguồn; cần đối chiếu.'; }
  }
  return rows;
}
// Supplier balances use physical movements once, regardless of PN allocations.
function supplierBalances(sources, returns) {
  const totals = new Map();
  function add(docs, field) {
    for (const doc of docs) {
      if (!active(doc) || (doc.root && !active(doc.root))) continue;
      for (const item of doc.items || []) {
        const key = ref(item.vat_chua_id);
        if (!key) continue;
        const row = totals.get(key) || { vat_chua_id: key, ten_vat_chua: item.ten_vat_chua || item.ma_vat_chua || key,
          received: 0, returned: 0 };
        row[field] += Number(item.so_luong || 0);
        totals.set(key, row);
      }
    }
  }
  add(sources, 'received');
  add(returns, 'returned');
  return [...totals.values()].map(row => ({ ...row, balance: row.received - row.returned }));
}
// Older returns contain only the applied quantity.
const physicalQty = a => a.so_luong + (a.so_luong_tra_du ?? 0);

function record(row, doc, qty, price, excess = 0) {
  row.returned += qty;
  row.history.push({ id: ref(doc._id), price, ...(excess > 0 ? { excess } : {}), code: doc.ma_nhap_vat_chua || doc.ma_xuat_vat_chua,
    kind: doc.ma_nhap_vat_chua ? 'nhap' : 'xuat', quantity: qty, date: doc.ngay_thuc_hien || doc.created_at,
    independent: doc.source_type === 'independent_return' });
}
async function attachRoots(docs, store, session, history = false) {
  for (const [type, name] of Object.entries(SOURCE_MODELS)) {
    const subset = docs.filter(d => d.source_type === type);
    if (!subset.length) continue;
    const ids = [...new Set(subset.map(d => ref(d.source_id)).filter(Boolean))];
    const query = models[name].find({ _id: { $in: ids }, cua_hang_id: store });
    if (history) query.select('trang_thai trang_thai_du_lieu deleted_at kho_id ma_phieu_nhap ma_phieu_tra_nhap '
      + 'ma_phieu_tong_hop phieu_nhap_id phieu_nguon_ids don_hang_id hoa_don_id ma_don_hang ma_hoa_don ma_phieu_tra');
    const roots = await query.session(session || null).lean();
    const byId = new Map(roots.map(r => [ref(r._id), r]));
    for (const doc of subset) {
      doc.root = byId.get(ref(doc.source_id));
      if (!active(doc.root)) doc.unresolved = 'Chưa đối chiếu được chứng từ nguồn hoặc nguồn không còn hiệu lực.';
    }
  }
}
function sourceCriteria(direction, customerHistory) {
  if (direction === 'supplier') return {
    source_type: { $in: ['phieu_nhap', 'manual'] },
    loai_nhap: { $in: ['mua_moi', 'kem_phieu_nhap_hang', 'khac'] }
  };
  const deliveries = {
    source_type: { $in: ['hoa_don', 'don_hang', 'manual', 'tra_hang_ban'] },
    loai_xuat: { $in: ['hoa_don', 'ban_hang', 'doi_tra_hang'] }
  };
  // Also list physical issues that the independent return API does not allocate against.
  return customerHistory ? { $or: [deliveries, { source_type: 'hoa_don_tong_hop' },
    { source_type: 'manual', loai_xuat: 'khac' }] } : deliveries;
}

async function loadBalances(options, session) {
  const { Source, Return, store, party, partyId } = scope(options);
  const filter = { cua_hang_id: store, doi_tuong_type: party, doi_tuong_id: partyId, trang_thai: 'active', deleted_at: null };
  // Both history tabs need all quantities, but only a few header fields.
  const customerHistory = options.direction === 'customer' && options.customerHistory === true;
  const history = customerHistory || (options.direction === 'supplier' && options.supplierHistory === true);
  const read = query => {
    if (history) query.select('cua_hang_id doi_tuong_type kho_id loai_xuat don_hang_id hoa_don_id ma_nhap_vat_chua ma_xuat_vat_chua source_type source_id source_code '
      + 'trang_thai trang_thai_du_lieu deleted_at created_at ngay_thuc_hien phieu_tra_tong_hop_id ghi_chu '
      + 'che_do_ghi_so so_quy_noi_bo_id ghi_nhan_thu_chi tu_dong_phan_bo return_allocations items');
    return query.session(session || null).lean();
  };
  const sources = await read(Source.find({ ...filter, trang_thai_du_lieu: { $ne: 'inactive' },
    ...(options.direction === 'supplier' && options.purchaseId ? { source_id: options.purchaseId } : {}),
    ...sourceCriteria(options.direction, customerHistory) }));
  const returns = await read(Return.find({ ...filter, trang_thai: { $in: ['active', 'cancelled'] }, $or: [{ source_type: 'independent_return' },
    { source_type: { $in: options.direction === 'supplier' ? ['phieu_tra_hang_nhap', 'phieu_nhap_tong_hop'] : ['tra_hang_ban'] } },
    { source_type: 'manual', ...(options.direction === 'supplier' ? { loai_xuat: 'tra_hang_nhap' } : { loai_nhap: { $in: ['khach_tra_lai', 'doi_tra_hang'] } }) }]
  }));
  await attachRoots(sources.concat(returns), store, session, history);
  if (customerHistory) {
    for (const doc of sources) {
      if (doc.source_type === 'hoa_don_tong_hop' || doc.loai_xuat === 'khac') doc.historyOnly = true;
    }
  }
  for (const source of sources.filter(s => s.source_type === 'don_hang')) {
    const possibleDuplicate = sources.some(other => other.source_type === 'hoa_don'
      && ref(other.root && other.root.don_hang_id) === ref(source.source_id)
      && (!source.hoa_don_id || ref(source.hoa_don_id) === ref(other.source_id))
      && (source.items || []).some(a => (other.items || []).some(b => ref(a.vat_chua_id) === ref(b.vat_chua_id))));
    if (possibleDuplicate) {
      const warning = 'Chưa đối chiếu được liên kết giữa lần giao đơn hàng và hóa đơn; cần kiểm tra trùng nguồn.';
      source.unresolved = warning;
      for (const other of sources.filter(s => s.source_type === 'hoa_don' && ref(s.root && s.root.don_hang_id) === ref(source.source_id))) other.unresolved = warning;
    }
  }
  const rows = reconcile(customerHistory ? sources.filter(doc => !doc.historyOnly) : sources, returns);
  return { rows, sources, returns };
}
function returnPrice(value) {
  if (typeof value !== 'number' && !(typeof value === 'string' && /^(?:\d+|\d{1,3}(?:\.\d{3})+)$/.test(value.trim()))) {
    throw fail('Đơn giá vật chứa không hợp lệ.');
  }
  return money(value);
}

function normalizeInput(data) {
  const { direction, partyId, storeId, kho_id } = data;
  const parsed = scope({ direction, partyId, storeId });
  const warehouseId = id(kho_id, 'Kho');
  if (!Array.isArray(data.allocations) || !data.allocations.length || data.allocations.length > 200) throw fail('Vui lòng phân bổ số lượng vào chứng từ nguồn.');
  const seen = new Set();
  const allocations = data.allocations.map(a => {
    const movement_id = id(a.movement_id, 'Nguồn vật chứa'), vat_chua_id = id(a.vat_chua_id, 'Vật chứa');
    const so_luong = typeof a.so_luong === 'number' || (typeof a.so_luong === 'string' && /^\d+$/.test(a.so_luong))
      ? Number(a.so_luong) : NaN;
    if (!Number.isSafeInteger(so_luong) || so_luong <= 0) throw fail('Số lượng trả phải là số nguyên dương.');
    const key = movement_id + ':' + vat_chua_id;
    if (seen.has(key)) throw fail('Một nguồn vật chứa chỉ được phân bổ một lần.');
    seen.add(key);
    const edited = direction === 'supplier' && a.don_gia != null;
    return { movement_id, vat_chua_id, so_luong, ...(edited ? { don_gia_giao_dich: returnPrice(a.don_gia) } : {}) };
  }).sort((a, b) => (a.movement_id + a.vat_chua_id).localeCompare(b.movement_id + b.vat_chua_id));
  const mode = data.che_do_ghi_so ?? (data.ghi_nhan_thu_chi === true ? 'thuc_te' : 'none');
  const recognizeCash = mode === 'thuc_te';
  if (!['none', 'thuc_te', 'noi_bo'].includes(mode) || (mode === 'noi_bo' && direction !== 'supplier')) {
    throw fail('Chế độ ghi sổ vật chứa không hợp lệ.');
  }
  if (data.ghi_nhan_thu_chi != null && data.ghi_nhan_thu_chi !== recognizeCash) {
    throw fail('Chế độ ghi sổ không khớp với lựa chọn thu chi thực tế.');
  }
  const bookId = ref(data.so_quy_noi_bo_id);
  if (mode === 'noi_bo') id(bookId, 'Sổ quỹ nội bộ');
  else if (bookId) throw fail('Chỉ chọn sổ nội bộ khi ghi sổ nội bộ.');
  if (!recognizeCash && data.che_do_ghi_so != null && (money(data.payment?.tien_mat) || money(data.payment?.chuyen_khoan)
    || data.payment?.so_quy_tien_mat_id || data.payment?.so_quy_chuyen_khoan_id)) {
    throw fail('Không gửi thanh toán thực tế khi chọn chế độ ghi sổ này.');
  }
  const payment = recognizeCash ? {
    tien_mat: money(data.payment && data.payment.tien_mat), chuyen_khoan: money(data.payment && data.payment.chuyen_khoan),
    so_quy_tien_mat_id: ref(data.payment && data.payment.so_quy_tien_mat_id), so_quy_chuyen_khoan_id: ref(data.payment && data.payment.so_quy_chuyen_khoan_id), tien_tra_khach: 0
  } : { tien_mat: 0, chuyen_khoan: 0 };
  if (recognizeCash && payment.tien_mat + payment.chuyen_khoan <= 0) throw fail('Vui lòng nhập số tiền thực hoàn.');
  if (recognizeCash && data.xac_nhan_doi_chieu !== true) throw fail('Cần xác nhận đã đối chiếu số tiền thực hoàn và các khoản đã hoàn trước đó.');
  const price = direction === 'supplier'
    ? (data.don_gia == null ? null : returnPrice(data.don_gia))
    : money(data.don_gia);
  const requestKey = String(data.request_key || '');
  if (!/^[a-zA-Z0-9:_-]{16,120}$/.test(requestKey)) throw fail('Thiếu mã chống gửi trùng. Vui lòng mở lại form.');
  return { ...parsed, direction, warehouseId, allocations, mode, bookId, recognizeCash, payment, price, requestKey,
    note: String(data.ghi_chu || '').trim(), date: data.ngay_thuc_hien ? new Date(data.ngay_thuc_hien) : null };
}
// Supplier returns have their own sequence per store. Keep legacy codes intact.
// The counter is allocated in the same transaction as the movement and cash records.
async function nextSupplierReturnCode(storeId, session) {
  if (!session) throw fail('Cần transaction để cấp mã phiếu trả vật chứa.');
  const key = 'vat-chua-return-supplier:' + ref(storeId);
  const filter = { _id: key };
  const existing = await models.Counter.findOne(filter).session(session).lean();
  if (!existing) {
    // Seed once, including cancelled documents, if this prefix is already in use.
    const docs = await models.XuatVatChua.find({ cua_hang_id: storeId, ma_xuat_vat_chua: /^TVC_NCC[0-9]+$/ })
      .select('ma_xuat_vat_chua').session(session).lean();
    let maximum = 0;
    for (const doc of docs) {
      const match = /^TVC_NCC([0-9]+)$/.exec(doc.ma_xuat_vat_chua);
      if (!match) continue;
      const number = Number(match[1]);
      if (!Number.isSafeInteger(number)) throw fail('Mã phiếu trả vật chứa vượt giới hạn.');
      maximum = Math.max(maximum, number);
    }
    await models.Counter.updateOne(filter, { $max: { seq: maximum } }, { upsert: true, session });
  }
  // The counter serializes concurrent writers. Also skip an occupied code if
  // a legacy/imported document was added after the counter was initialized.
  for (;;) {
    const counter = await models.Counter.findOneAndUpdate(filter, { $inc: { seq: 1 } }, { returnDocument: 'after', session }).lean();
    if (!counter || !Number.isSafeInteger(counter.seq) || counter.seq < 1) throw fail('Không thể cấp mã phiếu trả vật chứa.');
    const code = 'TVC_NCC' + String(counter.seq).padStart(4, '0');
    const occupied = await models.XuatVatChua.findOne({ cua_hang_id: storeId, ma_xuat_vat_chua: code })
      .select('_id').session(session).lean();
    if (!occupied) return code;
  }
}
async function createReturn(data, userId) {
  const input = normalizeInput(data);
  if (input.date && Number.isNaN(input.date.getTime())) throw fail('Ngày thực hiện không hợp lệ.');
  if (input.mode === 'noi_bo') await internal.ensureReady();
  const hash = crypto.createHash('sha256').update(JSON.stringify({ direction: input.direction, party: input.partyId, warehouse: input.warehouseId,
    allocations: input.allocations, ...(input.bookId ? { internalBook: input.bookId } : {}), cash: input.recognizeCash, payment: input.payment, price: input.price, note: input.note, date: input.date })).digest('hex');
  return inTransaction(null, async session => {
    const existing = await input.Return.findOne({ cua_hang_id: input.store, return_request_key: input.requestKey }).session(session);
    if (existing) {
      if (existing.return_payload_hash !== hash) throw fail('Mã yêu cầu đã dùng cho nội dung khác.', 409);
      return existing;
    }
    const warehouse = await models.Kho.findOne({ _id: input.warehouseId, cua_hang_id: input.store, trang_thai: 'active', deleted_at: null }).session(session).lean();
    if (!warehouse) throw fail('Kho không thuộc cửa hàng hoặc đã ngừng hoạt động.');
    const Partner = input.party === 'khach_hang' ? models.KhachHang : models.NhaCungCap;
    const partner = await Partner.findOne({ _id: input.partyId, trang_thai: 'active', deleted_at: null,
      $or: [{ cua_hang_id: input.store }, { cua_hang_id: null }] }).session(session).lean();
    if (!partner) throw fail('Đối tượng không thuộc cửa hàng hoặc đã ngừng hoạt động.');
    // Lock actual sources before reading balances. Concurrent transactions retry and recheck.
    for (const movementId of [...new Set(input.allocations.map(a => a.movement_id))].sort()) {
      const locked = await input.Source.updateOne({ _id: movementId, cua_hang_id: input.store, doi_tuong_type: input.party,
        doi_tuong_id: input.partyId, trang_thai: 'active', deleted_at: null }, { $inc: { return_revision: 1 } }, { session });
      if (!locked.matchedCount) throw fail('Nguồn vật chứa sai đối tượng, cửa hàng hoặc không còn hiệu lực.');
    }
    const balances = await loadBalances({ direction: input.direction, storeId: input.store, partyId: input.partyId }, session);
    const allocations = input.allocations.map(a => {
      const row = balances.rows.find(r => r.movement_id === a.movement_id && r.vat_chua_id === a.vat_chua_id);
      if (!row || !row.reconciled) throw fail(row && row.warning || 'Nguồn vật chứa chưa đối chiếu được.');
      if (row.kho_id && row.kho_id !== input.warehouseId) throw fail('Kho trả/nhận phải khớp kho của nguồn vật chứa.');
      if (input.direction !== 'supplier' && a.so_luong > row.remaining) throw fail('Số lượng trả vượt số còn lại của ' + row.source_code + ' (' + row.remaining + ').', 409);
      const price = a.don_gia_giao_dich ?? input.price ?? row.don_gia ?? 0;
      if (!Number.isSafeInteger(price) || price < 0) throw fail('Vui lòng nhập đơn giá trả hợp lệ.');
      // Split against the locked source. Never transfer the excess to another PN.
      const applied = Math.min(a.so_luong, row.remaining);
      const excess = a.so_luong - applied;
      return { ...a, so_luong: applied, ...(excess > 0 ? { so_luong_tra_du: excess } : {}),
        ...(input.direction === 'supplier' ? { don_gia_giao_dich: price } : {}),
        source_type: row.source_type, source_id: row.source_id || undefined,
        source_code: row.source_code || row.movement_code, kho_id: row.kho_id || input.warehouseId };
    });
    const totals = new Map();
    for (const a of allocations) totals.set(a.vat_chua_id, (totals.get(a.vat_chua_id) || 0) + physicalQty(a));
    const qty = [...totals.values()].reduce((sum, n) => sum + n, 0);
    const total = allocations.reduce((sum, a) => sum + physicalQty(a) * (a.don_gia_giao_dich ?? input.price), 0);
    if (input.mode === 'noi_bo' && total <= 0) throw fail('Giá trị ghi giảm nội bộ phải lớn hơn 0.');
    if (!Number.isSafeInteger(total) || !Number.isSafeInteger(qty)) throw fail('Giá trị phiếu vượt giới hạn.');
    const paid = input.payment.tien_mat + input.payment.chuyen_khoan;
    if (paid > total) throw fail('Tiền thực hoàn không được vượt giá trị vật chứa đã đối chiếu.');
    if (paid > 0) await assertRefundBudget(input, balances, allocations, paid, total, session);
    const items = [];
    for (const [vc, quantity] of [...totals].sort()) {
      const item = await models.VatChua.findOneAndUpdate({ _id: vc, cua_hang_id: input.store, trang_thai: 'active',
        ...(input.direction === 'supplier' ? { so_luong_ton: { $gte: quantity } } : {}) },
      { $inc: { so_luong_ton: input.direction === 'supplier' ? -quantity : quantity, return_revision: 1 } }, { session });
      if (!item) throw fail('Vật chứa không hợp lệ hoặc tồn không đủ để trả.');
      // Decrease stock once per type, keeping separate value lines for distinct
      // transaction prices. The stock valuation stays tied to each source.
      const byPrice = new Map();
      for (const a of allocations.filter(a => a.vat_chua_id === vc)) {
        const source = balances.sources.find(s => ref(s._id) === a.movement_id);
        const price = a.don_gia_giao_dich ?? input.price;
        const bucket = byPrice.get(price) || { count: 0, cost: 0 };
        bucket.count += physicalQty(a);
        bucket.cost += sourceCost(source, vc) * physicalQty(a);
        byPrice.set(price, bucket);
      }
      for (const [price, { count, cost }] of byPrice) {
        items.push({ vat_chua_id: vc, ma_vat_chua: item.ma_vat_chua, ten_vat_chua: item.ten_vat_chua,
          so_luong: count, gia_von: cost / count, thanh_tien: cost, don_gia_giao_dich: price, thanh_tien_giao_dich: price * count });
      }
    }
    const kind = input.kind, codeField = kind === 'nhap' ? 'ma_nhap_vat_chua' : 'ma_xuat_vat_chua';
    const code = input.direction === 'supplier'
      ? await nextSupplierReturnCode(input.store, session)
      : 'NVC-TRA-' + new mongoose.Types.ObjectId().toHexString().toUpperCase();
    const [doc] = await input.Return.create([{ [codeField]: code,
      ...(kind === 'nhap' ? { loai_nhap: 'khach_tra_lai' } : { loai_xuat: 'tra_hang_nhap' }),
      source_type: 'independent_return', source_code: [...new Set(allocations.map(a => a.source_code))].join(', '),
      doi_tuong_type: input.party, doi_tuong_id: input.partyId, doi_tuong_ten: partner.ten_ncc || partner.ten_khach_hang,
      cua_hang_id: input.store, kho_id: input.warehouseId, nguoi_tao_id: userId, ngay_thuc_hien: input.date || new Date(),
      ...(input.direction === 'supplier' ? { che_do_ghi_so: input.mode, so_quy_noi_bo_id: input.bookId || undefined } : {}),
      return_allocations: allocations, return_request_key: input.requestKey, return_payload_hash: hash,
      items, tong_so_luong: qty, tong_tien: items.reduce((n, l) => n + l.thanh_tien, 0), ghi_nhan_thu_chi: input.recognizeCash, ghi_chu: input.note }], { session });
    if (input.direction === 'supplier') {
      // Preserve the existing payable for containers purchased manually. Linked PN
      // containers never change the merchandise payable or supplier purchase total.
      let debtReduction = 0;
      for (const sourceId of new Set(allocations.map(a => a.movement_id))) {
        const source = balances.sources.find(s => ref(s._id) === sourceId);
        if (source.source_type !== 'manual') continue;
        const debt = await models.CongNoNhaCungCap.findOne({ cua_hang_id: input.store, nhap_vat_chua_id: sourceId, loai: 'tang_no' }).session(session).lean();
        if (!debt) continue;
        const returnedCost = allocations.filter(a => a.movement_id === sourceId).reduce((n, a) => n + a.so_luong * sourceCost(source, a.vat_chua_id), 0);
        if (returnedCost <= 0) continue;
        await models.CongNoNhaCungCap.create([{ cua_hang_id: input.store, nha_cung_cap_id: input.partyId,
          nhap_vat_chua_id: sourceId, xuat_vat_chua_id: doc._id, loai: 'giam_no', so_tien: returnedCost,
          ghi_chu: 'Giảm nợ vật chứa mua thủ công theo ' + code, ngay: new Date() }], { session });
        debtReduction += returnedCost;
      }
      if (debtReduction) await models.NhaCungCap.updateOne({ _id: input.partyId }, { $inc: { tong_no: -debtReduction } }, { session });
    }
    if (input.mode === 'noi_bo') {
      const roots = new Set(allocations.map(a => a.source_type === 'phieu_nhap' ? ref(a.source_id) : ''));
      const purchaseId = roots.size === 1 ? [...roots][0] || undefined : undefined;
      await internal.recordPurchaseReturn(doc, input.bookId, userId, purchaseId, session);
    } else if (input.recognizeCash) {
      const direction = kind === 'nhap' ? 'chi' : 'thu';
      const payload = { loai_phieu: direction, loai_thu_chi: direction === 'chi' ? 'Hoàn tiền vật chứa khách trả' : 'NCC hoàn tiền vật chứa',
        gia_tri: paid, ...(input.direction === 'supplier' ? { ngay_lap: doc.ngay_thuc_hien } : {}), cua_hang_id: input.store, nguoi_tao_id: userId, document_type: kind + '_vat_chua', [kind + '_vat_chua_id']: doc._id,
        ma_chung_tu_goc: code, nhom_doi_tuong: input.party, [input.party + '_id']: input.partyId, doi_tuong: doc.doi_tuong_ten,
        payment_v2: true, chi_tiet_thanh_toan: input.payment, hach_toan: false, ghi_chu: 'Đã đối chiếu hoàn tiền theo ' + code };
      // Reuse existing cash book validation and accounting; do not mutate merchandise debt.
      payload._paymentInfo = await require('./vatChuaLinkedMoney.service').validateLinkedPayment(input.payment, input.store, direction, total, session);
      const receipt = await require('./soQuy.service').taoPhieuThuChi(payload, { session });
      doc.phieu_thu_chi_id = receipt._id;
      await doc.save({ session });
    }
    return doc;
  });
}
function sourceCost(source, vc) {
  const lines = (source.items || []).filter(l => ref(l.vat_chua_id) === vc);
  const qty = lines.reduce((n, l) => n + Number(l.so_luong || 0), 0);
  return qty ? lines.reduce((n, l) => n + Number(l.gia_von || 0) * Number(l.so_luong || 0), 0) / qty : 0;
}
async function assertRefundBudget(input, balances, allocations, amount, total, session) {
  const originalKind = input.direction === 'supplier' ? 'nhap' : 'xuat';
  const originalField = originalKind + '_vat_chua_id', returnField = input.kind + '_vat_chua_id';
  const receipts = await models.PhieuThuChi.find({ cua_hang_id: input.store, deleted_at: null,
    trang_thai: { $nin: ['cancelled', 'inactive', 'draft'] }, trang_thai_du_lieu: { $ne: 'inactive' },
    $or: [{ [originalField]: { $in: balances.sources.map(s => s._id) } },
      { [returnField]: { $in: balances.returns.map(r => r._id) } },
      { ma_chung_tu_goc: { $in: balances.returns.map(r => r.ma_nhap_vat_chua || r.ma_xuat_vat_chua).filter(Boolean) } }]
  }).setOptions({ strictQuery: false }).session(session).lean();
  // Split a partial refund by transaction value, since unit prices may differ.
  const sourceValue = (lines, sourceId) => lines.filter(a => ref(a.movement_id) === sourceId)
    .reduce((sum, a) => sum + physicalQty(a) * (a.don_gia_giao_dich ?? input.price), 0);
  for (const sourceId of new Set(allocations.map(a => a.movement_id))) {
    const originalPaid = receipts.filter(r => r.loai_phieu === (originalKind === 'nhap' ? 'chi' : 'thu') && ref(r[originalField]) === sourceId)
      .reduce((n, r) => n + Number(r.gia_tri || 0), 0);
    // No linked payment evidence: explicit reconciliation acknowledgement is required by normalizeInput.
    if (!originalPaid) continue;
    let refunded = 0;
    for (const doc of balances.returns.filter(active)) {
      const docCode = doc.ma_nhap_vat_chua || doc.ma_xuat_vat_chua;
      const cash = receipts.filter(r => r.loai_phieu === (input.kind === 'nhap' ? 'chi' : 'thu')
        && (ref(r[returnField]) === ref(doc._id) || r.ma_chung_tu_goc === docCode)).reduce((n, r) => n + Number(r.gia_tri || 0), 0);
      if (!cash) continue;
      const lines = doc.return_allocations || [];
      if (doc.source_type === 'independent_return' && lines.length && lines.every(a => a.don_gia_giao_dich != null)) {
        const recorded = lines.reduce((sum, a) => sum + physicalQty(a) * a.don_gia_giao_dich, 0);
        if (recorded > 0) {
          refunded += cash * sourceValue(lines, sourceId) / recorded;
          continue;
        }
      }
      const docQty = (doc.items || []).reduce((n, l) => n + Number(l.so_luong || 0), 0);
      const returnedQty = balances.rows.filter(row => row.movement_id === sourceId).reduce((n, row) => n + row.history.filter(h => h.id === ref(doc._id)).reduce((sum, h) => sum + h.quantity, 0), 0);
      if (docQty) refunded += cash * returnedQty / docQty;
    }
    if (amount * sourceValue(allocations, sourceId) / total > Math.max(0, originalPaid - refunded)) {
      throw fail('Tiền hoàn vượt khoản đã thanh toán còn lại của nguồn; cần đối chiếu các lần hoàn trước.');
    }
  }
}
async function cancelReturn(options, userId) {
  const { Return, Source, kind, store } = scope(options);
  return inTransaction(null, async session => {
    const doc = await Return.findOne({ _id: id(options.id, 'Phiếu trả'), cua_hang_id: store, source_type: 'independent_return', doi_tuong_id: options.partyId }).session(session);
    if (!doc) throw fail('Không tìm thấy chứng từ trả vật chứa.', 404);
    if (doc.trang_thai === 'cancelled') return doc;
    if (!String(options.reason || '').trim()) throw fail('Vui lòng nhập lý do hủy.');
    for (const allocation of doc.return_allocations || []) await Source.updateOne({ _id: allocation.movement_id, cua_hang_id: store }, { $inc: { return_revision: 1 } }, { session });
    for (const line of doc.items) {
      const result = await models.VatChua.updateOne({ _id: line.vat_chua_id, cua_hang_id: store,
        ...(kind === 'nhap' ? { so_luong_ton: { $gte: line.so_luong } } : {}) },
      { $inc: { so_luong_ton: kind === 'nhap' ? -line.so_luong : line.so_luong } }, { session });
      if (!result.modifiedCount) throw fail('Tồn vật chứa không đủ để hoàn tác phiếu nhận lại.');
    }
    if (kind === 'xuat' && doc.che_do_ghi_so === 'noi_bo') {
      await internal.cancelPurchaseReturn(doc, session);
    } else {
      // Preserve cash receipts and trace links. Existing cash accounting excludes cancelled receipts.
      await models.PhieuThuChi.updateMany({ cua_hang_id: store, [kind + '_vat_chua_id']: doc._id, trang_thai: { $ne: 'cancelled' } },
        { $set: { trang_thai: 'cancelled', ngay_huy: new Date(), ly_do_huy: String(options.reason) } }, { session });
    }
    if (kind === 'xuat') await require('./vatChuaExport.service').reverseSupplierDebtForXuatVatChua(doc, session);
    doc.trang_thai = 'cancelled'; doc.ngay_huy = new Date(); doc.nguoi_huy_id = userId; doc.ly_do_huy = String(options.reason);
    await doc.save({ session });
    return doc;
  });
}
async function assertSourceUnreturned(doc, kind, session) {
  if (!doc || doc.source_type === 'independent_return') return;
  const direction = kind === 'nhap' ? 'supplier' : 'customer';
  if (doc.doi_tuong_type !== config(direction).party || !doc.doi_tuong_id) return;
  const result = await loadBalances({ direction, storeId: doc.cua_hang_id, partyId: doc.doi_tuong_id }, session);
  if (result.rows.some(r => r.movement_id === ref(doc._id) && (r.returned > 0 || r.history.some(h => h.excess > 0) || !r.reconciled))) {
    throw fail('Nguồn vật chứa đã có lịch sử trả hoặc chưa đối chiếu được. Hãy xử lý phiếu trả trước khi sửa/hủy nguồn.', 409);
  }
}
async function allocateGoodsReturn(options, kind, existing, session) {
  const direction = kind === 'nhap' && options.sourceType === 'tra_hang_ban' ? 'customer'
    : kind === 'xuat' && options.sourceType === 'phieu_tra_hang_nhap' ? 'supplier' : null;
  if (!direction || !options.doiTuongId) return undefined;
  const root = await models[SOURCE_MODELS[options.sourceType]].findOne({ _id: options.sourceId, cua_hang_id: options.storeId }).session(session).lean();
  if (!root) throw fail('Không tìm thấy chứng từ trả hàng nguồn.');
  const balances = await loadBalances({ direction, storeId: options.storeId, partyId: options.doiTuongId }, session);
  const rows = reconcile(balances.sources, balances.returns.filter(r => !existing || ref(r._id) !== ref(existing._id)));
  const candidates = rows.filter(r => r.vat_chua_id === ref(options.vatChuaId) && (direction === 'supplier'
    ? r.source_type === 'phieu_nhap' && r.source_id === ref(root.phieu_nhap_id)
    : root.hoa_don_id ? r.hoa_don_id === ref(root.hoa_don_id)
      : root.don_hang_id && (r.don_hang_id === ref(root.don_hang_id) || r.source_type === 'don_hang' && r.source_id === ref(root.don_hang_id))));
  if (candidates.length !== 1) throw fail('Không xác định duy nhất nguồn vật chứa. Vui lòng trả vật chứa độc lập và chọn phân bổ nguồn.');
  const row = candidates[0];
  if (!row.reconciled || Number(options.qty) > row.remaining) throw fail('Số lượng vật chứa trả vượt số còn lại hoặc nguồn chưa đối chiếu được.');
  await config(direction).Source.updateOne({ _id: row.movement_id, cua_hang_id: options.storeId }, { $inc: { return_revision: 1 } }, { session });
  return [{ movement_id: row.movement_id, vat_chua_id: row.vat_chua_id, so_luong: Number(options.qty),
    source_type: row.source_type, source_id: row.source_id || undefined, source_code: row.source_code, kho_id: row.kho_id || undefined }];
}
async function assertRootUnreturned({ storeId, sourceType, sourceId }, session) {
  const query = { cua_hang_id: storeId, trang_thai: 'active', deleted_at: null,
    $or: [{ source_type: sourceType, source_id: sourceId },
      ...(sourceType === 'don_hang' ? [{ don_hang_id: sourceId }] : []),
      ...(sourceType === 'hoa_don' ? [{ hoa_don_id: sourceId }] : [])] };
  if (sourceType === 'don_hang') {
    const invoices = await models.HoaDonBanHang.find({ cua_hang_id: storeId, don_hang_id: sourceId }).select('_id').session(session || null).lean();
    if (invoices.length) query.$or.push({ source_type: 'hoa_don', source_id: { $in: invoices.map(i => i._id) } });
  }
  for (const [Model, kind] of [[models.NhapVatChua, 'nhap'], [models.XuatVatChua, 'xuat']]) {
    const docs = await Model.find(query).session(session || null);
    for (const doc of docs) {
      await assertSourceUnreturned(doc, kind, session);
      if (session) await Model.updateOne({ _id: doc._id }, { $inc: { return_revision: 1 } }, { session });
    }
  }
}
module.exports = { containerUnitPrice, nextSupplierReturnCode, supplierBalances, loadBalances, createReturn, cancelReturn, assertSourceUnreturned, assertRootUnreturned, allocateGoodsReturn, reconcile, normalizeInput, sourceHref };
