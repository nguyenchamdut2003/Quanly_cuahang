'use strict';

const { parsePurchaseContainers, lineSignature } = require('./purchaseContainers.service');
const ref = value => String(value && value._id || value || '');

// Normalize new THNs once, before the draft and replay checks. Clients never
// specify movement IDs or allocation quantities. Older saved drafts keep their
// original (unmarked) config and their historical completion path.
function parseReturnContainers(body) {
  const parsed = parsePurchaseContainers(body, { validate: body.submitMode === 'completed', allowInternalBook: true });
  if (!parsed.hasItems) return parsed;
  const flag = body.tu_dong_phan_bo;
  if (![undefined, false, true, 'false', 'true', '0', '1', 'on', 0, 1].includes(flag)) {
    throw new Error('Lựa chọn phân bổ vật chứa không hợp lệ.');
  }
  const auto = [true, 'true', '1', 'on', 1].includes(flag);
  if (auto && !/^[a-f\d]{24}$/i.test(ref(body.phieu_nhap_id))) {
    throw new Error('Vui lòng chọn phiếu nhập gốc để phân bổ vật chứa.');
  }
  if (!parsed.isMulti) {
    const line = parsed.parsed;
    const multi = parsePurchaseContainers({ vat_chua_items: [{ vat_chua_id: line.vatChuaId,
      so_luong: line.qty, don_gia_giao_dich: line.transactionPrice }],
      vat_chua_ghi_nhan_thu_chi: line.recognizeCash, vat_chua_thanh_toan: line.payment }, { allowInternalBook: true });
    multi.config.tu_dong_phan_bo = auto;
    return multi;
  }
  parsed.config.tu_dong_phan_bo = auto;
  return parsed;
}

// Use the same reconciliation for the create form, independent returns and
// completion. A balance is scoped to one actual receipt, not all stock of the NCC.
async function purchaseBalances(storeId, purchaseId, models, session, ticket) {
  const purchase = await models.PhieuNhap.findOne({
    _id: purchaseId, cua_hang_id: storeId, trang_thai: 'completed',
    trang_thai_du_lieu: { $ne: 'inactive' }, deleted_at: null
  }).select('nha_cung_cap_id ma_phieu_nhap kho_id').session(session || null).lean();
  const partyId = ref(purchase?.nha_cung_cap_id);
  if (ticket && (!partyId || partyId !== ref(ticket.nha_cung_cap_id)
      || (purchase.kho_id && ref(purchase.kho_id) !== ref(ticket.kho_id)))) {
    throw new Error('Phiếu nhập gốc không còn hợp lệ hoặc không khớp nhà cung cấp, kho trả.');
  }
  if (!partyId) return [];
  const { rows } = await require('./vatChuaIndependentReturn.service').loadBalances({
    direction: 'supplier', storeId, partyId, purchaseId
  }, session);
  return rows.filter(row => row.source_type === 'phieu_nhap' && row.source_id === purchaseId)
    .map(row => ({ ...row, source_code: purchase.ma_phieu_nhap || row.source_code,
      kho_id: row.kho_id || ref(purchase.kho_id) }));
}

