const { warehouseError } = require('./warehousePermission');

function assertStoreLifecyclePermission(req) {
    if (!req || typeof req.isAuthenticated !== 'function' || !req.isAuthenticated() || !req.user) {
        throw warehouseError('Vui lòng đăng nhập lại.', 401, 'store_unauthorized');
    }
    if (req.user.trang_thai !== 'active' || req.user.vai_tro !== 'super_admin') {
        throw warehouseError('Chỉ Super Admin được xóa hoặc thay đổi trạng thái hoạt động cửa hàng.', 403, 'store_forbidden');
    }
}

function clearStoreSession(req, storeId) {
    const same = value => String(value && value._id || value || '') === String(storeId);
    if (req.session) {
        for (const key of ['cua_hang_id', 'history_cua_hang_id', 'historyPreviousStoreId']) {
            if (same(req.session[key])) delete req.session[key];
        }
    }
    if (req.user && same(req.user.cua_hang_id)) req.user.cua_hang_id = null;
}

module.exports = { assertStoreLifecyclePermission, clearStoreSession };
