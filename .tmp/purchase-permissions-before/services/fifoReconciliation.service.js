const { createHash } = require('node:crypto');

const UNCLASSIFIED = 'Chưa phân loại';
const ref = value => String(value && value._id || value || '');
const qty = value => Math.round(Number(value || 0) * 1e6) / 1e6;
const variant = row => String(row && (row.ten_quy_cach || row.ten_thuoc_tinh) || '').trim() || UNCLASSIFIED;
const validQty = value => Number.isFinite(Number(value)) && Number.isSafeInteger(Math.round(Number(value) * 1e6))
  && Math.abs(Number(value) * 1e6 - Math.round(Number(value) * 1e6)) < 1e-6;
const stable = (left, right) => left.time - right.time || left.key.localeCompare(right.key);

// Compile a proposal without changing inventory, costs, vouchers or history.
// Old documents are evidence, not permission to invent a receipt balance.
function buildFifoReplayPlan(input = {}) {
  const scope = Object.fromEntries(['cua_hang_id', 'kho_id', 'hang_hoa_id'].map(key => [key, ref(input.scope && input.scope[key])]));
  const issues = [], warnings = [], sources = [], movements = [];
  const sourceByKey = new Map();
  const fail = (code, detail) => { issues.push({ code, detail }); };
  const inScope = row => ['cua_hang_id', 'kho_id', 'hang_hoa_id'].every(key => !row[key] || ref(row[key]) === scope[key]);
  const histories = (input.history || []).filter(row => inScope(row) && !ref(row.lo_hang_id));
  const classifications = (input.classifications || []).filter(row => inScope(row) && !ref(row.lo_hang_id));
  const purchases = new Map((input.purchases || []).map(row => [String(row.ma_phieu_nhap || ''), row]));
  const purchaseLines = input.purchaseLines || [];
  const originalByCode = new Map();
  const events = [];

  function eventTime(row, label) {
    // ngay/ ngay_nhap can be backdated. created_at records the actual stock
    // write; a legacy event lacking that boundary is unsafe to replay.
    const value = row.created_at;
    const time = value && new Date(value).getTime();
    if (!Number.isFinite(time)) { fail('missing_effective_time', label); return null; }
    return time;
  }
  const classificationCodes = new Set(classifications.map(row => row.ma_phan_loai).filter(Boolean));
  for (const row of histories) {
    const time = eventTime(row, 'Lịch sử kho ' + ref(row._id));
    if (time === null) continue;
    if (!validQty(row.so_luong_thay_doi)) { fail('invalid_quantity', ref(row._id)); continue; }
    const delta = qty(row.so_luong_thay_doi);
    if (!delta) continue;
    if (row.loai_phieu === 'phan_loai') {
      if (!classificationCodes.has(row.ma_phieu)) fail('missing_classification', row.ma_phieu || ref(row._id));
      continue;
    }
    if (row.cap_ton === 'lo') { fail('unexpected_lot_history', ref(row._id)); continue; }
    events.push({ type: 'stock', row, time, key: 'stock:' + ref(row._id) });
  }
  for (const row of classifications) {
    const time = eventTime(row, 'Phân loại ' + ref(row._id));
    if (time !== null) events.push({ type: 'classification', row, time, key: 'classification:' + ref(row._id) });
  }
  events.sort(stable);

  function createSource(data) {
    let source = sourceByKey.get(data.source_key);
    if (!source) {
      source = { ...scope, source_type: 'adjustment', verified: true, received: 0, issued: 0, variants: [], ...data };
      sources.push(source); sourceByKey.set(source.source_key, source);
    }
    return source;
  }
  function balance(source, name) {
    let row = source.variants.find(item => item.ten_quy_cach === name);
    if (!row) { row = { ten_quy_cach: name, so_luong: 0, so_luong_dang_giu: 0, classified_in: 0, classified_out: 0 }; source.variants.push(row); }
    return row;
  }
  function availableSources(name, lineId) {
    return sources.filter(source => (!lineId || ref(source.ct_phieu_nhap_id) === ref(lineId)) && balance(source, name).so_luong > 0)
      .sort((a, b) => new Date(a.effective_at) - new Date(b.effective_at) || a.source_key.localeCompare(b.source_key));
  }
  function consume(name, quantity, lineId, issue = true) {
    let remaining = qty(quantity);
    const allocations = [];
    for (const source of availableSources(name, lineId)) {
      const row = balance(source, name), take = qty(Math.min(remaining, row.so_luong));
      if (!take) continue;
      row.so_luong = qty(row.so_luong - take);
      if (issue) source.issued = qty(source.issued + take);
      else row.classified_out = qty(row.classified_out + take);
      allocations.push({ source_key: source.source_key, ten_quy_cach: name, so_luong: take, restored: 0 });
      remaining = qty(remaining - take);
      if (!remaining) break;
    }
    if (remaining) fail('source_shortage', { ten_quy_cach: name, missing: remaining, ct_phieu_nhap_id: ref(lineId) || null });
    return allocations;
  }
  function addReceipt(event) {
    const row = event.row, purchase = purchases.get(String(row.ma_phieu || ''));
    if (!purchase || purchase.trang_thai !== 'completed' || purchase.trang_thai_du_lieu === 'inactive' || purchase.deleted_at
      || purchase.is_merged_purchase || purchase.trang_thai === 'merged') {
      fail('receipt_not_effective', row.ma_phieu || ref(row._id)); return;
    }
    if (ref(purchase.cua_hang_id) !== scope.cua_hang_id || ref(purchase.kho_id) !== scope.kho_id) { fail('receipt_scope_mismatch', row.ma_phieu); return; }
    const lines = purchaseLines.filter(line => ref(line.phieu_nhap_id) === ref(purchase._id) && ref(line.hang_hoa_id) === scope.hang_hoa_id && !ref(line.lo_hang_id));
    const name = variant(row);
    const candidateParts = [];
    for (const line of lines) {
      const variants = line.lot_info && line.lot_info.quy_cach_items;
      for (const part of Array.isArray(variants) && variants.length ? variants : [{ so_luong: line.so_luong, ten_quy_cach: UNCLASSIFIED }]) {
        if (variant(part) === name) candidateParts.push({ line, part });
      }
    }
    // One legacy history row may represent an entire product line or several
    // identical lines. The whole matching quantity must be provable.
    const untouched = candidateParts.filter(({ line }) => !sourceByKey.get('receipt:' + ref(line._id))?.variants.some(item => item.ten_quy_cach === name && item._received));
    const total = qty(untouched.reduce((sum, item) => sum + Number(item.part.so_luong || 0), 0));
    let selected = untouched;
    if (total !== qty(row.so_luong_thay_doi)) {
      selected = untouched.filter(item => qty(item.part.so_luong) === qty(row.so_luong_thay_doi));
      if (selected.length !== 1) { fail('ambiguous_receipt_line', { ma_phieu: row.ma_phieu, ten_quy_cach: name, history: row.so_luong_thay_doi, detail_total: total }); return; }
    }
    for (const { line, part } of selected) {
      const amount = qty(part.so_luong);
      if (!validQty(part.so_luong) || amount <= 0) { fail('invalid_receipt_line_quantity', ref(line._id)); continue; }
      const source = createSource({ source_key: 'receipt:' + ref(line._id), source_type: 'receipt', phieu_nhap_id: ref(purchase._id),
        ct_phieu_nhap_id: ref(line._id), ma_phieu: purchase.ma_phieu_nhap, effective_at: new Date(event.time) });
      const bucket = balance(source, name);
      bucket.so_luong = qty(bucket.so_luong + amount); bucket._received = true;
      source.received = qty(source.received + amount);
      movements.push({ ...scope, movement_key: 'legacy:' + ref(row._id) + ':' + ref(line._id), kind: 'receive', document_type: 'phieu_nhap',
        document_id: ref(purchase._id), line_id: ref(line._id), ma_phieu: row.ma_phieu,
        allocations: [{ source_key: source.source_key, ten_quy_cach: name, so_luong: amount }],
        metadata: { history_id: ref(row._id), ma_phieu: row.ma_phieu, reconstructed: true }, created_at: new Date(event.time) });
    }
  }
  function balancesNow() {
    const result = new Map();
    for (const source of sources) for (const row of source.variants) result.set(row.ten_quy_cach,
      qty((result.get(row.ten_quy_cach) || 0) + Number(row.so_luong || 0)));
    return result;
  }
  function checkStockCheckpoint(event) {
    const row = event.row;
    if (row.ton_kho_sau == null) return;
    const current = balancesNow();
    const expected = row.cap_ton === 'quy_cach' ? current.get(variant(row)) || 0
      : qty([...current.values()].reduce((sum, value) => sum + value, 0));
    if (!validQty(row.ton_kho_sau) || qty(row.ton_kho_sau) !== expected) fail('history_checkpoint_mismatch', {
      history_id: ref(row._id), ma_phieu: row.ma_phieu, ten_quy_cach: row.cap_ton === 'quy_cach' ? variant(row) : null,
      recorded_after: row.ton_kho_sau, reconstructed_after: expected
    });
  }
  for (const event of events) {
    const row = event.row;
    if (event.type === 'classification') {
      const before = balancesNow();
      const from = (row.chi_tiet || []).filter(item => Number(item.so_luong_thay_doi) < 0);
      const to = (row.chi_tiet || []).filter(item => Number(item.so_luong_thay_doi) > 0);
      const sumFrom = qty(from.reduce((sum, item) => sum - Number(item.so_luong_thay_doi), 0));
      const sumTo = qty(to.reduce((sum, item) => sum + Number(item.so_luong_thay_doi), 0));
      if (!sumFrom || sumFrom !== sumTo || [...from, ...to].some(item => !validQty(item.so_luong_thay_doi))) { fail('invalid_classification', ref(row._id)); continue; }
      const allocations = [];
      for (const part of from) allocations.push(...consume(variant(part), -Number(part.so_luong_thay_doi), row.nguon_thao_tac === 'phieu_nhap' ? row.ct_phieu_nhap_id : null, false));
      let sourceIndex = 0, sourceRemaining = Number(allocations[0]?.so_luong || 0);
      const transfers = [];
      for (const target of to) {
        let remaining = qty(target.so_luong_thay_doi);
        while (remaining > 0 && sourceIndex < allocations.length) {
          const allocation = allocations[sourceIndex], take = qty(Math.min(remaining, sourceRemaining));
          const bucket = balance(sourceByKey.get(allocation.source_key), variant(target));
          bucket.so_luong = qty(bucket.so_luong + take); bucket.classified_in = qty(bucket.classified_in + take);
          transfers.push({ ...allocation, ten_quy_cach: variant(target), so_luong: take, from_quy_cach: allocation.ten_quy_cach });
          remaining = qty(remaining - take); sourceRemaining = qty(sourceRemaining - take);
          if (!sourceRemaining) { sourceIndex++; sourceRemaining = Number(allocations[sourceIndex]?.so_luong || 0); }
        }
      }
      movements.push({ ...scope, movement_key: 'legacy:classification:' + ref(row._id), kind: 'transfer', allocations: transfers,
        document_type: 'phan_loai', document_id: ref(row._id), metadata: { reconstructed: true, ma_phieu: row.ma_phan_loai }, created_at: new Date(event.time) });
      const after = balancesNow();
      for (const detail of [...from, ...to]) {
        if (detail.so_luong_truoc != null && qty(detail.so_luong_truoc) !== (before.get(variant(detail)) || 0)
          || detail.so_luong_sau != null && qty(detail.so_luong_sau) !== (after.get(variant(detail)) || 0)) fail('classification_checkpoint_mismatch', ref(row._id));
      }
      continue;
    }
    const amount = qty(row.so_luong_thay_doi), name = variant(row);
    if (amount > 0 && row.loai_phieu === 'nhap_hang') { addReceipt(event); checkStockCheckpoint(event); continue; }
    if (amount < 0) {
      const allocations = consume(name, -amount);
      const movement = { ...scope, movement_key: 'legacy:' + ref(row._id), kind: 'issue', allocations,
        document_type: row.loai_phieu, metadata: { history_id: ref(row._id), ma_phieu: row.ma_phieu, reconstructed: true }, created_at: new Date(event.time) };
      movements.push(movement);
      const key = String(row.ma_phieu || '') + '|' + name;
      if (['ban_hang', 'dieu_chinh_ban_hang'].includes(row.loai_phieu)) {
        if (!originalByCode.has(key)) originalByCode.set(key, []);
        originalByCode.get(key).push(movement);
      }
      checkStockCheckpoint(event);
      continue;
    }
    // Exact cancellation can be restored only to an already recorded issue
    // with the same document identity. Other old additions stay explicit
    // adjustments and are never attributed to an arbitrary purchase.
    const originals = ['huy_hoa_don', 'rollback_ban_hang'].includes(row.loai_phieu)
      ? originalByCode.get(String(row.ma_phieu || '') + '|' + name) || [] : [];
    let remaining = amount, restored = [];
    for (const original of originals) for (const allocation of original.allocations) {
      const take = qty(Math.min(remaining, allocation.so_luong - Number(allocation.restored || 0)));
      if (take <= 0) continue;
      allocation.restored = qty(Number(allocation.restored || 0) + take);
      const source = sourceByKey.get(allocation.source_key);
      balance(source, name).so_luong = qty(balance(source, name).so_luong + take); source.issued = qty(source.issued - take);
      restored.push({ source_key: source.source_key, ten_quy_cach: name, so_luong: take }); remaining = qty(remaining - take);
    }
    if (restored.length) movements.push({ ...scope, movement_key: 'legacy:' + ref(row._id) + ':restore', kind: 'restore', allocations: restored,
      metadata: { reconstructed: true, history_id: ref(row._id), ma_phieu: row.ma_phieu }, created_at: new Date(event.time) });
    if (remaining > 0) {
      const source = createSource({ source_key: 'adjustment:history:' + ref(row._id), effective_at: new Date(event.time), ma_phieu: row.ma_phieu,
        source_type: 'adjustment', verified: true, received: remaining });
      balance(source, name).so_luong = remaining;
      warnings.push({ code: 'addition_without_receipt_attribution', history_id: ref(row._id), ma_phieu: row.ma_phieu, quantity: remaining });
      movements.push({ ...scope, movement_key: 'legacy:' + ref(row._id), kind: 'receive', allocations: [{ source_key: source.source_key, ten_quy_cach: name, so_luong: remaining }],
        document_type: row.loai_phieu, metadata: { history_id: ref(row._id), reconstructed: true }, created_at: new Date(event.time) });
    }
    checkStockCheckpoint(event);
  }
  const physical = new Map();
  for (const row of input.physicalVariants || []) {
    if (!validQty(row.so_luong) || Number(row.so_luong) < 0) fail('invalid_physical_quantity', variant(row));
    physical.set(variant(row), qty((physical.get(variant(row)) || 0) + Number(row.so_luong || 0)));
  }
  const reconstructed = new Map();
  for (const source of sources) for (const row of source.variants) {
    delete row._received;
    reconstructed.set(row.ten_quy_cach, qty((reconstructed.get(row.ten_quy_cach) || 0) + row.so_luong));
  }
  const differences = [...new Set([...physical.keys(), ...reconstructed.keys()])].map(name => ({ ten_quy_cach: name,
    physical: physical.get(name) || 0, reconstructed: reconstructed.get(name) || 0,
    difference: qty((reconstructed.get(name) || 0) - (physical.get(name) || 0)) }));
  for (const difference of differences) if (difference.difference) fail('physical_balance_mismatch', difference);
  if (input.physicalTotal != null && qty([...physical.values()].reduce((sum, value) => sum + value, 0)) !== qty(input.physicalTotal)) fail('physical_variant_total_mismatch', input.physicalTotal);
  const plan = { version: 1, scope, safe_to_apply: !issues.length, sources, movements, differences, issues, warnings };
  plan.digest = createHash('sha256').update(JSON.stringify(plan)).digest('hex');
  return plan;
}

