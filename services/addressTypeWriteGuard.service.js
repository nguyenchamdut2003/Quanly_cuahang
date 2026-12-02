const mongoose = require('mongoose');

const addressCollections = new Set(['dia_chi_khach_hang', 'dia_chi_ncc']);
const codeText = value => value == null ? '' : String(value);
const error = (message, code = 'address_type_invalid', status = 400) =>
    Object.assign(new Error(message), { code, status, statusCode: status });

function addressTypeRelatedSchema(schema) {
    return Boolean(schema && schema.options && addressCollections.has(schema.options.collection));
}

function addressTypeUpdateRelevant(schema, update) {
    return addressTypeRelatedSchema(schema) && Boolean(update);
}

function typeModel(options) {
    if (options.models && options.models.LoaiDiaChiKhachHang) return options.models.LoaiDiaChiKhachHang;
    if (options.connection) return options.connection.model('LoaiDiaChiKhachHang');
    return require('../models/kiot.model').LoaiDiaChiKhachHang;
}

async function readType(Model, code, session) {
    let query = Model.findOne({ ma_loai: code });
    if (session) query = query.session(session);
    return query.lean();
}

// Read-only preflight for controllers/imports before unrelated side effects.
// The write guard below repeats it while holding the category's version fence.
async function validateAddressTypeAssignment(options = {}) {
    const { previousCode, isNew = false, session } = options;
    const code = codeText(options.code);
    const unchanged = !isNew && code === codeText(previousCode);
    if (!code && !unchanged) throw error('Vui lòng chọn loại địa chỉ hợp lệ.', 'address_type_required');
    if (!code && unchanged) return { code, type: null, unchanged, legacy: true };
    const type = await readType(typeModel(options), code, session);
    if (!type) {
        if (unchanged) return { code, type: null, unchanged, legacy: true };
        // Only the reserved default can be initialized by the transactional
        // write guard. This does not change any existing category or address.
        if (code === 'khac') return { code, type: null, unchanged, initializeDefault: true };
        throw error('Loại địa chỉ không tồn tại. Vui lòng tải lại danh sách.', 'address_type_not_found', 409);
    }
    if (!unchanged && type.trang_thai !== 'active') {
        throw error(`Loại địa chỉ "${type.ten_loai || code}" đã Ngừng sử dụng; không thể gán cho địa chỉ mới.`, 'address_type_inactive', 409);
    }
    return { code, type, unchanged };
}

async function lockAddressTypeForWrite({ code, session, connection = mongoose.connection, requireActive = true, allowMissing = false }) {
    if (!session || !session.inTransaction()) throw error('Thao tác loại địa chỉ cần transaction MongoDB.', 'address_type_transaction_required', 503);
    const Model = typeModel({ connection });
    const filter = { ma_loai: code };
    if (requireActive) filter.trang_thai = 'active';
    let type = await Model.findOneAndUpdate(filter, { $inc: { __v: 1 } }, { session, returnDocument: 'after', timestamps: false });
    if (!type && code === 'khac') {
        const current = await readType(Model, code, session);
        if (!current) type = await Model.findOneAndUpdate({ ma_loai: 'khac' }, {
            $setOnInsert: { ma_loai: 'khac', ten_loai: 'Khác', trang_thai: 'active' }, $inc: { __v: 1 }
        }, { session, upsert: true, returnDocument: 'after', runValidators: true, timestamps: false });
    }
    if (!type && allowMissing && !requireActive) return null;
    if (!type) throw error(requireActive
        ? 'Loại địa chỉ không tồn tại hoặc đã Ngừng sử dụng. Vui lòng tải lại danh sách.'
        : 'Không tìm thấy loại địa chỉ.', requireActive ? 'address_type_inactive' : 'address_type_not_found', requireActive ? 409 : 404);
    return type;
}

async function guardAddressTypeRows({ model, rows, session, isNew = false, update, replacement = false }) {
    if (!addressCollections.has(model.collection.name)) return;
    for (const operator of ['$unset', '$rename']) {
        const changes = update && update[operator] || {};
        if (Object.hasOwn(changes, 'loai_dia_chi') || operator === '$rename' && Object.values(changes).includes('loai_dia_chi')) {
            throw error('Không được bỏ hoặc đổi tên trường loại địa chỉ.', 'address_type_reference_invalid', 409);
        }
    }
    const scopes = [];
    for (const row of rows) {
        const previous = !isNew && row._id ? await model.findById(row._id).select('loai_dia_chi').session(session).lean() : null;
        if (replacement && !Object.hasOwn(update || {}, 'loai_dia_chi')) {
            throw error('Khi thay thế địa chỉ phải giữ rõ loại địa chỉ hiện tại.', 'address_type_required');
        }
        const code = codeText(row.loai_dia_chi);
        const unchanged = !isNew && Boolean(previous) && code === codeText(previous.loai_dia_chi);
        if (!code) {
            if (unchanged) continue;
            throw error('Vui lòng chọn loại địa chỉ hợp lệ.', 'address_type_required');
        }
        scopes.push({ code, requireActive: !unchanged, allowMissing: unchanged });
    }
    // Stable ordering for batches that reference several shared categories.
    scopes.sort((left, right) => left.code.localeCompare(right.code));
    for (const scope of scopes) await lockAddressTypeForWrite({ ...scope, session, connection: model.db });
}

module.exports = { addressTypeRelatedSchema, addressTypeUpdateRelevant, guardAddressTypeRows,
    lockAddressTypeForWrite, validateAddressTypeAssignment, addressTypeError: error };
