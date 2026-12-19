const { NhaCungCap, makeSupplierCode, normalizeIdList, normalizeIdParam,
    normalizeSupplierPayload, shouldRespondJson } = require('./helpers/common.helper');
const { mutateSupplier } = require('../../services/supplierLifecycle.service');
const { assertSupplierManagement, supplierError } = require('../../utils/supplierPermission');

function respond(req, res, result, error) {
    const status = error ? error.status || error.statusCode || 500 : 200;
    if (shouldRespondJson(req) || status === 401 || status === 403) {
        return res.status(status).json(error ? { success: false, code: error.code, message: error.message,
            reasons: error.reasons || error.blockers || [] } : { success: true, ...result });
    }
    const code = error ? (/^supplier_/.test(error.code || '') ? error.code : 'supplier_failed') : result.code;
    const params = new URLSearchParams({ [error ? 'error' : 'success']: code || 'supplier_updated', message: error ? error.message : result.message });
    if (result && result.counts) for (const [name, count] of Object.entries(result.counts)) params.set(name, String(count));
    const supplierId = normalizeIdParam(req.params && req.params.id);
    const anchor = supplierId && (!result || result.action !== 'delete') ? '#s-' + encodeURIComponent(supplierId) : '';
    return res.redirect('/nha-cung-cap?' + params + anchor);
}

function handleError(req, res, next, error) {
    if (error && error.code === 11000) error = supplierError('Mã nhà cung cấp đã tồn tại.', 409, 'supplier_duplicate_code');
    if (error && (error.status || error.statusCode)) return respond(req, res, null, error);
    return next(error);
}

exports.add = async function(req, res, next) {
    try {
        assertSupplierManagement(req);
        const payload = normalizeSupplierPayload(req.body);
        if (!payload.ten_ncc) return res.redirect('/nha-cung-cap?mode=create&error=missing_name');
        if (!payload.ma_ncc) payload.ma_ncc = await makeSupplierCode();
        const supplier = await NhaCungCap.create(payload);
        return res.redirect('/nha-cung-cap?success=created#s-' + String(supplier._id));
    } catch (error) { return handleError(req, res, next, error); }
};

exports.update = async function(req, res, next) {
    try {
        const storeId = assertSupplierManagement(req);
        if (Object.hasOwn(req.body || {}, 'trang_thai') && !['active', 'inactive'].includes(req.body.trang_thai)) {
            throw supplierError('Trạng thái nhà cung cấp không hợp lệ.', 400, 'supplier_invalid');
        }
        const payload = normalizeSupplierPayload(req.body, { preserveStatus: true });
        if (!payload.ten_ncc) throw supplierError('Vui lòng nhập tên nhà cung cấp.', 400, 'supplier_missing_name');
        if (!payload.ma_ncc) delete payload.ma_ncc;
        const result = await mutateSupplier({ supplierId: normalizeIdParam(req.params && req.params.id), storeId, operation: 'update', payload });
        return respond(req, res, result);
    } catch (error) { return handleError(req, res, next, error); }
};

exports.remove = async function(req, res, next) {
    try {
        const storeId = assertSupplierManagement(req);
        const result = await mutateSupplier({ supplierId: normalizeIdParam(req.params && req.params.id), storeId, operation: 'remove' });
        return respond(req, res, result);
    } catch (error) { return handleError(req, res, next, error); }
};

exports.removeSelected = async function(req, res, next) {
    try {
        const storeId = assertSupplierManagement(req);
        const ids = [...new Set(normalizeIdList(req.body && req.body.ids))];
        if (!ids.length) throw supplierError('Vui lòng chọn nhà cung cấp cần xử lý.', 400, 'supplier_no_selection');
        const results = [], counts = { deleted: 0, deactivated: 0, blocked: 0 };
        for (const supplierId of ids) {
            try {
                const result = await mutateSupplier({ supplierId, storeId, operation: 'remove' });
                const row = result.data || result.supplier || {};
                results.push({ supplierId, name: row.ten_ncc || result.name || supplierId,
                    action: result.action, message: result.message, reasons: [] });
                if (result.action === 'delete') counts.deleted++;
                else counts.deactivated++;
            } catch (error) {
                counts.blocked++;
                results.push({ supplierId, name: supplierId, action: 'blocked', code: error.code,
                    message: error.status || error.statusCode ? error.message : 'Không thể xử lý nhà cung cấp này. Vui lòng thử lại.',
                    reasons: error.reasons || error.blockers || [] });
            }
        }
        const message = `Đã xóa ${counts.deleted} NCC chưa sử dụng, ngừng hoạt động ${counts.deactivated} NCC; ${counts.blocked} NCC bị chặn.`;
        if (!shouldRespondJson(req) && req.session) req.session.supplierLifecycleResults = results;
        return respond(req, res, { code: 'supplier_bulk_processed', message, counts, results });
    } catch (error) { return handleError(req, res, next, error); }
};
