const mongoose = require('mongoose');

function isStoreHistoryControl(req) {
    const path = String(req.path || '');
    return req.method === 'POST' && (/^\/cua-hang\/[a-f0-9]{24}\/(?:status|delete|history)\/?$/i.test(path)
        || ['/cua-hang/history/exit', '/auth/current-store', '/logout', '/auth/logout'].includes(path));
}

function createStoreHistoryMiddleware(CuaHang) {
    return async function storeHistoryContext(req, res, next) {
        try {
            const historyId = req.session && req.session.history_cua_hang_id;
            if (!historyId) return next();
            if (!req.user || req.user.vai_tro !== 'super_admin' || req.user.trang_thai !== 'active'
                || !mongoose.isObjectIdOrHexString(historyId)) {
                delete req.session.history_cua_hang_id;
                delete req.session.historyPreviousStoreId;
                return next();
            }
            if (req.path === '/auth/current-store' && req.method === 'POST') {
                delete req.session.history_cua_hang_id;
                delete req.session.historyPreviousStoreId;
                return next();
            }
            const store = await CuaHang.findOne({ _id: historyId, trang_thai: 'inactive' }).lean();
            if (!store) {
                delete req.session.history_cua_hang_id;
                delete req.session.historyPreviousStoreId;
                delete req.session.cua_hang_id;
                return next();
            }
            req.storeHistory = true;
            req.user.cua_hang_id = store._id;
            req.session.cua_hang_id = String(store._id);
            res.locals.historyStore = store;
            if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) && !isStoreHistoryControl(req)) {
                return res.status(403).json({ success: false, code: 'STORE_HISTORY_READ_ONLY', message: 'Đang xem lịch sử cửa hàng Ngừng hoạt động. Chế độ này chỉ cho phép xem/in/xuất dữ liệu.' });
            }
            return next();
        } catch (error) { next(error); }
    };
}

module.exports = { createStoreHistoryMiddleware, isStoreHistoryControl };
