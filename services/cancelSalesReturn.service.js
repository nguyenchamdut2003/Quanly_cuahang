'use strict';
const { invoiceBalance, syncOrderDebt } = require('./salesReturnSettlement.service');
const mongoose = require('mongoose');
const { PhieuTraHang, CTPhieuTraHang, PhieuThuChi, HoaDonBanHang, Kho,
  KhachHang, CongNoKhachHang } = require('../models/kiot.model');
const { truTonKho } = require('./kho.service');
const { cancelNhapVatChuaBySource } = require('./vatChuaImport.service');
const { cancelXuatVatChuaBySource } = require('./vatChuaExport.service');

function reject(message, statusCode = 409) {
  throw Object.assign(new Error(message), { statusCode });
}

// Không đảo công nợ hoặc khoản thu của hóa đơn bán gốc.
async function reverseDebt(slip, session) {
  const rows = await CongNoKhachHang.find({ cua_hang_id: slip.cua_hang_id,
    phieu_tra_hang_id: slip._id }).session(session).lean();
  if (slip.gia_tri_can_tru_cong_no > 0 && (rows.length !== 1 || rows[0].loai !== 'giam_no' ||
      String(rows[0].khach_hang_id) !== String(slip.khach_hang_id) ||
      String(rows[0].hoa_don_id) !== String(slip.hoa_don_id) || rows[0].so_tien !== slip.gia_tri_can_tru_cong_no)) {
    reject('Khoản cấn nợ không khớp phiếu trả. Vui lòng đối chiếu trước khi hủy.');
  }
  for (const row of rows) {
    if (!row.khach_hang_id || !['tang_no', 'giam_no', 'thanh_toan'].includes(row.loai)) {
      reject('Cần đối chiếu công nợ của phiếu trả trước khi hủy.');
    }
    const amount = Math.abs(row.so_tien);
    const increasing = row.loai !== 'tang_no';
    const result = await KhachHang.updateOne({ _id: row.khach_hang_id },
      { $inc: { tong_no: increasing ? amount : -amount } }, { session });
    if (!result.matchedCount) reject('Không tìm thấy khách hàng của phiếu trả.');
    await CongNoKhachHang.create([{ khach_hang_id: row.khach_hang_id, cua_hang_id: slip.cua_hang_id,
      phieu_tra_hang_id: slip._id, hoa_don_id: row.hoa_don_id, so_tien: amount,
      loai: increasing ? 'tang_no' : 'giam_no', ghi_chu: 'Hủy phiếu trả ' + slip.ma_phieu_tra }], { session });
  }
}

