const { shouldRespondJson } = require('../helpers/common.helper');
const { assertProductManagement, productError } = require('../../../utils/productPermission');
const { inspectProductGroupUsage, loadProductGroups, createProductGroup, mutateProductGroup } = require('../../../services/productGroupLifecycle.service');

function managementStore(req, write = false) {
    const storeId = assertProductManagement(req);
    if (write && req.storeHistory) throw productError('Đang tra cứu lịch sử; không thể thay đổi nhóm hàng.', 403, 'group_history_read_only');
    return storeId;
}

async function lists(storeId, req) {
    const withUsage = String(req && req.query && req.query.lightweight || '') !== '1'
        && String(req && req.headers && req.headers['x-kv-lightweight'] || '') !== '1';
    const managementGroups = await loadProductGroups({ storeId, includeInactive: true, withUsage });
    return { groups: managementGroups.filter(group => group.trang_thai === 'active'), managementGroups };
}

function failure(req, res, next, error) {
    if (error && (error.status || error.statusCode)) {
        const status = error.status || error.statusCode;
        if (shouldRespondJson(req) || status === 401 || status === 403) return res.status(status).json({ success: false, code: error.code, message: error.message });
        return res.redirect('/hang-hoa?' + new URLSearchParams({ error: error.code || 'group_failed', message: error.message }));
    }
    return next(error);
}

async function listGroups(req, res, next) {
    try { return res.json({ success: true, ...await lists(managementStore(req), req) }); }
    catch (error) { return failure(req, res, next, error); }
}

async function groupDeletionPreview(req, res, next) {
    try {
        const inspection = await inspectProductGroupUsage({ groupId: req.params.groupId, storeId: managementStore(req) });
        return res.json({ success: true, data: inspection, inspection });
    } catch (error) { return failure(req, res, next, error); }
}

async function addGroup(req, res, next) {
    try {
        const storeId = managementStore(req, true);
        const data = await createProductGroup(req.body || {}, { storeId });
        const message = `Đã thêm nhóm hàng "${data.ten_nhom_hang}".`;
        if (shouldRespondJson(req)) return res.json({ success: true, action: 'create', message, data, selectedId: String(data._id), ...await lists(storeId, req) });
        return res.redirect('/hang-hoa?' + new URLSearchParams({ success: 'product_group_created', message }));
    } catch (error) { return failure(req, res, next, error); }
}

function mutation(operation) {
    return async function(req, res, next) {
        try {
            const storeId = managementStore(req, true);
            const result = await mutateProductGroup({ groupId: req.params.groupId, storeId, operation, payload: req.body || {} });
            if (shouldRespondJson(req)) return res.json({ success: true, ...result,
                ...(result.data && operation !== 'remove' ? { selectedId: String(result.data._id) } : {}), ...await lists(storeId, req) });
            return res.redirect('/hang-hoa?' + new URLSearchParams({ success: 'product_group_' + result.action, message: result.message }));
        } catch (error) { return failure(req, res, next, error); }
    };
}

module.exports = { addGroup, updateGroup: mutation('update'), removeGroup: mutation('remove'),
    reactivateGroup: mutation('reactivate'), listGroups, groupDeletionPreview };
