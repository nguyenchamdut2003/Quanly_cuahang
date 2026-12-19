const { mongoose, HangHoa, DonViTinh, loadUnitOptions, makeUnitCode, normalizeIdParam,
    shouldRespondJson, respondUnitError } = require('../helpers/common.helper');
const { assertProductManagement, productError } = require('../../../utils/productPermission');
const { lockStoreForWrite } = require('../../../services/warehouseWriteGuard.service');

function managementStore(req) {
    const storeId = assertProductManagement(req);
    if (req.storeHistory) throw productError('Đang tra cứu lịch sử; không thể quản lý đơn vị tính.', 403, 'unit_read_only');
    return storeId;
}
function unitFilter(req, storeId) {
    const id = normalizeIdParam(req.params && req.params.unitId);
    if (!id || !mongoose.Types.ObjectId.isValid(id)) throw productError('Đơn vị tính không hợp lệ.', 400, 'unit_invalid');
    // The catalogue was historically global. Only super_admin may manage
    // shared units or units owned by other stores.
    return req.user.vai_tro === 'super_admin' ? { _id: id } : { _id: id, cua_hang_id: storeId };
}
function failure(req, res, next, error) {
    if (error.code === 11000) return respondUnitError(req, res, 409, 'Mã đơn vị tính đã tồn tại.');
    if (error.status || error.statusCode || error.name === 'ValidationError') return respondUnitError(req, res, error.status || error.statusCode || 400, error.message);
    return next(error);
}
async function success(req, res, data, message, action) {
    if (shouldRespondJson(req)) return res.json({ success: true, message, action, data,
        selectedId: String(data._id), units: await loadUnitOptions() });
    return res.redirect('/hang-hoa?' + new URLSearchParams({ success: 'unit_' + action, message }));
}
async function addUnit(req, res, next) {
    try {
        const storeId = managementStore(req);
        const ten = String(req.body?.ten_don_vi || '').trim();
        if (!ten) throw productError('Vui lòng nhập tên đơn vị tính.');
        const ma = String(req.body?.ma_don_vi || '').trim().toUpperCase() || await makeUnitCode();
        const created = await DonViTinh.db.transaction(async session => {
            await lockStoreForWrite(storeId, session, DonViTinh.db);
            return (await DonViTinh.create([{ cua_hang_id: storeId, ma_don_vi: ma, ten_don_vi: ten, trang_thai: 'active' }], { session }))[0];
        });
        return await success(req, res, created, 'Đã thêm đơn vị tính.', 'created');
    } catch (error) { return failure(req, res, next, error); }
}
async function unitDeletionPreview(req, res, next) {
    try {
        const storeId = managementStore(req);
        const unit = await DonViTinh.findOne(unitFilter(req, storeId)).lean();
        if (!unit) throw productError('Không tìm thấy đơn vị tính hoặc không có quyền quản lý.', 404, 'unit_not_found');
        // Display the number of product references; we never physically delete
        // even if zero, because documents may still refer to the unit.
        const products = await HangHoa.countDocuments({ don_vi_tinh_id: unit._id });
        return res.json({ success: true, data: { id: String(unit._id), ten_don_vi: unit.ten_don_vi,
            trang_thai: unit.trang_thai, action: 'deactivate', products } });
    } catch (error) { return failure(req, res, next, error); }
}
function mutation(action) {
    return async function(req, res, next) {
        try {
            const storeId = managementStore(req);
            const filter = unitFilter(req, storeId);
            let change;
            if (action === 'updated') {
                const ten = String(req.body?.ten_don_vi || '').trim();
                if (!ten) throw productError('Vui lòng nhập tên đơn vị tính.');
                change = { ten_don_vi: ten };
            } else change = { trang_thai: action === 'deactivated' ? 'inactive' : 'active' };
            const updated = await DonViTinh.db.transaction(async session => {
                await lockStoreForWrite(storeId, session, DonViTinh.db);
                const unit = await DonViTinh.findOneAndUpdate(filter, { $set: change }, { session, runValidators: true, new: true });
                if (!unit) throw productError('Không tìm thấy đơn vị tính hoặc không có quyền quản lý.', 404, 'unit_not_found');
                return unit;
            });
            const message = action === 'updated' ? 'Đã cập nhật đơn vị tính.' : action === 'deactivated'
                ? 'Đã ngừng sử dụng đơn vị tính. Hàng hóa và chứng từ cũ được giữ nguyên.' : 'Đã kích hoạt lại đơn vị tính.';
            return await success(req, res, updated, message, action);
        } catch (error) { return failure(req, res, next, error); }
    };
}
const deactivateUnit = mutation('deactivated');
// Legacy route remains blocked by the global deletion middleware where applicable.
// Even if enabled elsewhere it can never delete records or unset references.
module.exports = { addUnit, updateUnit: mutation('updated'), removeUnit: deactivateUnit,
    deactivateUnit, reactivateUnit: mutation('reactivated'), unitDeletionPreview };