async function inspectFifoHistory(scope, { session = null } = {}) {
  const models = require('../models/kiot.model');
  const scoped = query => session ? query.session(session) : query;
  const filter = Object.fromEntries(['cua_hang_id', 'kho_id', 'hang_hoa_id'].map(key => [key, scope[key]]));
  const reads = [
    () => scoped(models.HangHoa.findById(scope.hang_hoa_id)).lean(), () => scoped(models.TonKho.findOne(filter)).lean(),
    () => scoped(models.TonKhoLoQuyCach.find({ ...filter, lo_hang_id: null }).sort({ ten_quy_cach: 1, _id: 1 })).lean(),
    () => scoped(models.LichSuKho.find({ ...filter, lo_hang_id: null }).sort({ created_at: 1, _id: 1 })).lean(),
    () => scoped(models.LichSuPhanLoai.find({ ...filter, lo_hang_id: null }).sort({ created_at: 1, _id: 1 })).lean(),
    () => scoped(models.PhieuNhap.find({ cua_hang_id: scope.cua_hang_id, kho_id: scope.kho_id }).sort({ _id: 1 })).lean()
  ];
  // The MongoDB transaction session must not execute parallel operations.
  const rows = [];
  if (session) for (const read of reads) rows.push(await read());
  else rows.push(...await Promise.all(reads.map(read => read())));
  const [product, inventory, physicalVariants, history, classifications, purchases] = rows;
  if (!product || product.quan_ly_theo_lo || product.cua_hang_id && ref(product.cua_hang_id) !== ref(scope.cua_hang_id)) throw new Error('Chỉ đối soát hàng không quản lý lô thuộc đúng cửa hàng.');
  const purchaseLines = await scoped(models.CTPhieuNhap.find({ phieu_nhap_id: { $in: purchases.map(row => row._id) }, hang_hoa_id: scope.hang_hoa_id }).sort({ _id: 1 })).lean();
  const plan = buildFifoReplayPlan({ scope, history, classifications, purchases, purchaseLines,
    physicalVariants: physicalVariants.length ? physicalVariants : [{ ten_quy_cach: UNCLASSIFIED, so_luong: inventory?.so_luong || 0 }], physicalTotal: inventory?.so_luong || 0 });
  try {
    const projected = await require('./salesFifo.service').syncScopeReservations({ ...scope, session, read_only: true, sources: plan.sources });
    plan.reservation_projection = projected.map(source => ({ source_key: source.source_key,
      variants: source.variants.map(row => ({ ten_quy_cach: row.ten_quy_cach, so_luong_dang_giu: row.so_luong_dang_giu })) }));
  } catch (error) {
    if (error.code !== 'FIFO_RESERVATION_RECONCILIATION_REQUIRED') throw error;
    plan.safe_to_apply = false; plan.issues.push({ code: error.code, detail: error.message });
  }
  const { digest, ...evidence } = plan;
  plan.digest = createHash('sha256').update(JSON.stringify(evidence)).digest('hex');
  return plan;
}

