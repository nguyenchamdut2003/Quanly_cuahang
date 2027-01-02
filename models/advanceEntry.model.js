'use strict';
const { mongoose } = require('./db.model');
const { Schema } = mongoose;
const ref = Schema.Types.ObjectId;

// Sổ phân bổ phi tiền mặt. Số dương sử dụng tạm ứng, số âm hoàn tác.
// Chuyển khoản trả trước sang hóa đơn có hai dòng đối ứng, tổng bằng 0.
const schema = new Schema({
  ma_phieu: { type: String, required: true, unique: true },
  cua_hang_id: { type: ref, required: true },
  khach_hang_id: { type: ref, required: true },
  phieu_tam_ung_id: { type: ref, required: true, ref: 'PhieuTamUng' },
  don_hang_id: { type: ref, default: null },
  hoa_don_id: { type: ref, default: null },
  phieu_tra_hang_id: ref,
  phieu_thu_chi_id: ref,
  ma_chung_tu: String,
  loai: { type: String, required: true, enum: ['dat_hang','hoa_don','chuyen','nhan','huy','tra_hang','huy_tra','thu','hoan'] },
  so_tien: { type: Number, required: true },
  truoc: Number, sau: Number,
  nguoi_tao_id: { type: ref, ref: 'NguoiDung' },
  ghi_chu: String
}, { collection: 'giao_dich_tam_ung_kh', timestamps: { createdAt: 'ngay_lap', updatedAt: false } });
schema.index({ cua_hang_id: 1, khach_hang_id: 1, ngay_lap: -1 });
schema.index({ don_hang_id: 1, hoa_don_id: 1 });
schema.index({ hoa_don_id: 1 });
schema.index({ phieu_tra_hang_id: 1 });
module.exports = mongoose.models.GiaoDichTamUngKH || mongoose.model('GiaoDichTamUngKH', schema);
