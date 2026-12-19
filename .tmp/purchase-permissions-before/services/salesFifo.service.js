const { DonHang, CTDonHang, CTHoaDonBanHang, HangHoa } = require('../models/kiot.model');

const ref = value => String(value && value._id || value || '');
const quantity = value => Math.round(Number(value || 0) * 1e6) / 1e6;

async function hydrateVariantNames(lines, session, warehouseId) {
  const missing = lines.filter(line => !String(line.ten_quy_cach || line.ten_thuoc_tinh || '').trim() && line.gia_tri_thuoc_tinh_id);
  if (!missing.length) return;
  const { GiaTriThuocTinh, TonKhoLoQuyCach } = require('../models/kiot.model');
  const values = GiaTriThuocTinh ? await GiaTriThuocTinh.find({
    _id: { $in: [...new Set(missing.map(line => ref(line.gia_tri_thuoc_tinh_id)))] }
  }).select('ten_gia_tri').session(session).lean() : [];
  const stockRows = await TonKhoLoQuyCach.find({ kho_id: warehouseId, lo_hang_id: null,
    hang_hoa_id: { $in: missing.map(line => line.hang_hoa_id) },
    gia_tri_thuoc_tinh_id: { $in: missing.map(line => line.gia_tri_thuoc_tinh_id) }
  }).select('hang_hoa_id gia_tri_thuoc_tinh_id ten_quy_cach ten_thuoc_tinh').session(session).lean();
  for (const line of missing) {
    const value = values.find(row => ref(row) === ref(line.gia_tri_thuoc_tinh_id));
    const names = [...new Set(stockRows.filter(row => ref(row.hang_hoa_id) === ref(line.hang_hoa_id)
      && ref(row.gia_tri_thuoc_tinh_id) === ref(line.gia_tri_thuoc_tinh_id))
      .map(row => String(row.ten_quy_cach || row.ten_thuoc_tinh || '').trim()).filter(Boolean))];
    const name = names.length === 1 ? names[0] : value && String(value.ten_gia_tri || '').trim();
    if (names.length > 1 || !name) throw Object.assign(
      new Error('Không xác định được quy cách của dòng hàng đang giữ. Vui lòng đối soát thuộc tính.'),
      { statusCode: 409, code: 'FIFO_RESERVATION_VARIANT_UNVERIFIED' });
    line.ten_quy_cach = name;
  }
}