module.exports = async function cancelSalesReturn(id, storeId, userId, reason, restoreStockLine) {
  if (!mongoose.isObjectIdOrHexString(id)) reject('Mã phiếu trả không hợp lệ.', 400);
  if (!storeId || !userId) reject('Thiếu thông tin cửa hàng hoặc người thao tác.', 403);
  const session = await mongoose.startSession();
  try {
    return await session.withTransaction(async () => {
      const slip = await PhieuTraHang.findOne({ _id: id, cua_hang_id: storeId,
        trang_thai_du_lieu: { $in: ['active', null, ''] } }).session(session).lean();
      if (!slip) reject('Không tìm thấy phiếu trả hàng tại cửa hàng này.', 404);
      if (slip.trang_thai === 'cancelled') return { already_cancelled: true, code: slip.ma_phieu_tra };
      if (slip.trang_thai !== 'completed') reject('Chỉ hủy được phiếu trả đã hoàn thành.');
      if (!await Kho.exists({ _id: slip.kho_id, cua_hang_id: storeId }).session(session)) {
        reject('Không tìm thấy kho của phiếu trả tại cửa hàng này.');
      }
      // Khóa cùng hóa đơn như khi tạo phiếu trả, rồi giành quyền đảo phiếu đúng một lần.
      if (slip.hoa_don_id) {
        const locked = await HoaDonBanHang.updateOne({ _id: slip.hoa_don_id, cua_hang_id: storeId,
          trang_thai: { $ne: 'cancelled' } }, { $inc: { __v: 1 } }, { session, timestamps: false });
        if (!locked.matchedCount) reject('Hóa đơn gốc không còn hiệu lực.');
      }
      const audit = { trang_thai: 'cancelled', ngay_huy: new Date(), nguoi_huy_id: userId,
        ly_do_huy: String(reason || 'Hủy phiếu trả ' + slip.ma_phieu_tra).trim().slice(0, 250) };
      const locked = await PhieuTraHang.updateOne({ _id: id, cua_hang_id: storeId, trang_thai: 'completed' },
        { $set: audit }, { session });
      if (!locked.matchedCount) reject('Phiếu đã thay đổi. Vui lòng tải lại.');
      const items = await CTPhieuTraHang.find({ phieu_tra_hang_id: id }).session(session).lean();
      if (!items.length) reject('Thiếu chi tiết hàng trên phiếu trả.');
      await require('./vatChuaIndependentReturn.service').assertRootUnreturned(
        { storeId, sourceType: 'tra_hang_ban', sourceId: id }, session);
      await cancelNhapVatChuaBySource(storeId, 'tra_hang_ban', id, session);
      await cancelXuatVatChuaBySource(storeId, 'tra_hang_ban', id, session);
      // Hoàn hàng đổi trước, đề phòng hai dòng là cùng mặt hàng.
      for (const line of items.sort((a,b) => Number(b.loai_dong === 'hang_doi') - Number(a.loai_dong === 'hang_doi'))) {
        if (!(line.so_luong > 0) || !line.hang_hoa_id) reject('Dòng hàng thiếu mã hoặc số lượng.');
        const exchange = line.loai_dong === 'hang_doi';
        const key = (exchange ? 'exchange:' : 'return:') + line._id;
        const options = { session, nguoi_tao_id: userId, loai_phieu: 'tra_hang', ma_phieu: slip.ma_phieu_tra,
          fifo_document_type: 'tra_hang', fifo_document_id: id, fifo_line_id: line._id,
          fifo_movement_key: 'cancel:' + key, product_source_operation: 'rollback',
          ghi_chu: 'Hủy phiếu trả ' + slip.ma_phieu_tra };
        if (exchange) {
          await restoreStockLine(slip.kho_id, line, { ...options, fifo_restore_key: key });
        } else {
          await truTonKho({ ...options, fifo_reverse_return_key: key, kho_id: slip.kho_id,
            hang_hoa_id: line.hang_hoa_id, lo_hang_id: line.lo_hang_id || undefined,
            gia_tri_thuoc_tinh_id: line.gia_tri_thuoc_tinh_id, ten_quy_cach: line.ten_quy_cach || line.ten_thuoc_tinh || '',
            sync_quy_cach: Boolean(line.gia_tri_thuoc_tinh_id || line.ten_quy_cach || line.ten_thuoc_tinh),
            so_luong: line.so_luong });
        }
      }
      const receipts = await PhieuThuChi.find({ cua_hang_id: storeId, trang_thai: { $ne: 'cancelled' },
        $or: [{ phieu_tra_hang_id: id }, { phieu_tra_hang_id: null, ma_chung_tu_goc: slip.ma_phieu_tra,
          loai_thu_chi: { $in: ['Hoan tien tra hang', 'Thu tien doi hang'] } }] }).session(session);
      for (const receipt of receipts) {
        receipt.set(audit);
        await receipt.save({ session });
      }
      await require('./customerAdvance.service').undoReturn(slip, userId, session);
      await reverseDebt(slip, session);
      if (slip.gia_tri_can_tru_cong_no > 0) {
        const invoice = await HoaDonBanHang.findById(slip.hoa_don_id).session(session).lean();
        const { remaining, payable } = await invoiceBalance(invoice, session);
        const status = remaining <= 0 ? 'paid' : (remaining < payable ? 'partial' : 'unpaid');
        await HoaDonBanHang.updateOne({ _id: invoice._id }, { $set: { trang_thai: status } }, { session });
        await syncOrderDebt(invoice, session);
      }
      return { code: slip.ma_phieu_tra, already_cancelled: false, vouchers: receipts.map(r => r.ma_phieu) };
    });
  } finally { await session.endSession(); }
};
