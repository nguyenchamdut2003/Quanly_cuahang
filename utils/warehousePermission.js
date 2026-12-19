const permissionCore = require('../public/javascripts/permission-core');
const mongoose = require('mongoose');

function warehouseError(message, status, code) {
    return Object.assign(new Error(message), { status, statusCode: status, code });
}

function currentWarehouseStoreId(req) {
    const userStore = req && req.user && req.user.cua_hang_id;
    const sessionStore = req && req.session && req.session.cua_hang_id;
    return String((userStore && (userStore._id || userStore)) || sessionStore || '').trim();
}

function assertWarehouseManagement(req, requestedStoreId) {
    if (!req || typeof req.isAuthenticated !== 'function' || !req.isAuthenticated() || !req.user) {
        throw warehouseError('Vui lòng đăng nhập lại.', 401, 'warehouse_unauthorized');
    }
    if (req.user.trang_thai !== 'active' || permissionCore.permissions(req.user).length === 0) {
        throw warehouseError('Bạn không có quyền quản lý kho.', 403, 'warehouse_forbidden');
    }
    const storeId = currentWarehouseStoreId(req);
    if (!mongoose.isObjectIdOrHexString(storeId)) {
        throw warehouseError('Vui lòng chọn cửa hàng đang làm việc.', 403, 'warehouse_forbidden');
    }
    if (requestedStoreId != null && !mongoose.isObjectIdOrHexString(requestedStoreId)) {
        throw warehouseError('Cửa hàng không hợp lệ.', 400, 'warehouse_invalid');
    }
    if (requestedStoreId != null && String(requestedStoreId) !== storeId) {
        throw warehouseError('Kho phải thuộc cửa hàng đang làm việc. Vui lòng chuyển cửa hàng trước khi quản lý kho.', 403, 'warehouse_forbidden');
    }
    return storeId;
}

module.exports = { warehouseError, currentWarehouseStoreId, assertWarehouseManagement };
