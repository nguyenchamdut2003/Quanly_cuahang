'use strict';
const internalLedger = require('./giaoDichSoQuyNoiBo.service');

// The purchase endpoint is the only caller which accepts the array contract in this phase.
const own = (value, key) => Object.prototype.hasOwnProperty.call(value || {}, key);
const ref = value => String(value && value._id || value || '').trim();
const hasArray = data => own(data, 'vat_chua_items');
const MAX_LINES = 50;
function integer(value, label, allowZero = false) {
  const raw = typeof value === 'number' ? String(value) : String(value ?? '').trim();
  if (!/^\d+$/.test(raw)) throw new Error(label + ' không hợp lệ.');
  const n = Number(raw);
  if (!Number.isSafeInteger(n) || n < (allowZero ? 0 : 1)) throw new Error(label + ' không hợp lệ.');
  return n;
}
function parseLines(value, options = {}) {
  if (typeof value === 'string') {
    try { value = JSON.parse(value); } catch (_) { throw new Error('Danh sách vật chứa không hợp lệ.'); }
  }
  if (!Array.isArray(value) || value.length > MAX_LINES) throw new Error('Danh sách vật chứa không hợp lệ (tối đa 50 dòng).');
  const seen = new Set();
  let total = 0, quantity = 0;
  const lines = value.map(line => {
    if (!line || typeof line !== 'object' || Array.isArray(line)) throw new Error('Dòng vật chứa không hợp lệ.');
    const id = ref(line.vat_chua_id).toLowerCase();
    if (!/^[a-f0-9]{24}$/.test(id)) throw new Error('Vui lòng chọn vật chứa hợp lệ.');
    const qty = integer(line.so_luong, 'Số lượng vật chứa');
    const price = integer(line.don_gia_giao_dich ?? 0, 'Đơn giá vật chứa', true);
    const key = options.allowDifferentPrices ? id + ':' + price : id;
    if (seen.has(key)) throw new Error(options.allowDifferentPrices ? 'Vật chứa cùng đơn giá chỉ được chọn một lần; hãy cộng số lượng.' : 'Mỗi loại vật chứa chỉ được chọn một lần.');
    seen.add(key);
    total += qty * price; quantity += qty;
    if (!Number.isSafeInteger(total) || !Number.isSafeInteger(quantity)) throw new Error('Tổng số lượng hoặc thành tiền vật chứa vượt giới hạn.');
    return { vat_chua_id: id, so_luong: qty, don_gia_giao_dich: price };
  });
  return { lines, total, quantity };
}
function parsePurchaseContainers(data = {}, options = {}) {
  if (!options.allowInternalBook && (own(data, 'vat_chua_che_do_ghi_so') || own(data, 'vat_chua_so_quy_noi_bo_id'))) throw new Error('Chế độ ghi sổ mới chỉ áp dụng cho nhập hàng và trả hàng nhập.');
  if (!hasArray(data)) {
    if (own(data, 'vat_chua_che_do_ghi_so') || ref(data.vat_chua_so_quy_noi_bo_id)) throw new Error('Chế độ ghi sổ mới yêu cầu danh sách vật chứa.');
    const legacy = require('./vatChuaImport.service');
    const parsed = legacy.parseVatChuaImportInput(data);
    if (options.validate !== false) legacy.assertVatChuaImportInput(parsed);
    return { isMulti: false, hasItems: !!parsed.vatChuaId, config: legacy.vatChuaConfigFromParsed(parsed), parsed };
  }
  // A single contract is accepted: old scalar fields must not compete with array fields.
  if (ref(data.vat_chua_id) || Number(data.vat_chua_so_luong || 0) || Number(data.vat_chua_don_gia_giao_dich || 0)) {
    throw new Error('Không gửi đồng thời vật chứa dạng cũ và danh sách vật chứa.');
  }
  const { lines, total, quantity } = parseLines(data.vat_chua_items, options);
  // Existing cash validation applies to the document total, not to each line.
  const parsed = require('./vatChuaLinkedMoney.service').parseLinkedMoney({ ...data, vat_chua_don_gia_giao_dich: total }, 1);
  if (!parsed.recognizeCash && (parsed.payment.tien_mat || parsed.payment.chuyen_khoan)) {
    throw new Error('Bật Ghi vào Thu chi nếu có thanh toán vật chứa.');
  }
  const explicit = own(data, 'vat_chua_che_do_ghi_so');
  const mode = explicit ? data.vat_chua_che_do_ghi_so : (parsed.recognizeCash ? 'thuc_te' : 'none');
  const bookId = ref(data.vat_chua_so_quy_noi_bo_id).toLowerCase();
  if (!['none', 'thuc_te', 'noi_bo'].includes(mode)) throw new Error('Chế độ ghi sổ vật chứa không hợp lệ.');
  if (explicit && parsed.recognizeCash !== (mode === 'thuc_te')) throw new Error('Chế độ ghi sổ và thông tin Thu chi không khớp.');
  if (mode === 'noi_bo') {
    if (!lines.length || total <= 0 || !/^[a-f0-9]{24}$/.test(bookId)) throw new Error('Vui lòng chọn sổ nội bộ và nhập giá trị vật chứa lớn hơn 0.');
  } else if (bookId) throw new Error('Không gửi sổ nội bộ cho chế độ ghi sổ khác.');
  if (explicit && mode !== 'thuc_te' && (parsed.payment.so_quy_tien_mat_id || parsed.payment.so_quy_chuyen_khoan_id)) throw new Error('Không gửi sổ tiền thực tế khi không ghi Thu chi.');
  const config = lines.length ? { vat_chua_items: lines, vat_chua_ghi_nhan_thu_chi: parsed.recognizeCash,
    vat_chua_thanh_toan: parsed.payment, ...(explicit ? { vat_chua_che_do_ghi_so: mode } : {}),
    ...(mode === 'noi_bo' ? { vat_chua_so_quy_noi_bo_id: bookId } : {}) } : undefined;
  return { isMulti: true, hasItems: lines.length > 0, lines, total, quantity, config,
    recognizeCash: parsed.recognizeCash, payment: parsed.payment, mode, bookId };
}
function lineSignature(lines) {
  return JSON.stringify((lines || []).map(line => [ref(line.vat_chua_id).toLowerCase(), Number(line.so_luong || 0), Number(line.don_gia_giao_dich || 0)])
    .sort((a,b) => a[0].localeCompare(b[0]) || a[2] - b[2] || a[1] - b[1]));
}
function quantityDeltas(oldLines, nextLines) {
  const map = new Map();
  for (const [lines, sign] of [[oldLines, -1], [nextLines, 1]]) for (const line of lines || []) {
    const key = ref(line.vat_chua_id);
    map.set(key, (map.get(key) || 0) + sign * Number(line.so_luong || 0));
  }
  return [...map].filter(([,delta]) => delta !== 0).sort((a,b) => a[0].localeCompare(b[0]));
}
async function syncPurchaseContainers(purchase, data, session) {
  const { VatChua, NhapVatChua, NhaCungCap } = require('../models/kiot.model');
  const linked = require('./vatChuaLinkedMoney.service');
  if (!session) return linked.inTransaction(null, activeSession => syncPurchaseContainers(purchase, data, activeSession));
  if (!purchase || !purchase._id || !purchase.cua_hang_id || purchase.trang_thai !== 'completed') return null;
  const parsed = parsePurchaseContainers(data, { allowInternalBook: true });
  if (!parsed.isMulti) throw new Error('Thiếu danh sách vật chứa.');
  const storeId = ref(purchase.cua_hang_id), sourceId = ref(purchase._id), partyId = ref(purchase.nha_cung_cap_id);
  const options = { storeId, sourceId, sourceType: 'phieu_nhap', recognizeCash: parsed.recognizeCash,
    linkedPayment: parsed.payment, userId: data.nguoi_tao_id || data.user_id };
  await linked.lockLinkedSource(options, session);
  const docs = await NhapVatChua.find({ cua_hang_id: storeId, source_type: 'phieu_nhap', source_id: sourceId,
    trang_thai: 'active', deleted_at: null }).session(session);
  if (docs.length > 1) throw new Error('Phiếu nhập có nhiều chứng từ vật chứa cũ; cần đối soát trước khi sửa.');
  const existing = docs[0];
  const existingMode = existing && (existing.che_do_ghi_so || (existing.ghi_nhan_thu_chi ? 'thuc_te' : 'none'));
  const changed = !existing || existingMode !== parsed.mode || ref(existing.so_quy_noi_bo_id) !== parsed.bookId || lineSignature(existing.items) !== lineSignature(parsed.lines)
    || Boolean(existing.ghi_nhan_thu_chi) !== parsed.recognizeCash || ref(existing.doi_tuong_id) !== partyId;
  if (existingMode === 'noi_bo' && changed) throw new Error('Vật chứa đã ghi sổ nội bộ. Không thể sửa trực tiếp; cần hủy phiếu theo nghiệp vụ hiện có.');
  if (!parsed.hasItems) {
    if (existing) await require('./vatChuaImport.service').cancelNhapVatChuaBySource(storeId, 'phieu_nhap', sourceId, session);
    return null;
  }
  if (existing && changed) await linked.assertLinkedCashCanChange(existing, 'nhap', session);
  if (existing && !changed) {
    if (parsed.mode === 'noi_bo') {
      await internalLedger.recordPurchaseImport(existing, parsed.bookId, options.userId, session);
      return existing;
    }
    const cash = await linked.loadLinkedCash(existing, 'nhap', session, true);
    if (cash.length && !(parsed.payment.tien_mat + parsed.payment.chuyen_khoan)) throw new Error('Vật chứa đã phát sinh Thu chi. Không được thay đổi khoản thanh toán đã ghi nhận.');
    await linked.createLinkedContainerReceipt(existing, 'nhap', options, session);
    return existing;
  }
  // Validate all rows before the first inventory write. A missing/foreign/inactive id aborts the transaction.
  const ids = parsed.lines.map(line => line.vat_chua_id);
  const containers = await VatChua.find({ _id: { $in: ids }, cua_hang_id: storeId, trang_thai: 'active' }).session(session).lean();
  const byId = new Map(containers.map(row => [ref(row._id), row]));
  if (byId.size !== ids.length) throw new Error('Có vật chứa không thuộc cửa hàng hoặc đã ngừng sử dụng.');
  const items = parsed.lines.map(line => ({ ...line, ma_vat_chua: byId.get(line.vat_chua_id).ma_vat_chua || '',
    ten_vat_chua: byId.get(line.vat_chua_id).ten_vat_chua || '', gia_von: 0, thanh_tien: 0,
    thanh_tien_giao_dich: line.so_luong * line.don_gia_giao_dich }));
  if (parsed.recognizeCash) await linked.validateLinkedPayment(parsed.payment, storeId, 'chi', parsed.total, session);
  let partyName = '';
  if (partyId) {
    const supplier = await NhaCungCap.findById(partyId).select('ten_ncc').session(session).lean();
    partyName = supplier && supplier.ten_ncc || '';
  }
  const values = { cua_hang_id: storeId, source_type: 'phieu_nhap', source_id: sourceId, source_code: purchase.ma_phieu_nhap || '',
    loai_nhap: 'kem_phieu_nhap_hang', doi_tuong_type: partyId ? 'nha_cung_cap' : 'none', doi_tuong_id: partyId || undefined,
    doi_tuong_ten: partyName, operation_key: linked.operationKey(options), ghi_nhan_thu_chi: parsed.recognizeCash,
    che_do_ghi_so: parsed.mode, so_quy_noi_bo_id: parsed.bookId || undefined,
    items, tong_so_luong: parsed.quantity, tong_tien: 0, ghi_chu: 'Nhập kèm phiếu nhập ' + (purchase.ma_phieu_nhap || ''), trang_thai: 'active' };
  const deltas = quantityDeltas(existing && existing.items, items);
  for (const [id, delta] of deltas) {
    const result = await VatChua.updateOne({ _id: id, cua_hang_id: storeId,
      ...(delta < 0 ? { so_luong_ton: { $gte: -delta } } : { trang_thai: 'active' }) }, { $inc: { so_luong_ton: delta } }, { session });
    if (!result || Number(result.modifiedCount || 0) !== 1) throw new Error('Tồn vật chứa không đủ hoặc vật chứa không còn hợp lệ để điều chỉnh.');
  }
  let doc;
  if (existing) { Object.assign(existing, values); await existing.save({ session }); doc = existing; }
  else {
    const code = await require('./vatChuaImport.service').makeNhapVatChuaCode(storeId, session, 'phieu_nhap');
    [doc] = await NhapVatChua.create([{ ...values, ma_nhap_vat_chua: code }], { session });
  }
  if (parsed.mode === 'noi_bo') await internalLedger.recordPurchaseImport(doc, parsed.bookId, options.userId, session);
  else await linked.createLinkedContainerReceipt(doc, 'nhap', options, session);
  return doc;
}
module.exports = { hasArray, parseLines, parsePurchaseContainers, lineSignature, quantityDeltas, syncPurchaseContainers };
