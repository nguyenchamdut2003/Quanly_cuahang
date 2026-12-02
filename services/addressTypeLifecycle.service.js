const mongoose = require('mongoose');
const { addressTypeError, lockAddressTypeForWrite, validateAddressTypeAssignment } = require('./addressTypeWriteGuard.service');

const ref = value => String(value && value._id || value || '');
const lookupText = value => String(value || '').normalize('NFC').trim().replace(/\s+/g, ' ').toLowerCase();
const nameText = value => String(value || '').normalize('NFC').trim().replace(/\s+/g, ' ');
const isDefault = value => lookupText(value) === 'khac';
function normalizeAddressTypeCode(value) {
    return String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[đĐ]/g, 'd')
        .replace(/[^a-zA-Z0-9]+/g, '_').replace(/^_+|_+$/g, '').toLowerCase() || 'loai_dia_chi';
}

function createAddressTypeLifecycleService(models, adapters = {}) {
    const Model = models.LoaiDiaChiKhachHang;
    const SupplierAddresses = models.DiaChiNcc || models.DiaChiNhaCungCap || models.DiaChiDoiTuong;
    const CustomerAddresses = models.DiaChiKhachHang;
    if (!Model || !SupplierAddresses || !CustomerAddresses) throw addressTypeError('Chưa cấu hình đầy đủ dữ liệu loại địa chỉ.', 'address_type_configuration', 503);
    const fence = adapters.lockAddressTypeForWrite || lockAddressTypeForWrite;
    const toQuery = (query, session) => session ? query.session(session) : query;
    function validateId(addressTypeId) {
        if (!mongoose.isObjectIdOrHexString(addressTypeId)) throw addressTypeError('Loại địa chỉ không hợp lệ.', 'address_type_invalid');
    }
    async function transaction(work, session) {
        try {
            if (session) {
                if (!session.inTransaction()) throw addressTypeError('Thao tác loại địa chỉ cần transaction MongoDB.', 'address_type_transaction_required', 503);
                return await work(session);
            }
            return await Model.db.transaction(work, { readConcern: { level: 'snapshot' }, writeConcern: { w: 'majority' } });
        } catch (error) {
            if (error.code === 11000) throw addressTypeError('Mã hoặc tên loại địa chỉ đã tồn tại, kể cả loại đã Ngừng sử dụng.', 'duplicate_address_type', 409);
            if ([20, 303].includes(error.code) || /Transaction numbers are only allowed|does not support transactions/i.test(error.message || '')) {
                throw addressTypeError('MongoDB cần hỗ trợ transaction (replica set) để thay đổi loại địa chỉ an toàn.', 'address_type_transaction_required', 503);
            }
            throw error;
        }
    }
    async function lockCatalog(session) {
        // Reuse the existing protected default row to serialize duplicate
        // code/name decisions; no lock collection or schema is introduced.
        const row = await Model.findOneAndUpdate({ ma_loai: 'khac' }, {
            $setOnInsert: { ma_loai: 'khac', ten_loai: 'Khác', trang_thai: 'active' }, $inc: { __v: 1 }
        }, { session, upsert: true, returnDocument: 'after', runValidators: true, timestamps: false });
        if (!row) throw addressTypeError('Không thể khóa danh mục loại địa chỉ.', 'address_type_conflict', 409);
    }
    async function usageFor(code, session) {
        const customers = await toQuery(CustomerAddresses.countDocuments({ loai_dia_chi: code }), session);
        const suppliers = await toQuery(SupplierAddresses.countDocuments({ loai_dia_chi: code }), session);
        return { customers, suppliers, total: customers + suppliers };
    }
    async function inspectAddressTypeUsage({ addressTypeId, session } = {}) {
        validateId(addressTypeId);
        const type = await toQuery(Model.findById(addressTypeId), session).lean();
        if (!type) throw addressTypeError('Không tìm thấy loại địa chỉ.', 'address_type_not_found', 404);
        if (typeof type.ma_loai !== 'string' || !type.ma_loai.trim()) throw addressTypeError('Loại địa chỉ chưa có mã hợp lệ; cần kiểm tra dữ liệu trước khi xử lý.', 'address_type_code_invalid', 409);
        const usage = await usageFor(type.ma_loai, session);
        const blocked = isDefault(type.ma_loai);
        const reasons = blocked ? [{ code: 'default_address_type', message: 'Không thể xóa hoặc ngừng sử dụng loại địa chỉ mặc định "Khác".' }] : [];
        const action = blocked ? 'blocked' : usage.total ? 'deactivate' : 'delete';
        return { ...type, addressTypeId: ref(type._id), code: type.ma_loai, name: type.ten_loai, status: type.trang_thai,
            usage, action, reasons, isDefault: blocked, canDelete: action === 'delete', canDeactivate: !blocked,
            message: blocked ? reasons[0].message : usage.total
                ? `Loại địa chỉ "${type.ten_loai}" đang được sử dụng tại ${usage.customers} địa chỉ khách hàng và ${usage.suppliers} địa chỉ nhà cung cấp. Các địa chỉ cũ được giữ nguyên.`
                : `Loại địa chỉ "${type.ten_loai}" chưa được sử dụng; có thể xóa vĩnh viễn.` };
    }
    async function loadAddressTypes({ includeInactive = false, withUsage = false, session } = {}) {
        const rows = await toQuery(Model.find(includeInactive ? {} : { trang_thai: 'active' }).sort({ created_at: 1, ma_loai: 1 }), session).lean();
        if (!withUsage) return rows;
        const result = [];
        for (const row of rows) result.push(await inspectAddressTypeUsage({ addressTypeId: row._id, session }));
        return result;
    }
    async function duplicate({ code, name, excludeId, session }) {
        const rows = await toQuery(Model.find({}), session).lean();
        return rows.find(row => (!excludeId || ref(row._id) !== ref(excludeId))
            && (code && lookupText(row.ma_loai) === lookupText(code) || name && lookupText(row.ten_loai) === lookupText(name)));
    }
    async function createAddressType(payload = {}, { session } = {}) {
        const name = nameText(payload.ten_loai);
        if (!name) throw addressTypeError('Vui lòng nhập tên loại địa chỉ.', 'missing_address_type');
        const code = normalizeAddressTypeCode(payload.ma_loai || name);
        return transaction(async currentSession => {
            await lockCatalog(currentSession);
            if (await duplicate({ code, name, session: currentSession })) throw addressTypeError('Mã hoặc tên loại địa chỉ đã tồn tại, kể cả loại đã Ngừng sử dụng.', 'duplicate_address_type', 409);
            return (await Model.create([{ ma_loai: code, ten_loai: name, trang_thai: 'active' }], { session: currentSession }))[0];
        }, session);
    }
    async function mutateAddressType({ addressTypeId, operation = 'remove', payload = {}, session } = {}) {
        validateId(addressTypeId);
        if (!['remove', 'update', 'reactivate'].includes(operation)) throw addressTypeError('Thao tác loại địa chỉ không hợp lệ.', 'address_type_invalid');
        return transaction(async currentSession => {
            await lockCatalog(currentSession);
            const current = await toQuery(Model.findById(addressTypeId), currentSession).lean();
            if (!current) throw addressTypeError('Không tìm thấy loại địa chỉ.', 'address_type_not_found', 404);
            await fence({ code: current.ma_loai, session: currentSession, connection: Model.db, requireActive: false });
            if (Object.hasOwn(payload, 'ma_loai') && String(payload.ma_loai) !== String(current.ma_loai)) throw addressTypeError('Không thể thay mã loại địa chỉ đã tạo.', 'address_type_code_immutable', 409);
            if (isDefault(current.ma_loai) && operation !== 'reactivate') throw addressTypeError(operation === 'update'
                ? 'Không thể sửa loại địa chỉ mặc định "Khác".'
                : 'Không thể xóa hoặc ngừng sử dụng loại địa chỉ mặc định "Khác".', 'default_address_type', 409);
            const inspection = await inspectAddressTypeUsage({ addressTypeId, session: currentSession });
            if (operation === 'remove' && inspection.action === 'delete') {
                const result = await Model.deleteOne({ _id: addressTypeId }, { session: currentSession });
                if (result.deletedCount !== 1) throw addressTypeError('Loại địa chỉ đã thay đổi. Vui lòng tải lại.', 'address_type_conflict', 409);
                return { ...inspection, data: null, action: 'delete', message: `Đã xóa loại địa chỉ "${current.ten_loai}" vì chưa được sử dụng.` };
            }
            const changes = {};
            let action;
            if (operation === 'reactivate') { changes.trang_thai = 'active'; action = 'reactivate'; }
            else if (operation === 'remove') { changes.trang_thai = 'inactive'; action = 'deactivate'; }
            else {
                if (Object.hasOwn(payload, 'ten_loai')) {
                    changes.ten_loai = nameText(payload.ten_loai);
                    if (!changes.ten_loai) throw addressTypeError('Vui lòng nhập tên loại địa chỉ.', 'missing_address_type');
                    if (await duplicate({ name: changes.ten_loai, excludeId: addressTypeId, session: currentSession })) throw addressTypeError('Tên loại địa chỉ đã tồn tại, kể cả loại đã Ngừng sử dụng.', 'duplicate_address_type', 409);
                }
                if (Object.hasOwn(payload, 'trang_thai')) {
                    if (!['active', 'inactive'].includes(payload.trang_thai)) throw addressTypeError('Trạng thái loại địa chỉ không hợp lệ.', 'address_type_invalid');
                    if (payload.trang_thai === 'active' && current.trang_thai === 'inactive') throw addressTypeError('Vui lòng dùng thao tác Kích hoạt lại để sử dụng loại địa chỉ này.', 'address_type_reactivation_required', 409);
                    changes.trang_thai = payload.trang_thai;
                }
                action = changes.trang_thai === 'inactive' && current.trang_thai !== 'inactive' ? 'deactivate' : 'update';
            }
            const data = await Model.findOneAndUpdate({ _id: addressTypeId }, { $set: changes }, { session: currentSession, returnDocument: 'after', runValidators: true });
            if (!data) throw addressTypeError('Loại địa chỉ đã thay đổi. Vui lòng tải lại.', 'address_type_conflict', 409);
            return { ...inspection, status: data.trang_thai, trang_thai: data.trang_thai, data, action,
                message: action === 'reactivate' ? `Đã kích hoạt lại loại địa chỉ "${current.ten_loai}".`
                    : action === 'deactivate' ? `Loại địa chỉ "${current.ten_loai}" đang được sử dụng tại ${inspection.usage.customers} địa chỉ khách hàng và ${inspection.usage.suppliers} địa chỉ nhà cung cấp. Đã chuyển sang Ngừng sử dụng. Các địa chỉ cũ được giữ nguyên.`
                        : `Đã cập nhật loại địa chỉ "${data.ten_loai}".` };
        }, session);
    }
    async function resolveImportAddressType(text, { previousCode, session } = {}) {
        const raw = nameText(text || 'Khác');
        const rows = await loadAddressTypes({ includeInactive: true, session });
        const matched = rows.filter(row => lookupText(row.ma_loai) === lookupText(raw) || lookupText(row.ten_loai) === lookupText(raw));
        if (matched.length > 1) throw addressTypeError('Tên hoặc mã loại địa chỉ trong tệp nhập không rõ ràng.', 'address_type_ambiguous', 409);
        if (matched.length) {
            const type = matched[0];
            await validateAddressTypeAssignment({ code: type.ma_loai, previousCode, isNew: previousCode == null, models, session });
            return type.ma_loai;
        }
        if (lookupText(raw) === 'khac' || lookupText(raw) === 'khác') {
            await transaction(lockCatalog, session);
            return 'khac';
        }
        const created = await createAddressType({ ten_loai: raw }, { session });
        return created.ma_loai;
    }
    return { inspectAddressTypeUsage, loadAddressTypes, createAddressType, mutateAddressType, resolveImportAddressType };
}

let defaultService;
function getDefaultService() {
    if (!defaultService) {
        const { LoaiDiaChiKhachHang } = require('../models/kiot.model');
        defaultService = createAddressTypeLifecycleService(LoaiDiaChiKhachHang.db.models);
    }
    return defaultService;
}
module.exports = { createAddressTypeLifecycleService, normalizeAddressTypeCode, lookupText,
    inspectAddressTypeUsage: options => getDefaultService().inspectAddressTypeUsage(options),
    loadAddressTypes: options => getDefaultService().loadAddressTypes(options),
    createAddressType: (payload, options) => getDefaultService().createAddressType(payload, options),
    mutateAddressType: options => getDefaultService().mutateAddressType(options),
    resolveImportAddressType: (text, options) => getDefaultService().resolveImportAddressType(text, options) };