async function syncScopeReservations({ kho_id, hang_hoa_id, cua_hang_id, session, read_only = false, sources: inputSources } = {}) {
  if (!read_only && (!session || !session.inTransaction())) throw new Error('Giữ nguồn FIFO cần transaction.');
  const { FifoSource, FifoReservation } = require('../models/fifo.model');
  const { HoaDonBanHang } = require('../models/kiot.model');
  const scope = { kho_id, hang_hoa_id, cua_hang_id };
  const parentScope = { kho_id, cua_hang_id, deleted_at: null };
  const orders = await DonHang.find({ ...parentScope, trang_thai_du_lieu: 'active',
    trang_thai: { $nin: ['cancelled', 'merged'] }, trang_thai_giao_hang: { $ne: 'giao_du' } })
    .sort({ created_at: 1, _id: 1 }).session(session).lean();
  const invoices = await HoaDonBanHang.find({ ...parentScope, trang_thai_du_lieu: { $ne: 'inactive' },
    trang_thai: { $nin: ['cancelled', 'merged'] }, don_hang_id: null, da_tru_ton_kho: { $ne: true } })
    .sort({ created_at: 1, _id: 1 }).session(session).lean();
  const orderLines = orders.length ? await CTDonHang.find({ don_hang_id: { $in: orders.map(row => row._id) },
    hang_hoa_id, trang_thai_giao: { $ne: 'giao_du' } }).sort({ _id: 1 }).session(session).lean() : [];
  const invoiceLines = invoices.length ? await CTHoaDonBanHang.find({ hoa_don_id: { $in: invoices.map(row => row._id) },
    hang_hoa_id }).sort({ _id: 1 }).session(session).lean() : [];
  await hydrateVariantNames([...orderLines, ...invoiceLines], session, kho_id);
  const demands = [];
  for (const order of orders) for (const row of orderLines.filter(line => ref(line.don_hang_id) === ref(order))) {
    const amount = quantity(Math.max(0, Number(row.so_luong_con_thieu ??
      (Number(row.so_luong_dat ?? row.so_luong ?? 0) - Number(row.so_luong_da_giao || 0)))));
    if (amount > 0) demands.push({ owner: `order:${order._id}`, line_id: ref(row), so_luong: amount,
      ten_quy_cach: row.ten_quy_cach || row.ten_thuoc_tinh || 'Chưa phân loại' });
  }
  for (const invoice of invoices) for (const row of invoiceLines.filter(line => ref(line.hoa_don_id) === ref(invoice))) {
    if (Number(row.so_luong) > 0) demands.push({ owner: `invoice:${invoice._id}`, line_id: ref(row),
      so_luong: quantity(row.so_luong), ten_quy_cach: row.ten_quy_cach || row.ten_thuoc_tinh || 'Chưa phân loại' });
  }
  const loadedSources = inputSources || await FifoSource.find(scope).sort({ effective_at: 1, source_key: 1, _id: 1 }).session(session);
  const sources = read_only ? loadedSources.map(source => JSON.parse(JSON.stringify(source))) : loadedSources;
  for (const demand of demands) {
    // A zero holding is kept by delivery until its order progress is saved.
    // Never recreate it from the still-old order quantities in that transaction.
    if (await FifoReservation.exists({ ...scope, owner: demand.owner, line_id: demand.line_id }).session(session)) continue;
    let remaining = demand.so_luong;
    const allocations = [];
    for (const source of sources) {
      const variant = source.variants.find(row => row.ten_quy_cach === demand.ten_quy_cach);
      if (!variant) continue;
      const take = quantity(Math.min(remaining, Math.max(0, variant.so_luong - variant.so_luong_dang_giu)));
      if (take <= 0) continue;
      variant.so_luong_dang_giu = quantity(variant.so_luong_dang_giu + take);
      allocations.push({ source_id: source._id, ten_quy_cach: demand.ten_quy_cach, so_luong: take });
      remaining = quantity(remaining - take);
      if (remaining <= 0) break;
    }
    if (remaining > 0) throw Object.assign(new Error('Tồn nguồn không đủ để đối soát lượng đang giữ cho đơn hàng. Vui lòng đối soát FIFO.'),
      { code: 'FIFO_RESERVATION_RECONCILIATION_REQUIRED', statusCode: 409 });
    if (!read_only) {
      for (const source of sources) if (source.isModified()) await source.save({ session });
      await FifoReservation.create([{ ...scope, ...demand, allocations }], { session });
    }
  }
  return sources;
}

// The order/invoice remains the authority for how much is held. FIFO only
// records which receipt supplies that holding, in the stock transaction.
async function syncSaleReservations(document, kind, { session } = {}) {
  if (!session || !session.inTransaction()) throw new Error('Giữ nguồn FIFO cần transaction.');
  if (!document || !document.kho_id) return;
  const isOrder = kind === 'order';
  const Model = isOrder ? CTDonHang : CTHoaDonBanHang;
  const field = isOrder ? 'don_hang_id' : 'hoa_don_id';
  const rows = await Model.find({ [field]: document._id }).session(session).lean();
  const oldReservations = await require('../models/fifo.model').FifoReservation.find({
    owner: `${kind}:${document._id}` }).session(session).lean();
  const productIds = [...new Set(rows.map(row => ref(row.hang_hoa_id)))].sort();
  const products = await HangHoa.find({ _id: { $in: productIds } }).session(session).lean();
  const noLot = new Set(products.filter(product => !product.quan_ly_theo_lo).map(product => ref(product._id)));
  const active = document.trang_thai_du_lieu !== 'inactive' && !document.deleted_at
    && !['cancelled', 'merged'].includes(document.trang_thai)
    && (isOrder ? document.trang_thai_giao_hang !== 'giao_du' : !document.don_hang_id && !document.da_tru_ton_kho);
  if (active) await hydrateVariantNames(rows.filter(row => noLot.has(ref(row.hang_hoa_id))), session, document.kho_id);
  const { lockStockScope } = require('./kho.service');
  const scopes = new Map();
  for (const reservation of oldReservations.filter(row => Number(row.so_luong) > 0)) scopes.set(`${ref(reservation.kho_id)}:${ref(reservation.hang_hoa_id)}`, {
    kho_id: reservation.kho_id, cua_hang_id: reservation.cua_hang_id,
    hang_hoa_id: reservation.hang_hoa_id, session, product_source_operation: 'rollback' });
  for (const productId of active ? productIds : []) scopes.set(`${ref(document.kho_id)}:${productId}`, {
    kho_id: document.kho_id, cua_hang_id: document.cua_hang_id,
    hang_hoa_id: productId, session, ...(active ? {} : { product_source_operation: 'rollback' }) });
  for (const key of [...scopes.keys()].sort()) {
    await lockStockScope(scopes.get(key));
  }
  const lines = active ? rows.filter(row => noLot.has(ref(row.hang_hoa_id))).map(row => ({
    line_id: row._id, hang_hoa_id: row.hang_hoa_id,
    ten_quy_cach: row.ten_quy_cach || row.ten_thuoc_tinh || '',
    gia_tri_thuoc_tinh_id: row.gia_tri_thuoc_tinh_id,
    so_luong: isOrder ? Math.max(0, Number(row.so_luong_con_thieu ??
      (Number(row.so_luong_dat ?? row.so_luong ?? 0) - Number(row.so_luong_da_giao || 0))))
      : Math.max(0, Number(row.so_luong || 0))
  })).filter(row => row.so_luong > 0) : [];
  return require('./fifoSource.service').syncDocumentReservations({ owner: `${kind}:${document._id}`,
    kho_id: document.kho_id, cua_hang_id: document.cua_hang_id, lines, session });
}

