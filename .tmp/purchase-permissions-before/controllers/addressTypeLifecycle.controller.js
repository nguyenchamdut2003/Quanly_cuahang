const lifecycle = require('../services/addressTypeLifecycle.service');
const { assertAddressTypeManagement } = require('../utils/addressTypePermission');

// One HTTP adapter for the shared KH/NCC catalog. The catalog has no store owner;
// its usage must always include both address collections across all stores.
function createAddressTypeController({ basePath, parameter }) {
    const idOf = req => String(req.params && req.params[parameter] || '').trim();
    const wantsJson = req => Boolean(req.xhr || /application\/json/i.test(String(req.headers && req.headers.accept || ''))
        || String(req.headers && req.headers['x-requested-with'] || '').toLowerCase() === 'xmlhttprequest');
    async function lists() {
        const all = await lifecycle.loadAddressTypes({ includeInactive: true, withUsage: true });
        return { addressTypes: all.filter(type => type.trang_thai === 'active'), addressTypeManagement: all, addressTypesAll: all };
    }
    function fail(req, res, next, error) {
        if (error && error.code === 11000) error = Object.assign(new Error('Loại địa chỉ đã tồn tại, kể cả trong danh sách Ngừng sử dụng.'), { status: 409, code: 'duplicate_address_type' });
        const status = error.status || error.statusCode || 500;
        const message = status < 500 || status === 503 ? error.message : 'Không thể xử lý loại địa chỉ. Vui lòng thử lại.';
        if (wantsJson(req) || status === 401 || status === 403) return res.status(status).json({ success: false, code: error.code, message, reasons: error.reasons || [] });
        if (status < 500 || status === 503) return res.redirect(basePath + '?' + new URLSearchParams({ error: error.code || 'address_type_failed', message }));
        return next(error);
    }
    async function success(req, res, result, code) {
        if (wantsJson(req)) return res.json({ success: true, ...result, ...await lists() });
        return res.redirect(basePath + '?' + new URLSearchParams({ success: code, message: result.message }));
    }
    async function mutate(req, res, next, operation) {
        try {
            assertAddressTypeManagement(req);
            const result = await lifecycle.mutateAddressType({ addressTypeId: idOf(req), operation, payload: req.body || {} });
            return await success(req, res, result, 'address_type_' + (result.action === 'delete' ? 'deleted' : result.action === 'deactivate' ? 'deactivated' : operation === 'reactivate' ? 'reactivated' : 'updated'));
        } catch (error) { return fail(req, res, next, error); }
    }
    return {
        listAddressTypes: async (req, res, next) => {
            try { assertAddressTypeManagement(req); return res.json({ success: true, ...await lists() }); }
            catch (error) { return fail(req, res, next, error); }
        },
        previewAddressType: async (req, res, next) => {
            try {
                assertAddressTypeManagement(req);
                return res.json({ success: true, ...await lifecycle.inspectAddressTypeUsage({ addressTypeId: idOf(req) }) });
            } catch (error) { return fail(req, res, next, error); }
        },
        addAddressType: async (req, res, next) => {
            try {
                assertAddressTypeManagement(req);
                const data = await lifecycle.createAddressType(req.body || {});
                return await success(req, res, { data, action: 'create', selectedId: String(data._id), selectedCode: data.ma_loai,
                    message: 'Đã thêm loại địa chỉ.' }, 'created_address_type');
            } catch (error) { return fail(req, res, next, error); }
        },
        updateAddressType: (req, res, next) => mutate(req, res, next, 'update'),
        removeAddressType: (req, res, next) => mutate(req, res, next, 'remove'),
        reactivateAddressType: (req, res, next) => mutate(req, res, next, 'reactivate')
    };
}

module.exports = { createAddressTypeController };
