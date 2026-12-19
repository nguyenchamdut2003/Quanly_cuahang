const mongoose = require('mongoose');

// Danh mục quản trị độc lập; tuyệt đối không tham chiếu từ PhieuThuChi.
const schema = new mongoose.Schema({
  ten_so_quy: { type: String, required: true, trim: true, maxlength: 160 },
  trang_thai: { type: String, enum: ['active', 'inactive'], default: 'active', required: true },
  anh_so_quy: {
    url: { type: String, trim: true },
    public_id: { type: String, trim: true }
  }
}, { collection: 'so_quy_noi_bo', timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' } });
schema.index({ ten_so_quy: 1 }, { unique: true, name: 'uq_so_quy_noi_bo_name' });
schema.index({ trang_thai: 1, ten_so_quy: 1 }, { name: 'idx_so_quy_noi_bo_list' });
module.exports = mongoose.models.SoQuyNoiBo || mongoose.model('SoQuyNoiBo', schema);