async function applyFifoHistory(scope, { expectedDigest, session: suppliedSession } = {}) {
  if (suppliedSession) throw new Error('Đối soát FIFO phải tự quản lý transaction để kiểm tra lại toàn bộ bằng chứng.');
  const { mongoose } = require('../models/db.model');
  const { FifoSource, FifoMovement, FifoReservation } = require('../models/fifo.model');
  const { lockStockScope } = require('./kho.service');
  const session = await mongoose.startSession();
  let result;
  try {
    await session.withTransaction(async () => {
      await lockStockScope({ ...scope, session });
      const count = await FifoSource.countDocuments(scope).session(session);
      const movementCount = await FifoMovement.countDocuments(scope).session(session);
      const reservationCount = await FifoReservation.countDocuments(scope).session(session);
      if (count || movementCount || reservationCount) throw new Error('Nguồn FIFO đã tồn tại. Không ghi đè hoặc viết lại phân bổ cũ.');
      const plan = await inspectFifoHistory(scope, { session });
      if (!plan.safe_to_apply) throw Object.assign(new Error('Lịch sử chưa đủ căn cứ hoặc chưa khớp tồn kho; chỉ được xem báo cáo.'), { issues: plan.issues });
      if (!expectedDigest || plan.digest !== expectedDigest) throw new Error('Bằng chứng đã thay đổi. Chạy dry-run lại và dùng digest mới.');
      const sourceIds = new Map();
      for (const source of plan.sources) {
        const [created] = await FifoSource.create([source], { session }); sourceIds.set(source.source_key, created._id);
      }
      for (const movement of plan.movements) await FifoMovement.create([{ ...movement, allocations: movement.allocations.map(allocation => ({
        ...allocation, source_id: sourceIds.get(allocation.source_key)
      })) }], { session });
      // Existing order demand remains authoritative. Its source reservations
      // are initialized under this same stock fence, without another issue.
      await require('./salesFifo.service').syncScopeReservations({ ...scope, session });
      result = { applied: true, digest: plan.digest, source_count: plan.sources.length, movement_count: plan.movements.length, warnings: plan.warnings };
    });
    return result;
  } finally { await session.endSession(); }
}

