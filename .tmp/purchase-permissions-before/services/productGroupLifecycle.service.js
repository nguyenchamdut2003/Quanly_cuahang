const mongoose = require('mongoose');
const { productGroupError: error, productGroupReferencePaths, lockProductGroupForWrite } = require('./productGroupWriteGuard.service');

const ref = value => String(value && value._id || value || '');
const name = value => String(value || '').trim();
const key = value => name(value).toLowerCase();

function createProductGroupLifecycleService(models, supplied = {}) {
    const Model = models.NhomHang;
    const adapters = { lockProductGroupForWrite,
        lockStoreForWrite: (...args) => require('./warehouseWriteGuard.service').lockStoreForWrite(...args), ...supplied };
    if (!Model || !models.HangHoa && !(Model.db && Model.db.models && Model.db.models.HangHoa)) {
        throw error('Chưa cấu hình đầy đủ danh mục nhóm hàng và hàng hóa.', 'product_group_configuration', 503);
    }
    const queryWithSession = (query, session) => session ? query.session(session) : query;
    const access = (groupId, storeId) => ({ _id: groupId, $or: [{ cua_hang_id: storeId }, { cua_hang_id: null }] });
    function validStore(storeId) {
        if (!mongoose.isObjectIdOrHexString(storeId)) throw error('Vui lòng chọn cửa hàng làm việc hợp lệ.', 'product_group_forbidden', 403);
    }
    function validIds(groupId, storeId) {
        validStore(storeId);
        if (!mongoose.isObjectIdOrHexString(groupId)) throw error('Nhóm hàng không hợp lệ.');
    }
    async function transaction(work, session) {
        try {
            if (session) {
                if (!session.inTransaction()) throw error('Thao tác nhóm hàng cần transaction MongoDB.', 'product_group_transaction_required', 503);
                return await work(session);
            }
            return await Model.db.transaction(work, { readConcern: { level: 'snapshot' }, writeConcern: { w: 'majority' } });
        } catch (cause) {
            if (cause.code === 11000) throw error('Mã nhóm hàng đã tồn tại, kể cả nhóm đã Ngừng sử dụng.', 'duplicate_product_group', 409);
            if ([20, 303].includes(cause.code) || /Transaction numbers are only allowed|does not support transactions/i.test(cause.message || '')) {
                throw error('MongoDB cần hỗ trợ transaction (replica set) để thay đổi nhóm hàng an toàn.', 'product_group_transaction_required', 503);
            }
            throw cause;
        }
    }
    async function usageFor(groupId, session) {
        const seen = new Set();
        const usage = { products: 0, other: 0, total: 0, dependencies: [] };
        const ids = [new mongoose.Types.ObjectId(ref(groupId)), ref(groupId)];
        for (const [modelName, Source] of Object.entries({ ...(Model.db && Model.db.models || {}), ...models })) {
            if (!Source || !Source.schema || !Source.collection || seen.has(Source.collection.name)) continue;
            const paths = productGroupReferencePaths(Source.schema);
            if (!paths.length) continue;
            seen.add(Source.collection.name);
            let aggregate = Source.aggregate([{ $match: { $or: paths.map(path => ({ [path]: { $in: ids } })) } }, { $count: 'count' }]);
            if (session) aggregate = aggregate.session(session);
            const rows = await aggregate;
            const count = Number(rows[0] && rows[0].count || 0);
            if (!count) continue;
            if (modelName === 'HangHoa' || Source.collection.name === 'hang_hoa') usage.products += count;
            else usage.other += count;
            usage.dependencies.push({ model: modelName, collection: Source.collection.name, count });
        }
        usage.total = usage.products + usage.other;
        return usage;
    }
    async function inspectProductGroupUsage({ groupId, storeId, session } = {}) {
        validIds(groupId, storeId);
        const group = await queryWithSession(Model.findOne(access(groupId, storeId)), session).lean();
        if (!group) throw error('Không tìm thấy nhóm hàng trong phạm vi cửa hàng.', 'product_group_not_found', 404);
        const usage = await usageFor(group._id, session);
        const action = usage.total ? 'deactivate' : 'delete';
        return { ...group, groupId: ref(group._id), name: group.ten_nhom_hang, status: group.trang_thai,
            usage, action, canDelete: action === 'delete', canDeactivate: group.trang_thai !== 'inactive',
            canReactivate: group.trang_thai === 'inactive',
            message: usage.products ? `Nhóm "${group.ten_nhom_hang}" đang được ${usage.products} sản phẩm sử dụng. Hệ thống sẽ ngừng sử dụng nhóm này nhưng giữ nguyên phân loại của các sản phẩm hiện có.`
                : usage.other ? `Nhóm "${group.ten_nhom_hang}" còn ${usage.other} dữ liệu phụ thuộc cần giữ. Hệ thống sẽ ngừng sử dụng nhóm và giữ nguyên dữ liệu hiện có.`
                    : `Bạn có chắc muốn xóa vĩnh viễn nhóm "${group.ten_nhom_hang}"? Thao tác này không thể hoàn tác.` };
    }
    async function loadProductGroups({ storeId, includeInactive = false, withUsage = false, session } = {}) {
        validStore(storeId);
        const filter = { $or: [{ cua_hang_id: storeId }, { cua_hang_id: null }] };
        if (!includeInactive) filter.trang_thai = 'active';
        const groups = await queryWithSession(Model.find(filter).sort({ ten_nhom_hang: 1 }), session).lean();
        if (!withUsage) return groups;
        const result = [];
        for (const group of groups) result.push(await inspectProductGroupUsage({ groupId: group._id, storeId, session }));
        return result;
    }
    async function duplicate(groupName, storeId, group, session) {
        const scope = group && !group.cua_hang_id ? {} : { $or: [{ cua_hang_id: storeId }, { cua_hang_id: null }] };
        const rows = await queryWithSession(Model.find(scope), session).lean();
        return rows.some(row => ref(row._id) !== ref(group && group._id) && key(row.ten_nhom_hang) === key(groupName));
    }
    async function createProductGroup(payload = {}, { storeId, session } = {}) {
        validStore(storeId);
        const groupName = name(payload.ten_nhom_hang);
        if (!groupName) throw error('Vui lòng nhập tên nhóm hàng.');
        return transaction(async currentSession => {
            await adapters.lockStoreForWrite(storeId, currentSession, Model.db, true);
            if (await duplicate(groupName, storeId, null, currentSession)) throw error('Tên nhóm hàng đã tồn tại trong cửa hàng này, kể cả nhóm đã Ngừng sử dụng.', 'duplicate_product_group', 409);
            let code = name(payload.ma_nhom_hang).toUpperCase();
            if (!code) {
                const groups = await queryWithSession(Model.find({ ma_nhom_hang: /^NH\d+$/ }).select('ma_nhom_hang'), currentSession).lean();
                const max = groups.reduce((value, row) => Math.max(value, Number(String(row.ma_nhom_hang).slice(2)) || 0), 0);
                code = 'NH' + String(max + 1).padStart(4, '0');
            }
            const created = (await Model.create([{ cua_hang_id: storeId, ma_nhom_hang: code,
                ten_nhom_hang: groupName, mo_ta: name(payload.mo_ta), trang_thai: 'active' }], { session: currentSession }))[0];
            return created;
        }, session);
    }
    async function mutateProductGroup({ groupId, storeId, operation = 'remove', payload = {}, session } = {}) {
        validIds(groupId, storeId);
        if (!['remove', 'update', 'reactivate'].includes(operation)) throw error('Thao tác nhóm hàng không hợp lệ.');
        return transaction(async currentSession => {
            await adapters.lockStoreForWrite(storeId, currentSession, Model.db, true);
            const current = await queryWithSession(Model.findOne(access(groupId, storeId)), currentSession).lean();
            if (!current) throw error('Không tìm thấy nhóm hàng trong phạm vi cửa hàng.', 'product_group_not_found', 404);
            await adapters.lockProductGroupForWrite({ groupId, storeId, session: currentSession, connection: Model.db, requireActive: false });
            const inspection = await inspectProductGroupUsage({ groupId, storeId, session: currentSession });
            if (operation === 'remove' && inspection.canDelete) {
                const result = await Model.deleteOne({ _id: groupId }, { session: currentSession });
                if (result.deletedCount !== 1) throw error('Nhóm hàng đã thay đổi. Vui lòng tải lại.', 'product_group_conflict', 409);
                return { ...inspection, action: 'delete', data: null, message: `Đã xóa nhóm hàng "${current.ten_nhom_hang}".` };
            }
            const changes = {};
            let action = operation;
            if (operation === 'reactivate') changes.trang_thai = 'active';
            else if (operation === 'remove') { changes.trang_thai = 'inactive'; action = 'deactivate'; }
            else {
                if (Object.hasOwn(payload, 'ma_nhom_hang') && name(payload.ma_nhom_hang) !== String(current.ma_nhom_hang || '')) throw error('Không thể thay mã nhóm hàng đã tạo.', 'product_group_code_immutable', 409);
                if (Object.hasOwn(payload, 'ten_nhom_hang')) {
                    changes.ten_nhom_hang = name(payload.ten_nhom_hang);
                    if (!changes.ten_nhom_hang) throw error('Vui lòng nhập tên nhóm hàng.');
                    if (await duplicate(changes.ten_nhom_hang, storeId, current, currentSession)) throw error('Tên nhóm hàng đã tồn tại trong cửa hàng này, kể cả nhóm đã Ngừng sử dụng.', 'duplicate_product_group', 409);
                }
                if (Object.hasOwn(payload, 'mo_ta')) changes.mo_ta = name(payload.mo_ta);
                if (Object.hasOwn(payload, 'trang_thai')) {
                    if (!['active', 'inactive'].includes(payload.trang_thai)) throw error('Trạng thái nhóm hàng không hợp lệ.');
                    if (payload.trang_thai === 'active' && current.trang_thai === 'inactive') throw error('Vui lòng dùng thao tác Kích hoạt lại để sử dụng nhóm này.', 'product_group_reactivation_required', 409);
                    changes.trang_thai = payload.trang_thai;
                }
                action = changes.trang_thai === 'inactive' && current.trang_thai !== 'inactive' ? 'deactivate' : 'update';
            }
            const updated = await Model.findOneAndUpdate(access(groupId, storeId), { $set: changes }, { session: currentSession, returnDocument: 'after', runValidators: true });
            if (!updated) throw error('Nhóm hàng đã thay đổi. Vui lòng tải lại.', 'product_group_conflict', 409);
            const groupName = updated.ten_nhom_hang;
            return { ...inspection, action, data: updated, name: groupName, status: updated.trang_thai,
                trang_thai: updated.trang_thai, canReactivate: updated.trang_thai === 'inactive',
                canDeactivate: updated.trang_thai !== 'inactive', message: action === 'reactivate' ? `Đã kích hoạt lại nhóm hàng "${groupName}".`
                : action === 'deactivate' ? inspection.usage.products
                    ? `Nhóm "${groupName}" đang được ${inspection.usage.products} sản phẩm sử dụng. Đã chuyển sang Ngừng sử dụng.`
                    : `Đã ngừng sử dụng nhóm hàng "${groupName}"; dữ liệu liên kết được giữ nguyên.`
                    : `Đã cập nhật nhóm hàng "${groupName}".` };
        }, session);
    }
    return { inspectProductGroupUsage, loadProductGroups, createProductGroup, mutateProductGroup };
}

const currentService = () => createProductGroupLifecycleService(require('../models/kiot.model'));
module.exports = { createProductGroupLifecycleService,
    inspectProductGroupUsage: options => currentService().inspectProductGroupUsage(options),
    loadProductGroups: options => currentService().loadProductGroups(options),
    createProductGroup: (payload, options) => currentService().createProductGroup(payload, options),
    mutateProductGroup: options => currentService().mutateProductGroup(options) };