async function allocateToPurchase(ticket, lines, session, models) {
  const storeId = ref(ticket.cua_hang_id), purchaseId = ref(ticket.phieu_nhap_id);
  if (!purchaseId || ticket.phieu_tra_tong_hop_id) throw new Error('Cần một phiếu nhập gốc để phân bổ vật chứa.');
  const rows = await purchaseBalances(storeId, purchaseId, models, session, ticket);
  const allocations = [];
  const requested = new Map(lines.map(line => [line.vat_chua_id, line.so_luong]));
  for (const row of rows.sort((a,b) => a.movement_id.localeCompare(b.movement_id))) {
    const left = requested.get(row.vat_chua_id);
    if (!left) continue;
    if (!row.reconciled || (row.kho_id && row.kho_id !== ref(ticket.kho_id))) {
      throw new Error('Chưa thể đối chiếu ' + row.ten_vat_chua + ' với phiếu nhập gốc. Kiểm tra lại hoặc bỏ chọn tự động phân bổ.');
    }
    const qty = Math.min(left, row.remaining);
    if (!qty) continue;
    allocations.push({ movement_id: row.movement_id, vat_chua_id: row.vat_chua_id, so_luong: qty,
      source_type: 'phieu_nhap', source_id: purchaseId, source_code: row.source_code, kho_id: row.kho_id || undefined });
    requested.set(row.vat_chua_id, left - qty);
  }
  // Same write fence as independent returns. If a concurrent return consumed
  // this balance, Mongo retries the transaction with a fresh snapshot.
  for (const id of new Set(allocations.map(a => a.movement_id))) {
    const result = await models.NhapVatChua.updateOne({ _id: id, cua_hang_id: storeId,
      source_type: 'phieu_nhap', source_id: purchaseId, doi_tuong_type: 'nha_cung_cap',
      doi_tuong_id: ticket.nha_cung_cap_id, trang_thai: 'active', deleted_at: null,
      trang_thai_du_lieu: { $ne: 'inactive' } }, { $inc: { return_revision: 1 } }, { session });
    if (result.matchedCount !== 1) throw new Error('Phiếu nhập vật chứa đã thay đổi. Vui lòng tải lại.');
  }
  return allocations;
}

