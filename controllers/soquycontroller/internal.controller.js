const real = require('../../services/soQuyCatalog.service');
const internal = require('../../services/soQuyNoiBo.service');
const { uploadImageBuffer } = require('../../utils/cloudinaryUpload');
function errorResponse(res, error) {
  return res.status(error.statusCode || (error.code === 11000 ? 400 : 500)).json({ success: false,
    message: error.code === 11000 ? 'Tên sổ nội bộ đã tồn tại.' : error.statusCode ? error.message : 'Không xử lý được danh mục sổ quỹ.' });
}
// Endpoint dành riêng cho màn hình quản lý. Không dùng cho dropdown thanh toán.
exports.listManagement = async (req, res) => {
  try {
    const q = req.query || {};
    const nature = q.tinh_chat_so_quy || 'all';
    const type = q.loai_so_quy || 'all';
    if (!['all','thuc_te','noi_bo'].includes(nature) || !['all','tien_mat','chuyen_khoan'].includes(type)) {
      return res.status(400).json({ success: false, message: 'Bộ lọc sổ quỹ không hợp lệ.' });
    }
    const [realRows, internalRows] = await Promise.all([
      nature === 'noi_bo' ? [] : real.listCashBooks({ query: { trang_thai: q.trang_thai, ...(type === 'all' ? {} : { loai_so_quy: type }) } }),
      nature === 'thuc_te' || type !== 'all' ? [] : internal.list(q)
    ]);
    const items = [...realRows.map(row => {
      const { tong_thu, tong_chi, so_du_tinh_toan, ...catalogRow } = real.formatCashBook(row);
      return { ...catalogRow, tinh_chat_so_quy: 'thuc_te' };
    }), ...internalRows];
    return res.json({ success: true, data: items, items });
  } catch (error) { return errorResponse(res, error); }
};
async function image(req) {
  return req.file ? uploadImageBuffer(req.file, { folder: 'quanly-cuahang/so-quy-noi-bo' }) : undefined;
}
exports.create = async (req, res) => {
  try {
    internal.normalizePayload(req.body);
    const data = await internal.create(req.body, await image(req));
    return res.json({ success: true, message: 'Tạo sổ nội bộ thành công.', data });
  } catch (error) { return errorResponse(res, error); }
};
exports.update = async (req, res) => {
  try {
    const data = await internal.update(req.params.id, req.body, await image(req));
    return res.json({ success: true, message: 'Cập nhật sổ nội bộ thành công.', data });
  } catch (error) { return errorResponse(res, error); }
};

// Lightweight catalogue only, independent of actual cash balances.
exports.listActive = async (req, res) => {
  try {
    const items = (await internal.list({ trang_thai: 'active' })).map(row => ({ _id: row._id, ten_so_quy: row.ten_so_quy }));
    return res.json({ success: true, items });
  } catch (error) { return errorResponse(res, error); }
};

// Lấy cả sổ đã ngừng để lọc lịch sử; không tải số dư hay giao dịch thực tế.
exports.listFilterOptions = async (req, res) => {
  try {
    await require('../../utils/storeScope').resolveCurrentStoreId(req);
    const items = await require('../../services/internalCashbookList.service').listBookOptions();
    return res.json({ success: true, items });
  } catch (error) { return errorResponse(res, error); }
};

exports.getLedgerDetail = async (req, res) => {
  try {
    const storeId = await require('../../utils/storeScope').resolveCurrentStoreId(req);
    const data = await require('../../services/internalCashbookList.service').detail(req.params.id, storeId);
    return res.json({success:true,data});
  } catch (error) {
    return res.status(error.statusCode || 500).json({success:false,message:error.statusCode ? error.message : 'Không tải được chi tiết giao dịch nội bộ.'});
  }
};
