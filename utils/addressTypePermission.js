const permissionCore = require('../public/javascripts/permission-core');
function addressTypeError(message, status = 400, code = 'address_type_invalid') {
    return Object.assign(new Error(message), { status, statusCode: status, code });
}

function assertAddressTypeManagement(req) {
    if (!req || typeof req.isAuthenticated !== 'function' || !req.isAuthenticated() || !req.user) {
        throw addressTypeError('Vui lòng đăng nhập lại.', 401, 'address_type_unauthorized');
    }
    if (req.user.trang_thai !== 'active' || permissionCore.permissions(req.user).length === 0 || req.storeHistory) {
        throw addressTypeError('Bạn không có quyền quản lý loại địa chỉ.', 403, 'address_type_forbidden');
    }
}

module.exports = { assertAddressTypeManagement, addressTypeError };
