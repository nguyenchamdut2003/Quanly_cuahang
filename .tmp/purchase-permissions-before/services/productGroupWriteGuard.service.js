const mongoose = require('mongoose');

const ref = value => String(value && value._id || value || '');
const error = (message, code = 'product_group_invalid', status = 400) =>
    Object.assign(new Error(message), { code, status, statusCode: status });

function productGroupReferencePaths(schema, prefix = '') {
    const paths = [];
    if (!schema || typeof schema.eachPath !== 'function') return paths;
    schema.eachPath((name, type) => {
        const target = type.options && type.options.ref || type.caster && type.caster.options && type.caster.options.ref
            || type.$embeddedSchemaType && type.$embeddedSchemaType.options && type.$embeddedSchemaType.options.ref
            || type.embeddedSchemaType && type.embeddedSchemaType.options && type.embeddedSchemaType.options.ref;
        if (target === 'NhomHang') paths.push(prefix + name);
        if (type.schema) paths.push(...productGroupReferencePaths(type.schema, prefix + name + '.'));
    });
    return paths;
}

function productGroupRelatedSchema(schema) { return productGroupReferencePaths(schema).length > 0; }
function productGroupUpdateRelevant(schema, update) {
    if (!productGroupRelatedSchema(schema)) return false;
    if (Array.isArray(update)) return true;
    const paths = productGroupReferencePaths(schema);
    return Object.entries(update || {}).some(([key, value]) => {
        const fields = key.startsWith('$') ? Object.keys(value || {}) : [key];
        return fields.some(field => field === 'cua_hang_id' || paths.some(path => field === path || field.startsWith(path + '.') || path.startsWith(field + '.')))
            || key === '$rename' && Object.values(value || {}).some(field => paths.includes(field));
    });
}

function groupModel(options = {}) {
    return options.models && options.models.NhomHang || (options.connection && options.connection.model('NhomHang'))
        || require('../models/kiot.model').NhomHang;
}

async function validateProductGroupAssignment(options = {}) {
    const groupId = ref(options.groupId);
    const previousId = ref(options.previousGroupId);
    const unchanged = !options.isNew && groupId === previousId;
    if (!groupId) return { group: null, unchanged };
    if (!mongoose.isObjectIdOrHexString(groupId)) throw error('Nhóm hàng không hợp lệ.');
    let query = groupModel(options).findById(groupId);
    if (options.session) query = query.session(options.session);
    const group = await query.lean();
    if (!group) {
        if (unchanged) return { group: null, unchanged, legacy: true };
        throw error('Nhóm hàng không còn tồn tại. Vui lòng chọn nhóm hợp lệ.', 'product_group_not_found', 404);
    }
    if (!unchanged && ref(group.cua_hang_id) && options.storeId && ref(group.cua_hang_id) !== ref(options.storeId)) {
        throw error('Nhóm hàng không thuộc cửa hàng đang làm việc.', 'product_group_not_found', 404);
    }
    if (!unchanged && group.trang_thai !== 'active') {
        throw error(`Nhóm hàng "${group.ten_nhom_hang}" đã Ngừng sử dụng. Vui lòng chọn nhóm đang hoạt động.`, 'product_group_inactive', 409);
    }
    return { group, unchanged };
}

async function lockProductGroupForWrite({ groupId, storeId, session, connection = mongoose.connection,
    requireActive = true, allowMissing = false }) {
    if (!session || !session.inTransaction()) throw error('Thao tác nhóm hàng cần transaction MongoDB.', 'product_group_transaction_required', 503);
    groupId = ref(groupId);
    if (!mongoose.isObjectIdOrHexString(groupId)) throw error('Nhóm hàng không hợp lệ.');
    const filter = { _id: groupId };
    if (storeId) filter.$or = [{ cua_hang_id: storeId }, { cua_hang_id: null }];
    if (requireActive) filter.trang_thai = 'active';
    const Model = connection.model('NhomHang');
    const group = await Model.findOneAndUpdate(filter, { $inc: { __v: 1 } }, { session, returnDocument: 'after', timestamps: false });
    if (!group && allowMissing && !requireActive) return null;
    if (!group) throw error(requireActive
        ? 'Nhóm hàng không còn tồn tại, không thuộc cửa hàng hoặc đã Ngừng sử dụng. Vui lòng chọn lại nhóm.'
        : 'Không tìm thấy nhóm hàng trong phạm vi cửa hàng.', requireActive ? 'product_group_inactive' : 'product_group_not_found', requireActive ? 409 : 404);
    return group;
}

function valuesAtPath(row, path) {
    const parts = path.split('.');
    function walk(value, index) {
        if (Array.isArray(value)) return value.flatMap(item => walk(item, index));
        if (index === parts.length) return value == null ? [] : [value];
        return value == null ? [] : walk(value[parts[index]], index + 1);
    }
    return walk(row, 0);
}

async function guardProductGroupRows({ model, rows, session, isNew = false, update, replacement = false }) {
    const paths = productGroupReferencePaths(model.schema);
    if (!paths.length) return;
    for (const [from, to] of Object.entries(update && update.$rename || {})) {
        if (paths.includes(from) || paths.includes(to)) throw error('Không được đổi tên trường liên kết nhóm hàng.', 'product_group_reference_invalid', 409);
    }
    const scopes = new Map();
    for (const row of rows) {
        const previous = !isNew && row._id ? await model.findById(row._id).session(session).lean() : null;
        for (const path of paths) {
            if (replacement && valuesAtPath(previous, path).length && !valuesAtPath(update, path).length) {
                throw error('Khi thay thế hàng hóa phải giữ rõ phân loại nhóm hiện tại.', 'product_group_reference_invalid', 409);
            }
            const previousIds = new Set(valuesAtPath(previous, path).map(ref));
            for (const groupId of valuesAtPath(row, path).map(ref).filter(Boolean)) {
                const unchanged = !isNew && Boolean(previous) && previousIds.has(groupId)
                    && ref(previous.cua_hang_id) === ref(row.cua_hang_id);
                if (!mongoose.isObjectIdOrHexString(groupId)) {
                    if (unchanged) continue;
                    throw error('Nhóm hàng không hợp lệ.');
                }
                // Existing inactive/legacy classifications remain untouched on
                // metadata edits. New references always fence the active row.
                const scope = { groupId, storeId: unchanged ? undefined : row.cua_hang_id,
                    requireActive: !unchanged, allowMissing: unchanged };
                const key = groupId + ':' + ref(scope.storeId);
                const old = scopes.get(key);
                if (!old || scope.requireActive) scopes.set(key, scope);
            }
        }
    }
    for (const key of [...scopes.keys()].sort()) await lockProductGroupForWrite({ ...scopes.get(key), session, connection: model.db });
}

module.exports = { productGroupError: error, productGroupReferencePaths, productGroupRelatedSchema,
    productGroupUpdateRelevant, validateProductGroupAssignment, lockProductGroupForWrite, guardProductGroupRows };
