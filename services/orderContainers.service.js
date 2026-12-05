'use strict';
const { parsePurchaseContainers, parseLines, lineSignature } = require('./purchaseContainers.service');
const ref = v => String(v && v._id || v || '');
const bad = message => Object.assign(new Error(message), { statusCode: 400 });
const isMulti = data => Object.prototype.hasOwnProperty.call(data || {}, 'vat_chua_items');
function parse(data, options = {}) {
  try { return parsePurchaseContainers(data || {}, {allowInternalBook: options.allowInternalBook === true}); }
  catch (error) { throw bad(error.message); }
}
function linesFromConfig(config) {
  if (!config) return [];
  const p = parse(config);
  return p.isMulti ? p.lines : p.hasItems ? [{ vat_chua_id: ref(p.parsed.vatChuaId), so_luong: p.parsed.qty, don_gia_giao_dich: p.parsed.transactionPrice || 0 }] : [];
}
async function loadCatalogLines(lines, storeId, session, models = require('../models/kiot.model')) {
  if (!lines.length) return [];
  const ids = lines.map(l => l.vat_chua_id);
  const docs = await models.VatChua.find({ _id: { $in: ids }, cua_hang_id: storeId, trang_thai: 'active' }).session(session).lean();
  const byId = new Map(docs.map(d => [ref(d._id), d]));
  if (ids.some(id => !byId.has(id))) throw bad('Có vật chứa không thuộc cửa hàng hoặc đã ngừng sử dụng.');
  return lines.map(line => ({ line, doc: byId.get(line.vat_chua_id) }));
}
async function buildPlan(data, storeId, session, models) {
  if (!isMulti(data)) return undefined;
  const p = parse(data);
  if (p.recognizeCash || p.payment.tien_mat || p.payment.chuyen_khoan) throw bad('Chỉ ghi nhận thu chi vật chứa khi xác nhận giao hàng.');
  const rows = await loadCatalogLines(p.lines, storeId, session, models);
  return rows.length ? { vat_chua_items: rows.map(({line,doc}) => ({...line, ten_vat_chua: doc.ten_vat_chua || ''})) } : undefined;
}
function remainingPlan(config, actual, allDelivered) {
  if (!isMulti(config) || allDelivered) return undefined;
  const used = new Map(actual.map(l => [l.vat_chua_id, l.so_luong]));
  const names = new Map((config.vat_chua_items || []).map(l => [ref(l.vat_chua_id), l.ten_vat_chua]));
  const lines = linesFromConfig(config).map(l => ({...l, so_luong: Math.max(0, l.so_luong - (used.get(l.vat_chua_id) || 0)), ten_vat_chua: names.get(l.vat_chua_id) || ''})).filter(l => l.so_luong > 0);
  return lines.length ? { vat_chua_items: lines } : undefined;
}
function mergePlans(configs) {
  if (!configs.some(isMulti)) return undefined;
  const map = new Map();
  for (const config of configs.filter(Boolean)) {
    const p = parse(config);
    const payment = p.isMulti ? p.payment : p.parsed.payment;
    if ((p.isMulti ? p.recognizeCash : p.parsed.recognizeCash) || payment?.tien_mat || payment?.chuyen_khoan) throw bad('Đơn có thanh toán vật chứa dự kiến; chưa thể gộp an toàn.');
    const names = new Map((config.vat_chua_items || []).map(l => [ref(l.vat_chua_id), l.ten_vat_chua]));
    for (const l of linesFromConfig(config)) {
      const prev = map.get(l.vat_chua_id);
      if (prev && prev.don_gia_giao_dich !== l.don_gia_giao_dich) throw bad('Không thể gộp vật chứa cùng loại có đơn giá khác nhau.');
      map.set(l.vat_chua_id, {...l, so_luong:l.so_luong+(prev?.so_luong || 0), ten_vat_chua: names.get(l.vat_chua_id) || prev?.ten_vat_chua || ''});
    }
  }
  const items = [...map.values()]; parseLines(items);
  return items.length ? { vat_chua_items:items } : undefined;
}
async function exportDelivery(order, invoice, data, session, deps = {}) {
  if (!order?._id) throw bad('Thiếu chứng từ đơn hàng.');
  return exportInvoiceMovement(order, invoice, data, session, deps);
}
async function exportDirectInvoice(invoice, data, session, deps = {}) {
  if (invoice?.don_hang_id) throw bad('Hóa đơn từ đơn hàng phải xuất vật chứa khi xác nhận giao.');
  return exportInvoiceMovement(null, invoice, data, session, deps);
}
function matchesInvoiceMovement(movement, parsed) {
  return !!movement && lineSignature(movement.items) === lineSignature(parsed.lines)
    && Boolean(movement.ghi_nhan_thu_chi) === Boolean(parsed.recognizeCash)
    && (movement.che_do_ghi_so || (movement.ghi_nhan_thu_chi ? 'thuc_te' : 'none')) === parsed.mode
    && ref(movement.so_quy_noi_bo_id) === ref(parsed.bookId);
}
async function exportInvoiceMovement(order, invoice, data, session, deps = {}) {
  if (!session || !invoice?._id || !(order || invoice).cua_hang_id) throw bad('Thiếu transaction hoặc chứng từ giao hàng.');
  if (['draft', 'cancelled'].includes(invoice.trang_thai)) throw bad('Hóa đơn chưa đủ điều kiện xuất vật chứa.');
  const p = parse(data, {allowInternalBook: !!order});
  if (!p.isMulti) throw bad('Thiếu danh sách vật chứa.');
  if (!p.hasItems) return null;
  const models = deps.models || require('../models/kiot.model');
  const linked = deps.linked || require('./vatChuaLinkedMoney.service');
  const imports = deps.imports || require('./vatChuaImport.service');
  const storeId = ref((order || invoice).cua_hang_id), sourceId = ref(invoice._id);
  const customerId = (order || invoice).khach_hang_id;
  const options = { storeId, sourceType:'hoa_don', sourceId, relatedOrderId:order?._id, relatedInvoiceId:invoice._id, operationKey:data.vat_chua_operation_key, recognizeCash:p.recognizeCash, linkedPayment:p.payment, userId:data.nguoi_tao_id };
  await linked.lockLinkedSource(options,session);
  const key = linked.operationKey(options);
  const existing = await models.XuatVatChua.findOne({cua_hang_id:storeId,trang_thai:'active',deleted_at:null,$or:[{operation_key:key},{hoa_don_id:sourceId},{source_type:'hoa_don',source_id:sourceId}]}).session(session).lean();
  if (existing) throw bad('Lần giao vật chứa này đã được ghi nhận. Vui lòng tải lại đơn hàng.');
  const rows = await loadCatalogLines(p.lines,storeId,session,models);
  for (const {line,doc} of rows) if (Number(doc.so_luong_ton || 0) < line.so_luong) throw bad('Tồn vật chứa không đủ: ' + (doc.ten_vat_chua || line.vat_chua_id));
  if (p.recognizeCash) await linked.validateLinkedPayment(p.payment,storeId,'thu',p.total,session);
  const internal = p.mode === 'noi_bo' ? (deps.internal || require('./giaoDichSoQuyNoiBo.service')) : null;
  if (internal) await internal.assertActiveBook(p.bookId, session);
  const costs = await imports.loadAverageCostByVatChuaIds(storeId,p.lines.map(l=>l.vat_chua_id),session);
  const items = rows.map(({line,doc})=>{ const cost=Math.max(0,Number(costs[line.vat_chua_id]||0)); return {...line,ma_vat_chua:doc.ma_vat_chua||'',ten_vat_chua:doc.ten_vat_chua||'',gia_von:cost,thanh_tien:Math.round(cost*line.so_luong),thanh_tien_giao_dich:line.so_luong*line.don_gia_giao_dich}; });
  const totalCost=items.reduce((sum,l)=>sum+l.thanh_tien,0);
  if (!Number.isSafeInteger(totalCost)) throw bad('Tổng giá vốn vật chứa vượt giới hạn.');
  // Conditional updates, all inside the same transaction as the invoice.
  for (const item of [...items].sort((a,b)=>a.vat_chua_id.localeCompare(b.vat_chua_id))) {
    const updated=await models.VatChua.updateOne({_id:item.vat_chua_id,cua_hang_id:storeId,trang_thai:'active',so_luong_ton:{$gte:item.so_luong}},{$inc:{so_luong_ton:-item.so_luong}},{session});
    if (Number(updated.modifiedCount)!==1) throw bad('Không đủ tồn vật chứa hoặc vật chứa đã ngừng sử dụng.');
  }
  const makeCode=deps.makeCode || require('./vatChuaExport.service').makeXuatVatChuaCode;
  const [doc]=await models.XuatVatChua.create([{ma_xuat_vat_chua:await makeCode(storeId,session,options.sourceType),cua_hang_id:storeId,source_type:'hoa_don',source_id:invoice._id,source_code:invoice.ma_hoa_don,operation_key:key,...(order ? {don_hang_id:order._id} : {}),hoa_don_id:invoice._id,loai_xuat:'hoa_don',doi_tuong_type:customerId?'khach_hang':'none',doi_tuong_id:customerId||undefined,doi_tuong_ten:data.khach_hang_ten||'',ghi_nhan_thu_chi:p.recognizeCash,che_do_ghi_so:p.mode,so_quy_noi_bo_id:p.bookId || undefined,items,tong_so_luong:p.quantity,tong_tien:totalCost,trang_thai:'active',ghi_chu:order ? 'Xuất vật chứa khi giao đơn '+(order.ma_don_hang||'') : 'Xuất vật chứa khi tạo hóa đơn '+(invoice.ma_hoa_don||'')}],{session});
  if (internal) await internal.recordSalesDelivery(doc,p.bookId,options.userId,session);
  else await linked.createLinkedContainerReceipt(doc,'xuat',options,session);
  return doc;
}
module.exports={isMulti,parse,linesFromConfig,buildPlan,remainingPlan,mergePlans,exportDelivery,exportDirectInvoice,matchesInvoiceMovement};