async function adjustOrderDelivery(invoice, changes, { session } = {}) {
  if (!invoice.don_hang_id || !changes.length) return;
  const order = await DonHang.findOneAndUpdate({ _id: invoice.don_hang_id, cua_hang_id: invoice.cua_hang_id },
    { $inc: { __v: 1 } }, { new: true, session });
  if (!order) throw new Error('Không tìm thấy đơn hàng nguồn để hoàn tác giao hàng.');
  for (const { line, delta } of changes) {
    if (!delta || !line.ct_don_hang_id) continue;
    const detail = await CTDonHang.findOne({ _id: line.ct_don_hang_id, don_hang_id: order._id }).session(session);
    if (!detail) throw new Error('Không tìm thấy dòng đơn hàng nguồn để điều chỉnh giao hàng.');
    const ordered = Number(detail.so_luong_dat ?? detail.so_luong ?? 0);
    const delivered = Math.round((Number(detail.so_luong_da_giao || 0) + delta) * 1e6) / 1e6;
    if (delivered < 0 || delivered > ordered) throw new Error('Số lượng giao sau điều chỉnh vượt số lượng đơn hàng.');
    detail.so_luong_da_giao = delivered;
    detail.so_luong_xac_nhan = delivered;
    detail.so_luong_con_thieu = Math.round((ordered - delivered) * 1e6) / 1e6;
    detail.trang_thai_giao = delivered <= 0 ? 'chua_giao' : delivered >= ordered ? 'giao_du' : 'giao_thieu';
    await detail.save({ session });
  }
  const details = await CTDonHang.find({ don_hang_id: order._id }).session(session).lean();
  order.trang_thai_giao_hang = details.every(row => row.trang_thai_giao === 'giao_du') ? 'giao_du'
    : details.some(row => Number(row.so_luong_da_giao || 0) > 0) ? 'giao_thieu' : 'chua_giao';
  await order.save({ session });
  await syncSaleReservations(order, 'order', { session });
}

async function assertNoSalesReturns(invoiceId, session) {
  const { PhieuTraHang } = require('../models/kiot.model');
  if (await PhieuTraHang.exists({ hoa_don_id: invoiceId, trang_thai: { $ne: 'cancelled' },
    trang_thai_du_lieu: { $ne: 'inactive' }, deleted_at: null }).session(session)) {
    throw Object.assign(new Error('Hóa đơn đã phát sinh trả hàng. Cần xử lý phiếu trả liên quan trước khi hủy hoặc thay đổi số lượng hóa đơn.'),
      { statusCode: 409, code: 'INVOICE_HAS_ACTIVE_RETURNS' });
  }
}

module.exports = {
  stockRequestParams: (req, storeId, operation) => ({ storeId, operation,
    key: String(req.body && (req.body.stock_request_key || req.body.idempotency_key)
      || req.body && req.body.vat_chua_request_key
      || req.headers && req.headers['idempotency-key'] || '').trim(), payload: req.body || {} }),
  syncOrderReservations: (order, options) => syncSaleReservations(order, 'order', options),
  syncInvoiceReservations: (invoice, options) => syncSaleReservations(invoice, 'invoice', options),
  adjustOrderDelivery,
  assertNoSalesReturns,
  syncScopeReservations
};
