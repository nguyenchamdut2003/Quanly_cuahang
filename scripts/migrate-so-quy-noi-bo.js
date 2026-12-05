// Dừng tất cả tiến trình ghi DB và sao lưu trước khi chạy. Mặc định chỉ kiểm tra.
const mongoose = require('mongoose');
const LEGACY_FILTER = { $or: [{ loai_so_quy: 'noi_bo' }, { tinh_chat_so_quy: 'noi_bo' }] };
const TARGET = 'so_quy_noi_bo';
function containsLegacyId(value, ids) {
  if (value == null) return false;
  if (typeof value === 'string') return ids.has(value.toLowerCase());
  if (typeof value !== 'object') return false;
  if (value._bsontype === 'ObjectId') return ids.has(value.toHexString().toLowerCase());
  if (value instanceof Date || Buffer.isBuffer(value) || value._bsontype) return false;
  return Object.values(value).some(v => containsLegacyId(v, ids));
}
function toInternal(row) {
  if (row.loai_so_quy !== 'noi_bo' || row.tinh_chat_so_quy !== 'noi_bo' || row.mac_dinh === true || row.deleted_at || row.trang_thai_du_lieu === 'inactive' || Object.values(row.thong_tin_ngan_hang || {}).some(Boolean)) {
    throw new Error(`Sổ ${row._id} có dữ liệu không nhất quán; cần kiểm tra thủ công.`);
  }
  const name = String(row.ten_so_quy || '').trim();
  const status = row.trang_thai || 'active';
  if (!name || name.length > 160 || !['active', 'inactive'].includes(status)) throw new Error(`Sổ ${row._id} có tên hoặc trạng thái không hợp lệ.`);
  const doc = { _id: row._id, ten_so_quy: name, trang_thai: status, created_at: row.created_at || new Date(), updated_at: row.updated_at || new Date() };
  if (row.anh_so_quy) doc.anh_so_quy = row.anh_so_quy;
  return doc;
}
async function preflight(db) {
  const rows = await db.collection('so_quy').find(LEGACY_FILTER).toArray();
  const docs = rows.map(toInternal);
  if (!docs.length) return docs;
  const ids = new Set(docs.map(d => String(d._id).toLowerCase()));
  if (new Set(docs.map(d => d.ten_so_quy)).size !== docs.length) throw new Error('Tên sổ nội bộ cũ bị trùng; cần kiểm tra thủ công.');
  const conflict = await db.collection(TARGET).findOne({ $or: [{ _id: { $in: docs.map(d => d._id) } }, { ten_so_quy: { $in: docs.map(d => d.ten_so_quy) } }] });
  if (conflict) throw new Error(`Sổ đích đã có ID hoặc tên trùng: ${conflict._id}. Không tự ghi đè.`);
  // Bản vá cũ không có giao dịch nội bộ. Dò cả ID ObjectId lẫn chuỗi trong
  // mọi collection để không bỏ sót tham chiếu lồng trong chứng từ/cấu hình.
  for (const col of await db.listCollections({}, { nameOnly: true }).toArray()) {
    if (col.type === 'view' || col.name.startsWith('system.')) continue;
    const filter = col.name === 'so_quy' ? { _id: { $nin: docs.map(d => d._id) } } : {};
    for await (const row of db.collection(col.name).find(filter, { batchSize: 200 })) {
      if (containsLegacyId(row, ids)) throw new Error(`Phát hiện tham chiếu sổ nội bộ cũ tại ${col.name}, _id=${row._id}. Dừng, chưa chuyển dữ liệu.`);
    }
  }
  return docs;
}
async function main() {
  require('dotenv').config();
  if (!process.env.MONGO_URI) throw new Error('Thiếu MONGO_URI trong .env');
  const apply = process.argv.includes('--apply');
  await mongoose.connect(process.env.MONGO_URI, { autoIndex: false, autoCreate: false });
  try {
    const db = mongoose.connection.db;
    const docs = await preflight(db);
    console.log(`[SO_QUY_NOI_BO] ${docs.length} sổ cần chuyển.`);
    if (!docs.length || !apply) {
      console.log(docs.length ? 'Chế độ kiểm tra: chưa ghi dữ liệu. Dùng --apply sau khi sao lưu.' : 'Không còn sổ nội bộ trong so_quy; không cần chuyển.');
      return;
    }
    // Index được tạo ngoài transaction; không thay đổi index sổ thực tế.
    await db.collection(TARGET).createIndex({ ten_so_quy: 1 }, { unique: true, name: 'uq_so_quy_noi_bo_name' });
    await db.collection(TARGET).createIndex({ trang_thai: 1, ten_so_quy: 1 }, { name: 'idx_so_quy_noi_bo_list' });
    const session = await mongoose.startSession();
    try {
      await session.withTransaction(async () => {
        const current = await db.collection('so_quy').find(LEGACY_FILTER, { session }).toArray();
        // Dừng app là bắt buộc; kiểm tra lại số lượng và ID trước khi chuyển.
        if (current.length !== docs.length || current.some(r => !docs.some(d => String(d._id) === String(r._id)))) throw new Error('Dữ liệu nguồn đã thay đổi; hãy dừng toàn bộ tiến trình ghi DB.');
        const fresh = current.map(toInternal);
        await db.collection(TARGET).insertMany(fresh, { session });
        const deleted = await db.collection('so_quy').deleteMany({ _id: { $in: fresh.map(d => d._id) }, ...LEGACY_FILTER }, { session });
        if (deleted.deletedCount !== fresh.length) throw new Error('Số sổ chuyển không khớp; rollback.');
      });
      console.log(`[SO_QUY_NOI_BO] Đã chuyển ${docs.length} sổ, giữ nguyên ID. Hãy chạy lại kiểm tra trước khi mở app.`);
    } finally { await session.endSession(); }
  } finally { await mongoose.disconnect(); }
}
if (require.main === module) main().catch(error => { console.error('[SO_QUY_NOI_BO] DỪNG:', error.message); process.exitCode = 1; });
module.exports = { containsLegacyId, toInternal, preflight };
