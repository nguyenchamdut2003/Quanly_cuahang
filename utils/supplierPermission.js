const permissionCore = require('../public/javascripts/permission-core');
const mongoose = require('mongoose');

function supplierError(message, status = 400, code = 'supplier_invalid') {
    return Object.assign(new Error(message), { status, statusCode: status, code });
}

function assertSupplierManagement(req) {
    if (!req || typeof req.isAuthenticated !== 'function' || !req.isAuthenticated() || !req.user) {
        throw supplierError('Vui lòng đăng nhập lại.', 401, 'supplier_unauthorized');
    }
    if (req.user.trang_thai !== 'active' || permissionCore.permissions(req.user).length === 0) {
        throw supplierError('Bạn không có quyền quản lý nhà cung cấp.', 403, 'supplier_forbidden');
    }
    const value = req.session && req.session.cua_hang_id || req.user.cua_hang_id;
    const storeId = String(value && value._id || value || '').trim();
    if (!mongoose.isObjectIdOrHexString(storeId)) {
        throw supplierError('Vui lòng chọn cửa hàng đang làm việc trước khi quản lý nhà cung cấp.', 403, 'supplier_forbidden');
    }
    return storeId;
}

async function assertSupplierAccess(req, supplierId, { model, session, requireActive = false } = {}) {
    const storeId = assertSupplierManagement(req);
    supplierId = supplierId && supplierId._id || supplierId;
    if (!mongoose.isObjectIdOrHexString(supplierId)) throw supplierError('Nhà cung cấp không hợp lệ.', 400, 'supplier_invalid');
    const Model = model || require('../models/kiot.model').NhaCungCap;
    const filter = { _id: supplierId, $or: [{ cua_hang_id: storeId }, { cua_hang_id: null }] };
    if (requireActive) filter.trang_thai = 'active';
    let query = Model.findOne(filter);
    if (session) query = query.session(session);
    const supplier = await query.lean();
    if (!supplier) throw supplierError('Không tìm thấy nhà cung cấp trong phạm vi cửa hàng hiện tại.', 404, 'supplier_not_found');
    return supplier;
}

module.exports = { assertSupplierManagement, assertSupplierAccess, supplierError };