// One export per completed THN. Only the allocation is capped by the PN.
// Stock, cash and internal ledger always use the full physical quantities.
async function exportPurchaseReturnContainers(returnDoc, data, session, deps = {}) {
  const parsed = parsePurchaseContainers(data, { allowInternalBook: true });
  if (!parsed.isMulti) throw new Error('Thiếu danh sách vật chứa trả nhập.');
  if (!parsed.hasItems) return null;
  const models = deps.models || require('../models/kiot.model');
  const linked = deps.linked || require('./vatChuaLinkedMoney.service');
  const internal = deps.internal || require('./giaoDichSoQuyNoiBo.service');
  if (!session) return linked.inTransaction(null, active => exportPurchaseReturnContainers(returnDoc, data, active, deps));
  if (!returnDoc?._id || returnDoc.trang_thai !== 'completed') return null;
  const imports = deps.imports || require('./vatChuaImport.service');
  const makeCode = deps.makeCode || require('./vatChuaExport.service').makeXuatVatChuaCode;
  const auto = returnDoc.vat_chua_config?.tu_dong_phan_bo ?? data.tu_dong_phan_bo;
  const storeId = ref(returnDoc.cua_hang_id), sourceId = ref(returnDoc._id), partyId = ref(returnDoc.nha_cung_cap_id);
  const options = { storeId, sourceId, sourceType: 'phieu_tra_hang_nhap', doiTuongId: partyId,
    recognizeCash: parsed.recognizeCash, linkedPayment: parsed.payment, userId: data.nguoi_tao_id || data.user_id };
  await linked.lockLinkedSource(options, session);
  const docs = await models.XuatVatChua.find({ cua_hang_id: storeId, source_type: options.sourceType,
    source_id: sourceId, trang_thai: 'active', deleted_at: null }).session(session);
  if (docs.length) {
    const existing = docs[0];
    if (docs.length !== 1 || existing.tu_dong_phan_bo !== auto || lineSignature(existing.items) !== lineSignature(parsed.lines)
      || (existing.che_do_ghi_so || (existing.ghi_nhan_thu_chi ? 'thuc_te' : 'none')) !== parsed.mode
      || ref(existing.so_quy_noi_bo_id) !== parsed.bookId
      || Boolean(existing.ghi_nhan_thu_chi) !== parsed.recognizeCash || ref(existing.doi_tuong_id) !== partyId) {
      throw new Error('Phiếu trả nhập đã xuất vật chứa với dữ liệu khác.');
    }
    if (parsed.mode === 'noi_bo') {
      await internal.recordPurchaseReturn(existing, parsed.bookId, options.userId, returnDoc.phieu_nhap_id, session);
      return existing;
    }
    const cash = await linked.loadLinkedCash(existing, 'xuat', session, true);
    if (cash.length && !(parsed.payment.tien_mat + parsed.payment.chuyen_khoan)) throw new Error('Vật chứa đã phát sinh Thu chi.');
    await linked.createLinkedContainerReceipt(existing, 'xuat', options, session);
    return existing;
  }
  const ids = parsed.lines.map(line => line.vat_chua_id);
  const catalog = await models.VatChua.find({ _id: { $in: ids }, cua_hang_id: storeId, trang_thai: 'active' }).session(session).lean();
  const byId = new Map(catalog.map(row => [ref(row._id), row]));
  for (const line of parsed.lines) {
    const row = byId.get(line.vat_chua_id);
    if (!row) throw new Error('Có vật chứa không thuộc cửa hàng hoặc đã ngừng sử dụng.');
    if (Number(row.so_luong_ton || 0) < line.so_luong) throw new Error('Tồn vật chứa không đủ: ' + (row.ten_vat_chua || line.vat_chua_id));
  }
  if (parsed.recognizeCash) await linked.validateLinkedPayment(parsed.payment, storeId, 'thu', parsed.total, session);
  const allocationFields = typeof auto === 'boolean' ? {
    tu_dong_phan_bo: auto,
    return_allocations: auto ? await allocateToPurchase(returnDoc, parsed.lines, session, models) : []
  } : {};
  const costs = await imports.loadAverageCostByVatChuaIds(storeId, ids, session);
  const items = parsed.lines.map(line => {
    const row = byId.get(line.vat_chua_id), cost = Math.max(0, Number(costs[line.vat_chua_id] || 0));
    return { ...line, ma_vat_chua: row.ma_vat_chua || '', ten_vat_chua: row.ten_vat_chua || '',
      gia_von: cost, thanh_tien: Math.round(cost * line.so_luong), thanh_tien_giao_dich: line.so_luong * line.don_gia_giao_dich };
  });
  const totalCost = items.reduce((sum, line) => sum + line.thanh_tien, 0);
  if (!Number.isSafeInteger(totalCost)) throw new Error('Tổng giá vốn vật chứa vượt giới hạn.');
  for (const line of [...items].sort((a, b) => a.vat_chua_id.localeCompare(b.vat_chua_id))) {
    const updated = await models.VatChua.updateOne({ _id: line.vat_chua_id, cua_hang_id: storeId, trang_thai: 'active',
      so_luong_ton: { $gte: line.so_luong } }, { $inc: { so_luong_ton: -line.so_luong } }, { session });
    if (Number(updated.modifiedCount) !== 1) throw new Error('Không đủ tồn vật chứa hoặc vật chứa đã ngừng sử dụng.');
  }
  let supplierName = String(data.doi_tuong_ten || data.nha_cung_cap_ten || '').trim();
  if (partyId && !supplierName) {
    const supplier = await models.NhaCungCap.findOne({ _id: partyId, cua_hang_id: storeId }).select('ten_ncc').session(session).lean();
    supplierName = supplier?.ten_ncc || '';
  }
  const code = returnDoc.ma_phieu_tra_nhap || '';
  const [doc] = await models.XuatVatChua.create([{ cua_hang_id: storeId, ma_xuat_vat_chua: await makeCode(storeId, session, options.sourceType),
    ...allocationFields, source_type: options.sourceType, source_id: sourceId, source_code: code, operation_key: linked.operationKey(options),
    loai_xuat: 'tra_hang_nhap', doi_tuong_type: partyId ? 'nha_cung_cap' : 'none', doi_tuong_id: partyId || undefined,
    doi_tuong_ten: supplierName, ghi_nhan_thu_chi: parsed.recognizeCash,
    che_do_ghi_so: parsed.mode, so_quy_noi_bo_id: parsed.bookId || undefined, items, tong_so_luong: parsed.quantity,
    tong_tien: totalCost,
    trang_thai: 'active', ghi_chu: 'Xuất vật chứa khi trả hàng nhập ' + code }], { session });
  if (parsed.mode === 'noi_bo') await internal.recordPurchaseReturn(doc, parsed.bookId, options.userId, returnDoc.phieu_nhap_id, session);
  else await linked.createLinkedContainerReceipt(doc, 'xuat', options, session);
  return doc;
}

