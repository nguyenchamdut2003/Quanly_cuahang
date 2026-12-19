const permissionCore = require('../public/javascripts/permission-core');
const mongoose = require('mongoose');

function productError(message, status = 400, code = 'product_invalid') {
    return Object.assign(new Error(message), { status, statusCode: status, code });
}

function assertProductManagement(req) {
    if (!req || typeof req.isAuthenticated !== 'function' || !req.isAuthenticated() || !req.user) {
        throw productError('Vui lòng đăng nhập lại.', 401, 'product_unauthorized');
    }
    if (req.user.trang_thai !== 'active' || permissionCore.permissions(req.user).length === 0) {
        throw productError('Bạn không có quyền quản lý hàng hóa.', 403, 'product_forbidden');
    }
    const value = req.session && req.session.cua_hang_id || req.user.cua_hang_id;
    const storeId = String(value && value._id || value || '').trim();
    if (!mongoose.isObjectIdOrHexString(storeId)) {
        throw productError('Vui lòng chọn cửa hàng đang làm việc trước khi quản lý hàng hóa.', 403, 'product_forbidden');
    }
    return storeId;
}

function productAccessFilter(productId, storeId) {
    return { _id: productId, $or: [{ cua_hang_id: storeId }, { cua_hang_id: null }] };
}

async function assertProductAccess(req, productId, { model, session, requireActive = false } = {}) {
    const storeId = assertProductManagement(req);
    productId = productId && productId._id || productId;
    if (!mongoose.isObjectIdOrHexString(productId)) throw productError('Hàng hóa không hợp lệ.', 400, 'product_invalid');
    const Model = model || require('../models/kiot.model').HangHoa;
    const filter = productAccessFilter(productId, storeId);
    if (requireActive) filter.trang_thai = { $ne: 'inactive' };
    let query = Model.findOne(filter);
    if (session) query = query.session(session);
    const product = await query.lean();
    if (!product) throw productError('Không tìm thấy hàng hóa trong phạm vi cửa hàng hiện tại.', 404, 'product_not_found');
    return product;
}

module.exports = { assertProductManagement, assertProductAccess, productAccessFilter, productError };
