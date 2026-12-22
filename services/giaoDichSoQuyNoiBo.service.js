'use strict';
const Book = require('../models/soQuyNoiBo.model');
const Ledger = require('../models/giaoDichSoQuyNoiBo.model');
const {nextCode} = require('./internalLedgerCode.service');
const ref = value => String(value && value._id || value || '').trim();
const scope = doc => ({ cua_hang_id: doc.cua_hang_id, source_type: 'nhap_vat_chua', source_id: doc._id });
function requireSession(session) {
  if (!session || !session.inTransaction()) throw new Error('Ghi sổ nội bộ cần transaction đang hoạt động.');
}
async function assertActiveBook(id, session) {
  if (!await Book.exists({ _id: id, trang_thai: 'active' }).session(session)) throw new Error('Sổ nội bộ không tồn tại hoặc đã ngừng sử dụng.');
}
async function recordPurchaseImport(doc, bookId, userId, session) {
  requireSession(session);
  if (doc.source_type !== 'phieu_nhap' || doc.trang_thai !== 'active' || doc.ghi_nhan_thu_chi || doc.che_do_ghi_so !== 'noi_bo' || ref(doc.so_quy_noi_bo_id) !== ref(bookId)) throw new Error('Chứng từ nhập vật chứa không hợp lệ để ghi sổ nội bộ.');
  const total = (doc.items || []).reduce((sum, line) => sum + Number(line.so_luong) * Number(line.don_gia_giao_dich), 0);
  if (!Number.isSafeInteger(total) || total <= 0) throw new Error('Giá trị ghi sổ nội bộ không hợp lệ.');
  await Ledger.init();
  const previous = await Ledger.findOne(scope(doc)).session(session).lean();
  if (previous) {
    if (previous.trang_thai !== 'active' || previous.loai_giao_dich !== 'tang' || previous.gia_tri !== total || ref(previous.so_quy_noi_bo_id) !== ref(bookId)) throw new Error('Giao dịch nội bộ đã ghi nhận khác dữ liệu yêu cầu.');
    return previous;
  }
  // Write fence: a concurrent catalogue deactivation must conflict or happen after commit.
  const book = await Book.findOneAndUpdate({ _id: bookId, trang_thai: 'active' }, { $inc: { __v: 1 } }, { session, returnDocument: 'after' }).select('_id');
  if (!book) throw new Error('Sổ nội bộ không tồn tại hoặc đã ngừng sử dụng.');
  const ma_phieu = await nextCode('tang', session);
  const [entry] = await Ledger.create([{ ...scope(doc), ma_phieu, so_quy_noi_bo_id: bookId, loai_giao_dich: 'tang', gia_tri: total,
    source_code: doc.ma_nhap_vat_chua, phieu_nhap_id: doc.source_id,
    nha_cung_cap_id: doc.doi_tuong_type === 'nha_cung_cap' ? doc.doi_tuong_id : undefined,
    nguoi_tao_id: userId || undefined, ghi_chu: 'Nhập vật chứa kèm ' + (doc.source_code || ''), trang_thai: 'active' }], { session });
  return entry;
}
async function cancelPurchaseImport(doc, session) {
  if (doc.che_do_ghi_so !== 'noi_bo') return;
  requireSession(session);
  const result = await Ledger.updateOne({ ...scope(doc), so_quy_noi_bo_id: doc.so_quy_noi_bo_id, trang_thai: 'active', loai_giao_dich: 'tang' },
    { $set: { trang_thai: 'cancelled', ngay_huy: new Date() } }, { session });
  if (result.matchedCount !== 1) throw new Error('Không đối chiếu được giao dịch nội bộ để hủy phiếu nhập.');
}
// Return amounts are transaction values, not inventory costs. One GNB per XVC.
async function recordPurchaseReturn(doc, bookId, userId, purchaseId, session) {
  requireSession(session);
  const independent = doc.source_type === 'independent_return' && doc.doi_tuong_type === 'nha_cung_cap'
    && doc.doi_tuong_id && doc.return_allocations?.length;
  if ((!independent && !['phieu_tra_hang_nhap', 'phieu_nhap_tong_hop'].includes(doc.source_type)) || doc.loai_xuat !== 'tra_hang_nhap' || doc.trang_thai !== 'active' || doc.ghi_nhan_thu_chi || doc.che_do_ghi_so !== 'noi_bo' || !ref(bookId) || ref(doc.so_quy_noi_bo_id) !== ref(bookId)) throw new Error('Chứng từ trả vật chứa không hợp lệ để ghi sổ nội bộ.');
  return recordExportDecrease(doc, bookId, userId, purchaseId, session);
}
async function recordSalesDelivery(doc, bookId, userId, session) {
  requireSession(session);
  if (!['hoa_don','hoa_don_tong_hop'].includes(doc.source_type) || doc.loai_xuat !== 'hoa_don' || (doc.source_type === 'hoa_don' && !doc.don_hang_id && (!ref(doc.hoa_don_id) || ref(doc.hoa_don_id) !== ref(doc.source_id))) || doc.trang_thai !== 'active' || doc.ghi_nhan_thu_chi || doc.che_do_ghi_so !== 'noi_bo' || !ref(bookId) || ref(doc.so_quy_noi_bo_id) !== ref(bookId)) throw new Error('Chứng từ giao vật chứa không hợp lệ để ghi sổ nội bộ.');
  return recordExportDecrease(doc, bookId, userId, undefined, session);
}
async function recordExportDecrease(doc, bookId, userId, purchaseId, session) {
  const total = (doc.items || []).reduce((sum, line) => sum + Number(line.so_luong) * Number(line.don_gia_giao_dich), 0);
  if (!Number.isSafeInteger(total) || total <= 0) throw new Error('Giá trị ghi giảm nội bộ không hợp lệ.');
  const filter = { cua_hang_id: doc.cua_hang_id, source_type: 'xuat_vat_chua', source_id: doc._id };
  await Ledger.init();
  const previous = await Ledger.findOne(filter).session(session).lean();
  if (previous) {
    if (previous.trang_thai !== 'active' || previous.loai_giao_dich !== 'giam' || previous.gia_tri !== total || ref(previous.so_quy_noi_bo_id) !== ref(bookId) || ref(previous.phieu_nhap_id) !== ref(purchaseId)) throw new Error('Giao dịch nội bộ đã ghi nhận khác dữ liệu yêu cầu.');
    return previous;
  }
  const book = await Book.findOneAndUpdate({ _id: bookId, trang_thai: 'active' }, { $inc: { __v: 1 } }, { session, returnDocument: 'after' }).select('_id');
  if (!book) throw new Error('Sổ nội bộ không tồn tại hoặc đã ngừng sử dụng.');
  const ma_phieu = await nextCode('giam', session);
  const [entry] = await Ledger.create([{ ...filter, ma_phieu, so_quy_noi_bo_id: bookId, loai_giao_dich: 'giam', gia_tri: total,
    source_code: doc.ma_xuat_vat_chua, phieu_nhap_id: purchaseId || undefined,
    ...(doc.source_type === 'independent_return' ? { ngay_giao_dich: doc.ngay_thuc_hien || new Date() } : {}),
    nha_cung_cap_id: doc.doi_tuong_type === 'nha_cung_cap' ? doc.doi_tuong_id : undefined,
    khach_hang_id: doc.doi_tuong_type === 'khach_hang' ? doc.doi_tuong_id : undefined,
    nguoi_tao_id: userId || undefined, ghi_chu: doc.source_type === 'independent_return'
      ? 'Trả vật chứa cho NCC theo ' + doc.ma_xuat_vat_chua + (doc.source_code ? ' (' + doc.source_code + ')' : '')
      : (['hoa_don','hoa_don_tong_hop'].includes(doc.source_type) ? 'Xuất vật chứa khi giao hàng ' : 'Trả vật chứa kèm ') + (doc.source_code || ''),
    trang_thai: 'active' }], { session });
  return entry;
}
async function cancelPurchaseReturn(doc, session) {
  if (doc.che_do_ghi_so !== 'noi_bo') return;
  requireSession(session);
  const result = await Ledger.updateOne({ cua_hang_id: doc.cua_hang_id, source_type: 'xuat_vat_chua', source_id: doc._id, so_quy_noi_bo_id: doc.so_quy_noi_bo_id, trang_thai: 'active', loai_giao_dich: 'giam' }, { $set: { trang_thai: 'cancelled', ngay_huy: new Date() } }, { session });
  if (result.matchedCount !== 1) throw new Error('Không đối chiếu được giao dịch nội bộ để hủy xuất vật chứa.');
}
module.exports = { recordSalesDelivery, recordPurchaseReturn, cancelPurchaseReturn, ensureReady: () => Ledger.init(), assertActiveBook, recordPurchaseImport, cancelPurchaseImport };