function returnContainerLines(parsed) {
  return parsed.isMulti ? parsed.lines : parsed.hasItems ? [{
    vat_chua_id: parsed.parsed.vatChuaId, so_luong: parsed.parsed.qty
  }] : [];
}

async function assertReturnContainerAvailability(storeId, configs, session, deps = {}) {
  const models = deps.models || require('../models/kiot.model');
  const linked = deps.linked || require('./vatChuaLinkedMoney.service');
  const totals = new Map();
  const internal = deps.internal || require('./giaoDichSoQuyNoiBo.service');
  const parsedConfigs = configs.filter(Boolean).map(config => parsePurchaseContainers(config, { allowInternalBook: true }));
  for (const parsed of parsedConfigs) for (const line of returnContainerLines(parsed)) {
    const id = ref(line.vat_chua_id);
    const qty = (totals.get(id) || 0) + line.so_luong;
    if (!Number.isSafeInteger(qty) || qty <= 0) throw new Error('Tổng số lượng vật chứa không hợp lệ.');
    totals.set(id, qty);
  }
  if (!totals.size) return;
  const rows = await models.VatChua.find({ _id: { $in: [...totals.keys()] }, cua_hang_id: storeId,
    trang_thai: 'active' }).select('ten_vat_chua so_luong_ton').session(session || null).lean();
  const map = new Map(rows.map(row => [ref(row._id), row]));
  for (const [id, qty] of totals) {
    const row = map.get(id);
    if (!row) throw new Error('Vật chứa không hợp lệ hoặc đã ngừng sử dụng.');
    const ton = Math.max(0, Number(row.so_luong_ton || 0));
    if (ton < qty) throw new Error('Tồn vật chứa không đủ: ' + row.ten_vat_chua + ' (còn ' + ton + ', cần ' + qty + ')');
  }
  const books = new Set(parsedConfigs.filter(p => p.mode === 'noi_bo').map(p => p.bookId));
  for (const id of books) await internal.assertActiveBook(id, session || null);
  for (const parsed of parsedConfigs) {
    const cash = parsed.isMulti ? parsed : parsed.parsed;
    if (parsed.hasItems && cash.recognizeCash) await linked.validateLinkedPayment(cash.payment, storeId, 'thu',
      parsed.isMulti ? parsed.total : cash.transactionTotal, session);
  }
}

async function loadReturnContainerContext(storeId, purchaseIds, deps = {}) {
  const models = deps.models || require('../models/kiot.model');
  const ids = [...new Set(purchaseIds.filter(Boolean).map(ref))];
  const stock = await models.VatChua.find({ cua_hang_id: storeId, trang_thai: 'active' })
    .select('ten_vat_chua so_luong_ton').lean();
  const sources = {};
  for (const id of ids) {
    const byType = new Map();
    for (const row of await purchaseBalances(storeId, id, models)) {
      const key = row.vat_chua_id;
      const sum = byType.get(key) || { vat_chua_id: key, da_nhap: 0, da_tra: 0, can_doi_chieu: false };
      sum.da_nhap += row.original;
      sum.da_tra += row.returned;
      if (!row.reconciled) sum.can_doi_chieu = true;
      byType.set(key, sum);
    }
    sources[id] = [...byType.values()];
  }
  return { stock, sources };
}

module.exports = { parseReturnContainers, exportPurchaseReturnContainers, assertReturnContainerAvailability, loadReturnContainerContext };
