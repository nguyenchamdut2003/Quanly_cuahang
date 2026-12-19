'use strict';
const { PhieuNhap, NhapVatChua, PhieuTraHangNhap, XuatVatChua } = require('../models/kiot.model');
const Book = require('../models/soQuyNoiBo.model');
const Ledger = require('../models/giaoDichSoQuyNoiBo.model');
const linked = require('./vatChuaLinkedMoney.service');
const internal = require('./giaoDichSoQuyNoiBo.service');
const { acquirePurchaseGroupMutationLock } = require('./purchaseGroup.service');
const { lockStoreForWrite } = require('./warehouseWriteGuard.service');
const ref = x => String(x && x._id || x || '');
const fail = (message, statusCode = 400) => Object.assign(new Error(message), { statusCode });
const valid = x => typeof x === 'string' && /^[0-9a-f]{24}$/i.test(x);
function checkIds(purchaseId, storeId) { if (!valid(purchaseId) || !valid(storeId)) throw fail('Phiếu nhập hoặc cửa hàng không hợp lệ.'); }
function purchaseFilter(purchaseId, storeId) { return { _id: purchaseId, cua_hang_id: storeId }; }
function movementFilter(purchaseId, storeId) { return { cua_hang_id: storeId, source_type: 'phieu_nhap', source_id: purchaseId, trang_thai: 'active', deleted_at: null }; }
function totalValue(doc) {
  let total = 0;
  for (const item of doc?.items || []) {
    const qty = Number(item.so_luong), price = Number(item.don_gia_giao_dich ?? 0);
    if (!Number.isSafeInteger(qty) || qty <= 0 || !Number.isSafeInteger(price) || price < 0) return 0;
    total += qty * price;
    if (!Number.isSafeInteger(total)) return 0;
  }
  return total;
}
function eligibility(purchase, docs, history, cashRows) {
  const no = reason => ({ allowed: false, reason });
  if (purchase.trang_thai !== 'completed' || purchase.trang_thai_du_lieu === 'inactive' || purchase.deleted_at) return no('Chỉ ghi sổ cho phiếu nhập đã hoàn thành, còn hiệu lực.');
  if (purchase.is_merged_purchase || purchase.merged_to_phieu_nhap_id || purchase.merged_at || (purchase.merged_from_phieu_nhap_ids || []).length) return no('Phiếu gộp cũ cần đối soát trước khi ghi sổ.');
  if (docs.length !== 1) return no('Cần đúng một chứng từ nhập vật chứa đang hiệu lực.');
  const doc = docs[0];
  if (doc.che_do_ghi_so === 'noi_bo' || doc.so_quy_noi_bo_id || history.some(row => row.source_type === 'nhap_vat_chua' && ref(row.source_id) === ref(doc._id))) return no('Chứng từ đã ghi sổ nội bộ; xem lịch sử để đối chiếu.');
  if (doc.ghi_nhan_thu_chi || (doc.che_do_ghi_so && doc.che_do_ghi_so !== 'none') || cashRows.length || purchase.vat_chua_config?.vat_chua_ghi_nhan_thu_chi || ['thuc_te','noi_bo'].includes(purchase.vat_chua_config?.vat_chua_che_do_ghi_so)) return no('Chứng từ đã chọn hoặc phát sinh Thu chi. Không ghi thêm nội bộ để tránh trùng.');
  if (totalValue(doc) <= 0) return no('Chứng từ chưa có giá trị vật chứa hợp lệ lớn hơn 0.');
  return { allowed: true, reason: '', total: totalValue(doc) };
}
// Read-only history: reuse active source documents and batch-load missing historical ones.
async function attachHistoryItems(history, docs, purchaseId, storeId) {
  const imports = new Map(docs.map(doc => [ref(doc._id), doc]));
  const missing = [...new Set(history.filter(row => row.source_type === 'nhap_vat_chua' && !imports.has(ref(row.source_id))).map(row => ref(row.source_id)))].filter(valid);
  if (missing.length) {
    const archived = await NhapVatChua.find({ _id: {$in: missing}, cua_hang_id: storeId, source_type: 'phieu_nhap', source_id: purchaseId }).select('_id items').lean();
    for (const doc of archived) imports.set(ref(doc._id), doc);
  }
  // Return entries (when implemented) link to their own export movement, not the import.
  const exportIds = [...new Set(history.filter(row => row.source_type === 'xuat_vat_chua').map(row => ref(row.source_id)))].filter(valid);
  const exports = new Map();
  if (exportIds.length) {
    const movements = await XuatVatChua.find({ _id: {$in: exportIds}, cua_hang_id: storeId }).select('_id items').lean();
    for (const doc of movements) exports.set(ref(doc._id), doc);
  }
  return history.map(row => {
    const doc = (row.source_type === 'nhap_vat_chua' ? imports : row.source_type === 'xuat_vat_chua' ? exports : new Map()).get(ref(row.source_id));
    const items = (doc?.items || []).map(item => {
      const qty = item.so_luong == null ? null : Number(item.so_luong);
      const price = item.don_gia_giao_dich == null ? null : Number(item.don_gia_giao_dich);
      const validQty = Number.isSafeInteger(qty) && qty > 0;
      const validPrice = Number.isSafeInteger(price) && price >= 0;
      const amount = validQty && validPrice && Number.isSafeInteger(qty * price) ? qty * price : null;
      return { ten_vat_chua: item.ten_vat_chua || '', ma_vat_chua: item.ma_vat_chua || '', vat_chua_id: ref(item.vat_chua_id), so_luong: validQty ? qty : null, don_gia_giao_dich: validPrice ? price : null, thanh_tien_giao_dich: amount };
    });
    const complete = items.length > 0 && items.every(item => item.thanh_tien_giao_dich !== null);
    const sum = complete ? items.reduce((total, item) => total + item.thanh_tien_giao_dich, 0) : null;
    const itemsTotal = Number.isSafeInteger(sum) ? sum : null;
    return { ...row, items, items_total: itemsTotal, items_match: itemsTotal === null ? null : itemsTotal === Number(row.gia_tri) };
  });
}
async function context(purchaseId, storeId, readOnly = false) {
  checkIds(purchaseId, storeId);
  const purchase = await PhieuNhap.findOne(purchaseFilter(purchaseId, storeId)).lean();
  if (!purchase) throw fail('Không tìm thấy phiếu nhập.',404);
  const [docs, history] = await Promise.all([
    NhapVatChua.find(movementFilter(purchaseId,storeId)).lean(),
    Ledger.find({ cua_hang_id:storeId, phieu_nhap_id:purchaseId }).select('ma_phieu source_code source_type source_id loai_giao_dich gia_tri trang_thai ngay_giao_dich so_quy_noi_bo_id nguoi_tao_id ghi_chu').populate('so_quy_noi_bo_id','ten_so_quy').populate('nguoi_tao_id','ho_ten username').sort({ngay_giao_dich:-1,_id:-1}).lean()
  ]);
  const cash = docs.length === 1 ? await linked.loadLinkedCash(docs[0], 'nhap', null, true) : [];
  let state = eligibility(purchase,docs,history,cash);
  if (readOnly) state = { allowed:false,reason:'Chế độ tra cứu, không được ghi sổ.' };
  const books = state.allowed ? await Book.find({trang_thai:'active'}).select('ten_so_quy').sort({ten_so_quy:1}).lean() : [];
  return { ...state, books, history: await attachHistoryItems(history, docs, purchaseId, storeId), sourceCode: docs[0]?.ma_nhap_vat_chua || '', total: docs.length === 1 ? totalValue(docs[0]) : 0 };
}
async function record(purchaseId, storeId, bookId, userId, session) {
  checkIds(purchaseId, storeId);
  if (!valid(bookId)) throw fail('Vui lòng chọn sổ nội bộ hợp lệ.');
  if (!session?.inTransaction()) throw fail('Ghi sổ cần transaction.');
  await acquirePurchaseGroupMutationLock(storeId, session);
  await lockStoreForWrite(storeId,session,PhieuNhap.db);
  const purchase = await PhieuNhap.findOne(purchaseFilter(purchaseId,storeId)).session(session).lean();
  if (!purchase) throw fail('Không tìm thấy phiếu nhập.',404);
  const docs = await NhapVatChua.find(movementFilter(purchaseId,storeId)).session(session);
  const history = await Ledger.find({cua_hang_id:storeId, phieu_nhap_id:purchaseId}).session(session).lean();
  const doc = docs[0];
  const cash = docs.length === 1 ? await linked.loadLinkedCash(doc,'nhap',session,true) : [];
  const state = eligibility(purchase,docs,history,cash);
  // Safe replay, but never issue another code or change books.
  const previous = doc && history.find(row=>row.source_type==='nhap_vat_chua' && ref(row.source_id)===ref(doc._id));
  if (!state.allowed) {
    if (purchase.trang_thai==='completed' && purchase.trang_thai_du_lieu!=='inactive' && !purchase.deleted_at && docs.length===1 && previous?.trang_thai==='active' && doc.che_do_ghi_so==='noi_bo' && ref(doc.so_quy_noi_bo_id)===bookId && ref(previous.so_quy_noi_bo_id)===bookId && previous.loai_giao_dich==='tang' && previous.gia_tri===totalValue(doc) && !cash.length && !doc.ghi_nhan_thu_chi) return previous;
    throw fail(state.reason,409);
  }
  // Do not retrospectively book full cost if the movement already has returns.
  await require('./vatChuaIndependentReturn.service').assertSourceUnreturned(doc,'nhap',session);
  const returnedHeaders = await PhieuTraHangNhap.find({cua_hang_id:storeId,phieu_nhap_id:purchaseId,trang_thai:'completed',trang_thai_du_lieu:{$ne:'inactive'},deleted_at:null}).select('_id').session(session).lean();
  if (returnedHeaders.length && await XuatVatChua.exists({cua_hang_id:storeId,source_type:'phieu_tra_hang_nhap',source_id:{$in:returnedHeaders.map(row=>row._id)},trang_thai:'active',deleted_at:null}).session(session)) throw fail('Phiếu đã có xuất trả vật chứa; cần đối soát giá trị trước khi ghi nội bộ.',409);
  await internal.assertActiveBook(bookId,session);
  await linked.lockLinkedSource({storeId,sourceId:purchaseId,sourceType:'phieu_nhap'},session);
  doc.che_do_ghi_so='noi_bo'; doc.so_quy_noi_bo_id=bookId; doc.ghi_nhan_thu_chi=false;
  const entry = await internal.recordPurchaseImport(doc,bookId,userId,session);
  await doc.save({session});
  // Keep edit state and source config in sync; no inventory/purchase recalculation.
  const config = { vat_chua_items:doc.items.map(i=>({vat_chua_id:ref(i.vat_chua_id),so_luong:Number(i.so_luong),don_gia_giao_dich:Number(i.don_gia_giao_dich??0)})), vat_chua_ghi_nhan_thu_chi:false, vat_chua_che_do_ghi_so:'noi_bo',vat_chua_so_quy_noi_bo_id:bookId,vat_chua_thanh_toan:{tien_mat:0,chuyen_khoan:0,tien_tra_khach:0} };
  const updated=await PhieuNhap.updateOne({...purchaseFilter(purchaseId,storeId),trang_thai:'completed',trang_thai_du_lieu:{$ne:'inactive'},deleted_at:null},{$set:{vat_chua_config:config}},{session});
  if (updated.matchedCount!==1) throw fail('Phiếu nhập đã thay đổi, vui lòng tải lại.',409);
  return entry;
}
module.exports = {context,record,eligibility,totalValue};