async function inspectExistingFifo(scope) {
  const { FifoSource, FifoMovement, FifoReservation } = require('../models/fifo.model');
  const [sources, movementCount, reservations] = await Promise.all([
    FifoSource.find(scope).sort({ effective_at: 1, source_key: 1, _id: 1 }).lean(),
    FifoMovement.countDocuments(scope), FifoReservation.find(scope).sort({ owner: 1, line_id: 1 }).lean()
  ]);
  let reconciliation;
  try {
    const state = await require('./fifoSource.service').reconcileScope(scope);
    reconciliation = { reconciled: state.reconciled, differences: state.differences,
      reservation_differences: state.reservation_differences || [], verified: state.verified };
  } catch (error) {
    reconciliation = { reconciled: false, verified: false, issues: [{ code: error.code || 'invalid_ledger', detail: error.message }] };
  }
  return { initialized: Boolean(sources.length || movementCount || reservations.length), source_count: sources.length,
    movement_count: movementCount, reservation_count: reservations.length, ...reconciliation,
    sources: sources.map(source => ({ source_id: ref(source._id), source_key: source.source_key, source_type: source.source_type,
      phieu_nhap_id: ref(source.phieu_nhap_id) || null, ct_phieu_nhap_id: ref(source.ct_phieu_nhap_id) || null,
      effective_at: source.effective_at, verified: source.verified, received: source.received, issued: source.issued, variants: source.variants })),
    reservations: reservations.map(row => ({ owner: row.owner, line_id: row.line_id, ten_quy_cach: row.ten_quy_cach,
      so_luong: row.so_luong, allocations: row.allocations })) };
}

module.exports = { buildFifoReplayPlan, inspectFifoHistory, applyFifoHistory, inspectExistingFifo };
