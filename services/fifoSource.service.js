const { FifoSource, FifoMovement, FifoReservation } = require('../models/fifo.model');
const { Kho, TonKho, TonKhoLoQuyCach } = require('../models/kiot.model');
const UNCLASSIFIED = 'Chưa phân loại';
const EPS = 0.0000001;
const qty = n => Math.round(Number(n || 0) * 1e6) / 1e6;
const id = n => String(n && n._id || n || '');
const name = n => String(n || '').trim() || UNCLASSIFIED;
const query = (q, session) => session ? q.session(session) : q;
function fail(message, code = 'FIFO_SOURCE_UNAVAILABLE') { const e = new Error(message); e.code = code; e.status = 409; throw e; }
function requireSession(p) { if (!p.session || !p.session.inTransaction()) fail('Phân bổ nguồn FIFO cần cùng transaction với tồn kho.', 'FIFO_TRANSACTION_REQUIRED'); }
async function scopeOf(p) {
  const warehouse = await query(Kho.findById(p.kho_id).select('cua_hang_id'), p.session).lean();
  if (!warehouse || p.cua_hang_id && id(p.cua_hang_id) !== id(warehouse.cua_hang_id)) fail('Kho không thuộc cửa hàng đang làm việc.');
  return { cua_hang_id: warehouse.cua_hang_id, kho_id: p.kho_id, hang_hoa_id: p.hang_hoa_id };
}
function variant(source, variantName) {
  const normalized = name(variantName);
  let row = source.variants.find(v => v.ten_quy_cach === normalized);
  if (!row) { source.variants.push({ ten_quy_cach: normalized, so_luong: 0, so_luong_dang_giu: 0 }); row = source.variants[source.variants.length - 1]; }
  return row;
}
async function physicalBalances(scope, session) {
  const rows = await query(TonKhoLoQuyCach.find({ ...scope, lo_hang_id: null }), session).lean();
  const aggregate = await query(TonKho.findOne({ kho_id: scope.kho_id, hang_hoa_id: scope.hang_hoa_id }), session).lean();
  const total = qty(aggregate && aggregate.so_luong);
  const balances = new Map();
  if (rows.length) {
    for (const row of rows) { const key = name(row.ten_quy_cach || row.ten_thuoc_tinh); balances.set(key, qty((balances.get(key) || 0) + row.so_luong)); }
    if (Math.abs(qty([...balances.values()].reduce((a, b) => a + b, 0)) - total) > EPS) fail('Tồn tổng và tồn quy cách không khớp. Cần đối soát trước khi phân bổ FIFO.', 'FIFO_RECONCILIATION_REQUIRED');
  } else balances.set(UNCLASSIFIED, total);
  if ([...balances.values()].some(v => v < 0)) fail('Tồn âm không thể phân bổ nguồn FIFO.', 'FIFO_RECONCILIATION_REQUIRED');
  return balances;
}
async function sourcesFor(scope, session) { return query(FifoSource.find(scope).sort({ effective_at: 1, source_key: 1, _id: 1 }), session); }
function sourceBalances(sources) {
  const sums = new Map();
  for (const source of sources) {
    if (!Number.isFinite(source.received) || !Number.isFinite(source.issued)
      || Math.abs(qty(source.received - source.issued) - qty(source.variants.reduce((sum, v) => sum + v.so_luong, 0))) > EPS) fail('Tổng nguồn nhập/xuất không khớp lượng còn lại.', 'FIFO_RECONCILIATION_REQUIRED');
    for (const v of source.variants) {
    if (!Number.isFinite(v.so_luong) || !Number.isFinite(v.so_luong_dang_giu)) fail('Số lượng nguồn không hợp lệ.', 'FIFO_RECONCILIATION_REQUIRED');
    if (v.so_luong < -EPS || v.so_luong_dang_giu < -EPS || v.so_luong_dang_giu - v.so_luong > EPS) fail('Phân bổ nguồn không hợp lệ. Cần đối soát.', 'FIFO_RECONCILIATION_REQUIRED');
    sums.set(v.ten_quy_cach, qty((sums.get(v.ten_quy_cach) || 0) + v.so_luong));
    }
  }
  return sums;
}
async function reconcileScope(p) {
  const scope = await scopeOf(p), physical = await physicalBalances(scope, p.session);
  const sources = await sourcesFor(scope, p.session), attributed = sourceBalances(sources);
  const differences = [...new Set([...physical.keys(), ...attributed.keys()])].map(key => ({ ten_quy_cach: key,
    physical: physical.get(key) || 0, attributed: attributed.get(key) || 0,
    difference: qty((physical.get(key) || 0) - (attributed.get(key) || 0)) }));
  const reservations = await query(FifoReservation.find(scope), p.session).lean();
  const held = new Map();
  for (const r of reservations) for (const a of r.allocations) {
    const key = id(a.source_id) + ':' + r.ten_quy_cach; held.set(key, qty((held.get(key) || 0) + a.so_luong));
  }
  const reservation_differences = [];
  for (const source of sources) for (const v of source.variants) {
    const key = id(source) + ':' + v.ten_quy_cach, difference = qty(v.so_luong_dang_giu - (held.get(key) || 0));
    if (Math.abs(difference) > EPS) reservation_differences.push({ source_id: id(source), ten_quy_cach: v.ten_quy_cach, difference });
    held.delete(key);
  }
  for (const [key, amount] of held) if (amount > EPS) reservation_differences.push({ source_variant: key, difference: -amount });
  return { scope, sources, differences, reservation_differences,
    reconciled: differences.every(v => Math.abs(v.difference) <= EPS) && !reservation_differences.length,
    verified: sources.every(s => s.verified), initialized: sources.length > 0 };
}
async function prepareScope(p) {
  requireSession(p);
  let state = await reconcileScope(p);
  if (!state.initialized && state.differences.some(d => d.physical > 0)) {
    // This is an explicitly unverified opening snapshot of EXISTING physical
    // stock, never an invented receipt or a change to stock/cost/history.
    await FifoSource.create([{ ...state.scope, source_key: 'legacy-unverified', source_type: 'legacy_unverified', verified: false,
      effective_at: new Date(0), received: state.differences.reduce((sum, d) => sum + d.physical, 0),
      variants: state.differences.filter(d => d.physical > 0).map(d => ({ ten_quy_cach: d.ten_quy_cach, so_luong: d.physical })),
      evidence: { reason: 'Nguồn tồn cũ chưa xác minh; chụp từ tồn thực tế, không quy về PN.' } }], { session: p.session });
    state = await reconcileScope(p);
  }
  if (!state.reconciled) fail('Nguồn FIFO lệch tồn thực tế. Vui lòng chạy đối soát FIFO trước khi tiếp tục.', 'FIFO_RECONCILIATION_REQUIRED');
  if (!p.fifo_skip_reservation_sync) {
    await require('./salesFifo.service').syncScopeReservations({ ...state.scope, session: p.session });
    state = await reconcileScope(p);
  }
  return state;
}
function movementKey(p, direction) {
  if (p.fifo_movement_key) return String(p.fifo_movement_key);
  if (!p.ma_phieu) return null;
  return [p.loai_phieu || 'stock', p.ma_phieu, id(p.fifo_line_id || p.ct_phieu_nhap_id) || id(p.hang_hoa_id), name(p.ten_quy_cach), direction,
    p.product_source_operation || '', p.fifo_revision || ''].join(':');
}
async function findMovement(p, direction) {
  const key = movementKey(p, direction);
  return key ? query(FifoMovement.findOne({ ...(await scopeOf(p)), movement_key: key }), p.session) : null;
}
async function saveMovement(p, scope, direction, kind, allocations, metadata) {
  const movement_key = movementKey(p, direction) || `event:${new FifoMovement()._id}`;
  return (await FifoMovement.create([{ ...scope, movement_key, kind, allocations, metadata: { ...metadata,
    quantity: qty(p.so_luong), variant: name(p.ten_quy_cach), direction,
    stock_unit_cost: p.fifo_unit_cost },
    document_type: p.fifo_document_type || p.loai_phieu, document_id: id(p.fifo_document_id), line_id: id(p.fifo_line_id),
    ma_phieu: p.ma_phieu, nguoi_tao_id: p.nguoi_tao_id }], { session: p.session }))[0];
}
async function saveSources(sources, session) { for (const source of sources) if (source.isModified()) await source.save({ session }); }
function takeFromSources(sources, variantName, quantity, onlySourceIds) {
  let remaining = qty(quantity); const allocations = [];
  for (const source of sources) {
    if (onlySourceIds && !onlySourceIds.has(id(source))) continue;
    const v = variant(source, variantName), available = qty(v.so_luong - v.so_luong_dang_giu);
    const take = qty(Math.min(remaining, available));
    if (take <= 0) continue;
    v.so_luong = qty(v.so_luong - take); source.issued = qty(source.issued + take);
    allocations.push({ source_id: source._id, ten_quy_cach: name(variantName), so_luong: take, restored: 0 });
    remaining = qty(remaining - take); if (remaining <= EPS) break;
  }
  if (remaining > EPS) fail('Nguồn FIFO không còn đủ số lượng khả dụng trong quy cách này (đã xuất hoặc đang giữ).');
  return allocations;
}
async function applyMovement(p, direction) {
  // Inbound stock must still be receivable when a legacy order was oversold.
  // Pending demand is fenced and pinned before the next outbound/transfer.
  const state = await prepareScope({ ...p, fifo_skip_reservation_sync: direction > 0 || p.fifo_skip_reservation_sync }), { scope, sources } = state;
  const quantity = qty(p.so_luong), variantName = name(p.ten_quy_cach);
  if (!(quantity > 0)) fail('Số lượng FIFO phải lớn hơn 0.');
  if (direction < 0 && p.fifo_reverse_return_key) return undoReturn(p, state);
  if (p.fifo_restore_key || p.fifo_restore_line_id) return restoreMovement(p, state, direction);
  if (direction > 0) {
    const data = p.fifo_source || {};
    let receipt = null;
    if (data.phieu_nhap_id && data.ct_phieu_nhap_id) {
      const { PhieuNhap, CTPhieuNhap } = require('../models/kiot.model');
      receipt = await query(PhieuNhap.findOne({ _id: data.phieu_nhap_id, cua_hang_id: scope.cua_hang_id,
        ...(data.allow_warehouse_correction ? {} : { kho_id: scope.kho_id }),
        trang_thai: 'completed', is_merged_purchase: { $ne: true }, trang_thai_du_lieu: { $ne: 'inactive' } }), p.session).lean();
      const line = receipt && await query(CTPhieuNhap.findOne({ _id: data.ct_phieu_nhap_id, phieu_nhap_id: receipt._id, hang_hoa_id: scope.hang_hoa_id }), p.session).lean();
      if (!line) fail('Phiếu nhập nguồn không có hiệu lực hoặc dòng nguồn không hợp lệ.');
    }
    const sourceKey = data.source_key || (receipt ? `receipt:${id(data.ct_phieu_nhap_id)}` : `adjustment:${movementKey(p, direction) || new FifoSource()._id}`);
    let source = sources.find(s => s.source_key === sourceKey);
    if (!source) {
      source = new FifoSource({ ...scope, source_key: sourceKey, source_type: receipt ? 'receipt' : 'adjustment', verified: true,
        phieu_nhap_id: receipt && receipt._id, ct_phieu_nhap_id: receipt && data.ct_phieu_nhap_id, ma_phieu: p.ma_phieu,
        effective_at: new Date(), variants: [], received: 0, issued: 0 });
      sources.push(source);
    }
    const v = variant(source, variantName); v.so_luong = qty(v.so_luong + quantity); source.received = qty(source.received + quantity);
    await saveSources(sources, p.session);
    return saveMovement(p, scope, direction, 'receive', [{ source_id: source._id, ten_quy_cach: variantName, so_luong: quantity }]);
  }
  const allocations = []; let remaining = quantity;
  if (p.fifo_reservation_owner) {
    const filter = { ...scope, owner: p.fifo_reservation_owner, ...(p.fifo_reservation_line_id ? { line_id: id(p.fifo_reservation_line_id) } : {}), ten_quy_cach: variantName };
    const reservations = await query(FifoReservation.find(filter).sort({ line_id: 1 }), p.session);
    for (const r of reservations) {
      for (const a of r.allocations) {
        const take = qty(Math.min(a.so_luong, remaining)); if (take <= 0) continue;
        const source = sources.find(s => id(s) === id(a.source_id)); if (!source) fail('Không tìm thấy nguồn đang giữ.');
        const v = variant(source, variantName); v.so_luong_dang_giu = qty(v.so_luong_dang_giu - take); v.so_luong = qty(v.so_luong - take);
        source.issued = qty(source.issued + take); a.so_luong = qty(a.so_luong - take); r.so_luong = qty(r.so_luong - take);
        allocations.push({ source_id: source._id, ten_quy_cach: variantName, so_luong: take }); remaining = qty(remaining - take);
      }
      await r.save({ session: p.session }); if (remaining <= EPS) break;
    }
  }
  let onlyIds;
  if (p.fifo_source && (p.fifo_source.ct_phieu_nhap_id || p.fifo_source.phieu_nhap_id)) {
    onlyIds = new Set(sources.filter(s => (!p.fifo_source.ct_phieu_nhap_id || id(s.ct_phieu_nhap_id) === id(p.fifo_source.ct_phieu_nhap_id))
      && (!p.fifo_source.phieu_nhap_id || id(s.phieu_nhap_id) === id(p.fifo_source.phieu_nhap_id)) && s.verified).map(id));
  }
  if (remaining > EPS) allocations.push(...takeFromSources(sources, variantName, remaining, onlyIds));
  await saveSources(sources, p.session);
  return saveMovement(p, scope, direction, 'issue', allocations);
}
// Hủy trả hàng phải mở lại đúng phần đã hoàn trên dòng bán, không xuất FIFO lần thứ hai.
async function undoReturn(p, state) {
  const { scope, sources } = state;
  const key = p.fifo_reverse_return_key;
  const movement = await query(FifoMovement.findOne({ ...scope, movement_key: key }), p.session);
  if (!movement) fail('Thiếu phân bổ gốc của phiếu trả. Cần đối soát kho trước khi hủy.');
  if (movement.kind === 'receive') return restoreMovement({ ...p, fifo_restore_key: key }, state, -1);
  if (movement.kind !== 'restore' || !movement.metadata?.originals?.length) fail('Nguồn trả hàng không hợp lệ.');
  const originals = await query(FifoMovement.find({ ...scope, kind: 'issue',
    movement_key: { $in: movement.metadata.originals } }).sort({ created_at: 1, _id: 1 }), p.session);
  let total = 0;
  const allocations = [];
  for (const a of movement.allocations) {
    const source = sources.find(s => id(s) === id(a.source_id));
    if (!source || a.restored || a.ten_quy_cach !== name(p.ten_quy_cach)) fail('Nguồn trả hàng đã thay đổi.');
    const v = variant(source, a.ten_quy_cach);
    if (qty(v.so_luong - v.so_luong_dang_giu) < a.so_luong) fail('Hàng trả đã xuất hoặc đang được giữ, không đủ để hủy phiếu.');
    let left = a.so_luong;
    for (const sale of originals) {
      for (const item of sale.allocations) {
        if (id(item.source_id) !== id(source) || item.ten_quy_cach !== a.ten_quy_cach) continue;
        const take = Math.min(item.restored, left);
        item.restored = qty(item.restored - take);
        left = qty(left - take);
      }
    }
    if (left > EPS) fail('Số lượng hoàn không khớp dòng bán gốc.');
    v.so_luong = qty(v.so_luong - a.so_luong);
    source.issued = qty(source.issued + a.so_luong);
    a.restored = a.so_luong;
    total = qty(total + a.so_luong);
    allocations.push({ source_id: a.source_id, ten_quy_cach: a.ten_quy_cach, so_luong: a.so_luong });
  }
  if (total !== qty(p.so_luong)) fail('Số lượng hủy không khớp dòng trả.');
  await saveSources([...sources, ...originals, movement], p.session);
  return saveMovement(p, scope, -1, 'reverse_receive', allocations, { originals: [key], cancelled_return: true });
}
async function restoreMovement(p, state, direction) {
  const { scope, sources } = state; let remaining = qty(p.so_luong); const allocations = []; let restoredValue = 0;
  const kinds = direction > 0 ? ['issue'] : ['receive'];
  const originalFilter = [];
  if (p.fifo_restore_key) originalFilter.push({ movement_key: p.fifo_restore_key });
  if (p.fifo_restore_line_id || p.fifo_line_id) originalFilter.push({ line_id: id(p.fifo_restore_line_id || p.fifo_line_id) });
  let originals = originalFilter.length ? await query(FifoMovement.find({ ...scope, $or: originalFilter,
    kind: { $in: kinds } }).sort({ created_at: 1, _id: 1 }), p.session) : [];
  if (!originals.length && p.fifo_restore_document_code) {
    originals = await query(FifoMovement.find({ ...scope, kind: { $in: kinds },
      $or: [{ ma_phieu: p.fifo_restore_document_code }, { 'metadata.ma_phieu': p.fifo_restore_document_code }] })
      .sort({ created_at: 1, _id: 1 }), p.session);
  }
  if (!originals.length) {
    // Older sales or returns into a different warehouse have no verified link.
    // Preserve that fact with an adjustment rather than claiming a receipt.
    if (direction > 0 && !p.fifo_require_original) return applyMovement({ ...p, fifo_restore_key: undefined, fifo_restore_line_id: undefined,
      fifo_source: undefined }, direction);
    fail('Không tìm thấy phân bổ gốc để hoàn tác; cần đối soát chứng từ cũ.');
  }
  for (const original of originals) {
    for (const a of original.allocations) {
      if (a.ten_quy_cach !== name(p.ten_quy_cach)) continue;
      let take = qty(Math.min(remaining, a.so_luong - a.restored)); if (take <= 0) continue;
      const source = sources.find(s => id(s) === id(a.source_id)); if (!source) fail('Không tìm thấy nguồn gốc để hoàn tác.');
      const v = variant(source, a.ten_quy_cach);
      if (direction < 0) take = qty(Math.min(take, Math.max(0, v.so_luong - v.so_luong_dang_giu)));
      if (take <= 0) continue;
      v.so_luong = qty(v.so_luong + direction * take);
      if (direction > 0) source.issued = qty(source.issued - take); else source.received = qty(source.received - take);
      a.restored = qty(a.restored + take); allocations.push({ source_id: source._id, ten_quy_cach: a.ten_quy_cach, so_luong: take });
      const originalCost = Number(original.metadata && original.metadata.stock_unit_cost);
      restoredValue += take * (Number.isFinite(originalCost) ? originalCost : Number(p.fifo_unit_cost || 0));
      remaining = qty(remaining - take);
    }
    await original.save({ session: p.session }); if (remaining <= EPS) break;
  }
  if (remaining > EPS) fail('Số lượng hoàn tác vượt phân bổ gốc chưa hoàn.');
  await saveSources(sources, p.session);
  return saveMovement(p, scope, direction, direction > 0 ? 'restore' : 'reverse_receive', allocations,
    { originals: originals.map(s => s.movement_key), restore_unit_cost: restoredValue / qty(p.so_luong) });
}
async function transfer(p) {
  const state = await prepareScope(p), scope = state.scope, variantName = name(p.ten_quy_cach);
  const keyParams = { ...p, fifo_movement_key: `classification:${p.request_key}` };
  if (await findMovement(keyParams, 0)) fail('Yêu cầu phân loại này đã được ghi nhận.', 'FIFO_DUPLICATE_CLASSIFICATION');
  const quantity = qty(p.destinations.reduce((sum, d) => sum + Number(d.so_luong), 0));
  const onlyIds = p.ct_phieu_nhap_id || p.phieu_nhap_id ? new Set(state.sources.filter(s => s.verified
    && (!p.ct_phieu_nhap_id || id(s.ct_phieu_nhap_id) === id(p.ct_phieu_nhap_id))
    && (!p.phieu_nhap_id || id(s.phieu_nhap_id) === id(p.phieu_nhap_id))).map(id)) : null;
  const allocations = takeFromSources(state.sources, variantName, quantity, onlyIds);
  let allocationIndex = 0, used = 0; const changes = [];
  for (const destination of p.destinations) {
    let left = qty(destination.so_luong); if (!(left > 0) || name(destination.ten_quy_cach) === variantName) fail('Quy cách đích hoặc số lượng không hợp lệ.');
    while (left > EPS) {
      const a = allocations[allocationIndex], source = state.sources.find(s => id(s) === id(a.source_id));
      const take = qty(Math.min(left, a.so_luong - used));
      const from = variant(source, variantName), to = variant(source, destination.ten_quy_cach);
      source.issued = qty(source.issued - take); from.classified_out = qty(from.classified_out + take);
      to.so_luong = qty(to.so_luong + take); to.classified_in = qty(to.classified_in + take);
      changes.push({ source_id: source._id, from: variantName, to: to.ten_quy_cach, so_luong: take });
      left = qty(left - take); used = qty(used + take); if (used + EPS >= a.so_luong) { allocationIndex++; used = 0; }
    }
  }
  await saveSources(state.sources, p.session);
  return saveMovement(keyParams, scope, 0, 'transfer', allocations, { changes });
}
async function getPurchaseSourceSummary(p) {
  const scope = await scopeOf(p);
  let all = await query(FifoSource.find(scope).sort({ effective_at: 1, source_key: 1, _id: 1 }), p.session).lean();
  let reservationReason = '';
  try {
    all = await require('./salesFifo.service').syncScopeReservations({ ...scope, session: p.session, read_only: true, sources: all });
  } catch (error) {
    if (error.code !== 'FIFO_RESERVATION_RECONCILIATION_REQUIRED') throw error;
    reservationReason = error.message;
  }
  const sources = all.filter(s => s.verified && id(s.phieu_nhap_id) === id(p.phieu_nhap_id)
    && (!p.ct_phieu_nhap_id || id(s.ct_phieu_nhap_id) === id(p.ct_phieu_nhap_id)));
  const physical = await physicalBalances(scope, p.session), grouped = new Map();
  for (const s of sources) for (const v of s.variants) {
    const row = grouped.get(v.ten_quy_cach) || { ten_quy_cach: v.ten_quy_cach, so_luong: 0, so_luong_dang_dat: 0, classified_in: 0, classified_out: 0 };
    row.so_luong = qty(row.so_luong + v.so_luong); row.so_luong_dang_dat = qty(row.so_luong_dang_dat + v.so_luong_dang_giu);
    row.classified_in = qty(row.classified_in + (v.classified_in || 0)); row.classified_out = qty(row.classified_out + (v.classified_out || 0)); grouped.set(v.ten_quy_cach, row);
  }
  const allSums = sourceBalances(all);
  const reconciled = [...new Set([...physical.keys(), ...allSums.keys()])].every(k => Math.abs((physical.get(k) || 0) - (allSums.get(k) || 0)) <= EPS);
  const reservedAll = new Map(); for (const s of all) for (const v of s.variants) reservedAll.set(v.ten_quy_cach, qty((reservedAll.get(v.ten_quy_cach) || 0) + v.so_luong_dang_giu));
  const rows = [...grouped.values()].map(v => ({ ...v, so_luong_dang_giu: v.so_luong_dang_dat,
    so_luong_kha_dung: qty(Math.max(0, Math.min(v.so_luong - v.so_luong_dang_dat, (physical.get(v.ten_quy_cach) || 0) - (reservedAll.get(v.ten_quy_cach) || 0)))) }));
  return { verified: sources.length > 0 && reconciled && !reservationReason, reason: !sources.length ? 'Nguồn PN cũ chưa được xác minh. Chạy đối soát FIFO hoặc phân loại tại Kho.' : !reconciled ? 'Nguồn FIFO chưa khớp tồn thực tế.' : reservationReason,
    so_luong_nhap: qty(sources.reduce((s, v) => s + v.received, 0)), so_luong_da_xuat: qty(sources.reduce((s, v) => s + v.issued, 0)),
    so_luong_dang_giu: qty(rows.reduce((s, v) => s + v.so_luong_dang_dat, 0)), quy_cach: rows,
    so_luong_con_lai: qty(rows.reduce((s, v) => s + v.so_luong, 0)), so_luong_kha_dung: qty(rows.reduce((s, v) => s + v.so_luong_kha_dung, 0)) };
}
async function releaseDocumentReservations(p) {
  requireSession(p);
  const reservations = await query(FifoReservation.find({ owner: p.owner }), p.session);
  for (const r of reservations) {
    for (const a of r.allocations) {
      if (!a.so_luong) continue;
      const source = await query(FifoSource.findById(a.source_id), p.session); if (!source) fail('Nguồn giữ hàng không còn tồn tại.');
      const v = variant(source, r.ten_quy_cach); v.so_luong_dang_giu = qty(v.so_luong_dang_giu - a.so_luong);
      if (v.so_luong_dang_giu < -EPS) fail('Số lượng giữ hàng không khớp nguồn.');
      await source.save({ session: p.session });
    }
    await r.deleteOne({ session: p.session });
  }
}
async function syncDocumentReservations(p) {
  requireSession(p);
  const old = await query(FifoReservation.find({ owner: p.owner }), p.session);
  const lines = (p.lines || []).filter(l => qty(l.so_luong) > 0);
  // A decrease releases the tail of the ORIGINAL holding. Unchanged sources
  // remain pinned even when other receipts/orders have arrived in between.
  for (const r of old) {
    const line = lines.find(l => r.line_id === id(l.line_id) && id(r.kho_id) === id(p.kho_id)
      && id(r.hang_hoa_id) === id(l.hang_hoa_id) && r.ten_quy_cach === name(l.ten_quy_cach));
    let release = qty(Math.max(0, r.so_luong - (line ? qty(line.so_luong) : 0)));
    for (const a of [...r.allocations].reverse()) {
      const take = qty(Math.min(release, a.so_luong)); if (!(take > 0)) continue;
      const source = await query(FifoSource.findById(a.source_id), p.session);
      if (!source) fail('Nguồn đang giữ không còn tồn tại.');
      const v = variant(source, r.ten_quy_cach); v.so_luong_dang_giu = qty(v.so_luong_dang_giu - take);
      if (v.so_luong_dang_giu < -EPS) fail('Số lượng giữ hàng lệch nguồn.');
      a.so_luong = qty(a.so_luong - take); r.so_luong = qty(r.so_luong - take); release = qty(release - take);
      await source.save({ session: p.session });
    }
    if (release > EPS) fail('Không thể giải phóng đúng nguồn đang giữ.');
    if (!line) await r.deleteOne({ session: p.session }); else await r.save({ session: p.session });
  }
  for (const line of lines) {
    let reservation = await query(FifoReservation.findOne({ owner: p.owner, line_id: id(line.line_id), kho_id: p.kho_id,
      hang_hoa_id: line.hang_hoa_id, ten_quy_cach: name(line.ten_quy_cach) }), p.session);
    const additional = qty(line.so_luong - (reservation ? reservation.so_luong : 0));
    if (additional <= EPS) continue;
    const state = await prepareScope({ ...p, hang_hoa_id: line.hang_hoa_id, fifo_skip_reservation_sync: true });
    const allocations = takeFromSources(state.sources, line.ten_quy_cach, additional);
    for (const a of allocations) {
      const source = state.sources.find(s => id(s) === id(a.source_id)), v = variant(source, a.ten_quy_cach);
      v.so_luong = qty(v.so_luong + a.so_luong); source.issued = qty(source.issued - a.so_luong); v.so_luong_dang_giu = qty(v.so_luong_dang_giu + a.so_luong);
    }
    await saveSources(state.sources, p.session);
    if (reservation) { reservation.allocations.push(...allocations); reservation.so_luong = qty(line.so_luong); await reservation.save({ session: p.session }); }
    else await FifoReservation.create([{ ...state.scope, owner: p.owner, line_id: id(line.line_id), ten_quy_cach: name(line.ten_quy_cach),
      so_luong: qty(line.so_luong), allocations }], { session: p.session });
  }
}
async function reassignIssueLine(p) {
  requireSession(p);
  // Repoint lookup references only; immutable movement keys and allocations
  // continue to identify the exact stock movement before a document merge.
  const filter = { line_id: id(p.from_line_id), kind: 'issue' };
  if (p.cua_hang_id) filter.cua_hang_id = p.cua_hang_id;
  await FifoMovement.updateMany(filter, { $set: { line_id: id(p.to_line_id), document_id: id(p.to_document_id) } }, { session: p.session });
}
module.exports = { UNCLASSIFIED, prepareScope, reconcileScope, findMovement, applyMovement, transfer,
  getPurchaseSourceSummary, syncDocumentReservations, releaseDocumentReservations, reassignIssueLine, movementKey,
  syncScopeReservations: p => require('./salesFifo.service').syncScopeReservations(p) };
