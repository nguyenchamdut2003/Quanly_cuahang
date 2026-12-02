const { CuaHang, Kho } = require('../../models/kiot.model');
const { normalizeIdParam, normalizeWarehousePayload } = require('./helpers/common.helper');
const { makeWarehouseCode } = require('./helpers/code.helper');

const { mutateWarehouse } = require('../../services/warehouseLifecycleMutation.service');
const { assertWarehouseManagement, warehouseError } = require('../../utils/warehousePermission');

function wantsJson(req) {
    return Boolean(req.xhr || String(req.headers && req.headers.accept || '').includes('application/json'));
}

function respond(req, res, storeId, result, error) {
    if (wantsJson(req)) {
        return res.status(error ? (error.status || error.statusCode || 500) : 200).json(error ? {
            success: false, code: error.code, message: error.message, blockers: error.blockers || []
        } : { success: true, ...result });
    }
    const query = new URLSearchParams({ store: storeId || '', tab: 'warehouses' });
    query.set(error ? 'error' : 'success', error ? (/^warehouse_/.test(error.code || '') ? error.code : 'warehouse_failed') : result.code);
    query.set('message', error ? error.message : result.message);
    return res.redirect('/cua-hang?' + query.toString());
}

function handleError(req, res, next, storeId, error) {
    if (error && error.code === 11000) error = warehouseError('Mã kho đã tồn tại.', 409, 'warehouse_duplicate_code');
    if (error && (error.status || error.statusCode)) return respond(req, res, storeId, null, error);
    return next(error);
}

const addWarehouse = async function(req, res, next) {
    const storeId = normalizeIdParam(req.params && req.params.id);
    try {
        assertWarehouseManagement(req, storeId);
        if (!await CuaHang.exists({ _id: storeId })) throw warehouseError('Không tìm thấy cửa hàng.', 404, 'warehouse_not_found');
        const payload = normalizeWarehousePayload(req.body);
        if (!payload.ten_kho) throw warehouseError('Vui lòng nhập tên kho.', 400, 'warehouse_missing_name');
        if (!payload.ma_kho) payload.ma_kho = await makeWarehouseCode();
        payload.cua_hang_id = storeId;
        const data = await Kho.create(payload);
        return respond(req, res, storeId, { data, code: 'warehouse_created', message: 'Đã tạo kho.' });
    } catch (error) {
        return handleError(req, res, next, storeId, error);
    }
};

const updateWarehouse = async function(req, res, next) {
    const storeId = normalizeIdParam(req.params && req.params.id);
    try {
        assertWarehouseManagement(req, storeId);
        const payload = normalizeWarehousePayload(req.body);
        if (!payload.ten_kho) throw warehouseError('Vui lòng nhập tên kho.', 400, 'warehouse_missing_name');
        if (!payload.ma_kho) delete payload.ma_kho;
        if (!Object.prototype.hasOwnProperty.call(req.body || {}, 'trang_thai')) delete payload.trang_thai;
        else if (!['active', 'inactive'].includes(req.body.trang_thai)) {
            throw warehouseError('Trạng thái kho không hợp lệ.', 400, 'warehouse_invalid');
        }
        const result = await mutateWarehouse({
            warehouseId: normalizeIdParam(req.params && req.params.warehouseId), storeId,
            operation: 'update', payload
        });
        return respond(req, res, storeId, result);
    } catch (error) {
        return handleError(req, res, next, storeId, error);
    }
};

const removeWarehouse = async function(req, res, next) {
    const storeId = normalizeIdParam(req.params && req.params.id);
    try {
        assertWarehouseManagement(req, storeId);
        const result = await mutateWarehouse({
            warehouseId: normalizeIdParam(req.params && req.params.warehouseId), storeId, operation: 'remove'
        });
        return respond(req, res, storeId, result);
    } catch (error) {
        return handleError(req, res, next, storeId, error);
    }
};

module.exports = {
    addWarehouse,
    updateWarehouse,
    removeWarehouse
};
