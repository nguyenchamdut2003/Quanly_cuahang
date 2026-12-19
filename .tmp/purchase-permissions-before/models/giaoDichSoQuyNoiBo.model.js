'use strict';
const mongoose = require('mongoose');
require('./soQuyNoiBo.model');
const { Schema } = mongoose;
const schema = new Schema({
  so_quy_noi_bo_id: { type: Schema.Types.ObjectId, ref: 'SoQuyNoiBo', required: true },
  cua_hang_id: { type: Schema.Types.ObjectId, ref: 'CuaHang', required: true },
  ma_phieu: { type: String, required: true, trim: true, match: /^(TNB|GNB)[0-9]{6,}$/, validate: { validator: function(code) { return this.loai_giao_dich === 'tang' ? code.startsWith('TNB') : this.loai_giao_dich === 'giam' && code.startsWith('GNB'); }, message: 'Mã phiếu không đúng loại giao dịch.' } },
  loai_giao_dich: { type: String, enum: ['tang', 'giam'], required: true },
  gia_tri: { type: Number, required: true, min: 1, validate: Number.isSafeInteger },
  source_type: { type: String, required: true, trim: true },
  source_id: { type: Schema.Types.ObjectId, required: true },
  source_code: String,
  phieu_nhap_id: { type: Schema.Types.ObjectId, ref: 'PhieuNhap' },
  nha_cung_cap_id: { type: Schema.Types.ObjectId, ref: 'NhaCungCap' },
  khach_hang_id: { type: Schema.Types.ObjectId, ref: 'KhachHang' },
  nguoi_tao_id: { type: Schema.Types.ObjectId, ref: 'NguoiDung' },
  ghi_chu: String,
  trang_thai: { type: String, enum: ['active', 'cancelled'], default: 'active', required: true },
  ngay_giao_dich: { type: Date, default: Date.now, required: true },
  ngay_huy: Date
}, { collection: 'giao_dich_so_quy_noi_bo', timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' } });
// A source event may only be recorded once, even when the chosen book changes.
schema.index({ cua_hang_id: 1, source_type: 1, source_id: 1 }, { unique: true, name: 'uq_internal_source' });
// Legacy documents have no code until the offline backfill is run.
schema.index({ ma_phieu: 1 }, { unique: true, partialFilterExpression: { ma_phieu: { $type: 'string' } }, name: 'uq_internal_receipt_code' });
schema.index({ so_quy_noi_bo_id: 1, cua_hang_id: 1, trang_thai: 1, ngay_giao_dich: -1 });
module.exports = mongoose.models.GiaoDichSoQuyNoiBo || mongoose.model('GiaoDichSoQuyNoiBo', schema);
