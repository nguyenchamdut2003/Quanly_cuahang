const mongoose = require('mongoose');
const SoQuyNoiBo = require('../models/soQuyNoiBo.model');
function fail(message, statusCode = 400) { return Object.assign(new Error(message), { statusCode }); }
function normalizeStatus(value) {
  if (!['active', 'inactive'].includes(value)) throw fail('Trạng thái sổ nội bộ không hợp lệ.');
  return value;
}
function normalizePayload(body = {}, current = {}) {
  if (body.tinh_chat_so_quy != null && body.tinh_chat_so_quy !== 'noi_bo') throw fail('Không thể chuyển tính chất sổ nội bộ.');
  if (body.loai_so_quy != null && body.loai_so_quy !== 'noi_bo') throw fail('Sổ nội bộ không có loại tiền mặt hoặc chuyển khoản.');
  if (['true', '1'].includes(String(body.mac_dinh))) throw fail('Sổ nội bộ không dùng làm sổ mặc định.');
  if (body.thong_tin_ngan_hang && Object.values(body.thong_tin_ngan_hang).some(Boolean)) throw fail('Sổ nội bộ không có thông tin ngân hàng.');
  const name = String(body.ten_so_quy ?? current.ten_so_quy ?? '').trim();
  if (!name || name.length > 160) throw fail('Nhập tên sổ nội bộ (tối đa 160 ký tự).');
  const payload = { ten_so_quy: name, trang_thai: normalizeStatus(body.trang_thai ?? current.trang_thai ?? 'active') };
  // Ảnh chỉ nhận từ quá trình upload của server.
  return payload;
}
function format(row) {
  return { _id: row._id, ten_so_quy: row.ten_so_quy, tinh_chat_so_quy: 'noi_bo', loai_so_quy: 'noi_bo',
    mac_dinh: false, thong_tin_ngan_hang: {}, anh_so_quy: row.anh_so_quy || null, trang_thai: row.trang_thai,
    created_at: row.created_at, updated_at: row.updated_at };
}
async function list(query = {}) {
  const filter = {};
  if (query.trang_thai && query.trang_thai !== 'all') filter.trang_thai = normalizeStatus(query.trang_thai);
  return (await SoQuyNoiBo.find(filter).sort({ ten_so_quy: 1 }).lean()).map(format);
}
async function create(body, image) {
  const payload = normalizePayload(body);
  if (image) payload.anh_so_quy = image;
  await SoQuyNoiBo.init(); // Unique index phải sẵn sàng trước khi ghi.
  return format(await SoQuyNoiBo.create(payload));
}
async function update(id, body, image) {
  if (!mongoose.isObjectIdOrHexString(id)) throw fail('Id sổ nội bộ không hợp lệ.');
  const current = await SoQuyNoiBo.findById(id);
  if (!current) throw fail('Không tìm thấy sổ nội bộ.', 404);
  Object.assign(current, normalizePayload(body, current));
  if (image) current.anh_so_quy = image;
  await SoQuyNoiBo.init();
  await current.save();
  return format(current);
}
module.exports = { list, create, update, normalizePayload, format };
