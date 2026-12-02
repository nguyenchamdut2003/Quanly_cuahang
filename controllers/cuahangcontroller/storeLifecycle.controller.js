const { CuaHang } = require('../../models/kiot.model');
const mongoose = require('mongoose');
const { mutateStore } = require('../../services/storeLifecycle.service');
const { assertStoreLifecyclePermission, clearStoreSession } = require('../../utils/storeLifecyclePermission');
const { warehouseError } = require('../../utils/warehousePermission');

function respondStoreLifecycle(req, res, result, error) {
    const status = error ? error.status || error.statusCode || 500 : 200;
    if (req.xhr || String(req.headers && req.headers.accept || '').includes('application/json') || status === 403 || status === 401) {
        return res.status(status).json(error ? { success: false, code: error.code, message: error.message, blockers: error.blockers || [] }
            : { success: true, ...result });
    }
    const query = new URLSearchParams({ [error ? 'error' : 'success']: error ? error.code || 'store_failed' : result.code,
        message: error ? error.message : result.message });
    if (!result || result.action !== 'delete') query.set('store', String(req.params.id || ''));
    return res.redirect('/cua-hang?' + query);
}

function lifecycleHandler(operation) {
    return async function(req, res, next) {
        try {
            assertStoreLifecyclePermission(req);
            const payload = {};
            if (operation === 'update') {
                if (!['active', 'inactive'].includes(req.body && req.body.trang_thai)) throw warehouseError('Trạng thái cửa hàng không hợp lệ.', 400, 'store_invalid');
                payload.trang_thai = req.body.trang_thai;
            }
            const result = await mutateStore({ storeId: req.params.id, operation, payload });
            if (result.action === 'delete' || result.data && result.data.trang_thai === 'inactive') clearStoreSession(req, req.params.id);
            return respondStoreLifecycle(req, res, result);
        } catch (error) {
            if (error.status || error.statusCode) return respondStoreLifecycle(req, res, null, error);
            next(error);
        }
    };
}

async function viewStoreHistory(req, res, next) {
    try {
        assertStoreLifecyclePermission(req);
        if (!mongoose.isObjectIdOrHexString(req.params.id)) throw warehouseError('Cửa hàng không hợp lệ.', 400, 'store_invalid');
        const store = await CuaHang.findOne({ _id: req.params.id, trang_thai: 'inactive' }).lean();
        if (!store) throw warehouseError('Không tìm thấy cửa hàng ngừng hoạt động.', 404, 'store_not_found');
        if (!req.session) throw warehouseError('Phiên đăng nhập không hợp lệ.', 401, 'store_unauthorized');
        if (!req.session.history_cua_hang_id) req.session.historyPreviousStoreId = req.session.cua_hang_id;
        req.session.history_cua_hang_id = String(store._id);
        req.session.cua_hang_id = String(store._id);
        return res.redirect('/');
    } catch (error) {
        if (error.status || error.statusCode) return respondStoreLifecycle(req, res, null, error);
        next(error);
    }
}

function exitStoreHistory(req, res) {
    if (req.session) {
        req.session.cua_hang_id = req.session.historyPreviousStoreId || '';
        delete req.session.historyPreviousStoreId;
        delete req.session.history_cua_hang_id;
    }
    return res.redirect('/cua-hang');
}

module.exports = { removeStore: lifecycleHandler('remove'), changeStoreStatus: lifecycleHandler('update'),
    viewStoreHistory, exitStoreHistory, respondStoreLifecycle };
