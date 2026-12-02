const mongoose = require('mongoose');
const { warehouseError } = require('../utils/warehousePermission');

function createWarehouseLifecycleMutationService({ Kho, inspectWarehouseUsage, lockWarehouseForWrite }) {
    return async function mutateWarehouse({ warehouseId, storeId, operation, payload = {} }) {
        if (!mongoose.isObjectIdOrHexString(warehouseId) || !mongoose.isObjectIdOrHexString(storeId)) {
            throw warehouseError('Kho hoặc cửa hàng không hợp lệ.', 400, 'warehouse_invalid');
        }
        if (!['remove', 'update'].includes(operation)) throw new Error('Invalid warehouse operation');
        try {
            // Ordinary edits and reactivation retain the existing atomic update
            // behavior. Only a transition out of active needs dependency checks.
            if (operation === 'update') {
                const filter = { _id: warehouseId, cua_hang_id: storeId };
                if (payload.trang_thai === 'inactive') filter.trang_thai = 'inactive';
                const data = await Kho.findOneAndUpdate(filter, { $set: payload }, { new: true, runValidators: true });
                if (data) return { action: 'update', data, code: 'warehouse_updated', message: 'Đã cập nhật kho.' };
                if (payload.trang_thai !== 'inactive') {
                    throw warehouseError('Không tìm thấy kho thuộc cửa hàng này.', 404, 'warehouse_not_found');
                }
            }
            return await Kho.db.transaction(async function(session) {
                // Both lifecycle changes and business writers modify this same Kho row.
                // Acquiring the fence before inspecting gives retries a fresh snapshot.
                const warehouse = await lockWarehouseForWrite({ warehouseId, storeId, session, requireActive: false });
                if (!warehouse) throw warehouseError('Không tìm thấy kho thuộc cửa hàng này.', 404, 'warehouse_not_found');
                const deactivating = payload.trang_thai === 'inactive' && warehouse.trang_thai !== 'inactive';
                let usage;
                if (operation === 'remove' || deactivating) {
                    usage = await inspectWarehouseUsage({ warehouseId, storeId, session });
                    if (!usage.canRemove) {
                        const error = warehouseError(usage.message, 409, 'warehouse_blocked');
                        error.blockers = usage.blockers;
                        throw error;
                    }
                }
                if (operation === 'remove' && usage.action === 'delete') {
                    const result = await Kho.deleteOne({ _id: warehouseId, cua_hang_id: storeId }, { session });
                    if (result.deletedCount !== 1) throw warehouseError('Kho đã thay đổi. Vui lòng tải lại.', 409, 'warehouse_conflict');
                    return { action: 'delete', data: null, code: 'warehouse_deleted', message: 'Đã xóa kho chưa từng sử dụng.' };
                }
                const changes = operation === 'remove' ? { trang_thai: 'inactive' } : payload;
                const data = await Kho.findOneAndUpdate(
                    { _id: warehouseId, cua_hang_id: storeId }, { $set: changes },
                    { session, new: true, runValidators: true }
                );
                if (!data) throw warehouseError('Không tìm thấy kho thuộc cửa hàng này.', 404, 'warehouse_not_found');
                const deactivated = operation === 'remove' || deactivating;
                return {
                    action: deactivated ? 'deactivate' : 'update', data,
                    code: deactivated ? 'warehouse_deactivated' : 'warehouse_updated',
                    message: deactivated
                        ? (usage.hasDependencies ? 'Kho đã có lịch sử giao dịch và được chuyển sang Ngừng hoạt động.' : 'Đã chuyển kho sang Ngừng hoạt động.')
                        : 'Đã cập nhật kho.'
                };
            }, { readConcern: { level: 'snapshot' }, writeConcern: { w: 'majority' } });
        } catch (error) {
            if (error && ([20, 303].includes(error.code) || /Transaction numbers are only allowed|does not support (?:retryable writes|transactions)/i.test(error.message || ''))) {
                throw warehouseError('Máy chủ MongoDB cần hỗ trợ transaction để xóa hoặc cập nhật kho an toàn. Vui lòng cấu hình replica set.', 503, 'warehouse_transaction_required');
            }
            throw error;
        }
    };
}

let mutate;
async function mutateWarehouse(options) {
    if (!mutate) mutate = createWarehouseLifecycleMutationService({
        Kho: require('../models/kiot.model').Kho,
        inspectWarehouseUsage: require('./warehouseLifecycle.service').inspectWarehouseUsage,
        lockWarehouseForWrite: require('./warehouseWriteGuard.service').lockWarehouseForWrite
    });
    return mutate(options);
}

module.exports = { mutateWarehouse, createWarehouseLifecycleMutationService };
