const { CuaHang } = require('../../models/kiot.model');
const { normalizeIdParam, normalizeStorePayload } = require('./helpers/common.helper');
const { makeStoreCode } = require('./helpers/code.helper');
const mongoose = require('mongoose');
const { mutateStore } = require('../../services/storeLifecycle.service');
const { assertStoreLifecyclePermission, clearStoreSession } = require('../../utils/storeLifecyclePermission');
const { respondStoreLifecycle } = require('./storeLifecycle.controller');
const { warehouseError } = require('../../utils/warehousePermission');

const add = async function(req, res, next) {
    try {
        var payload = normalizeStorePayload(req?.body);

        if (payload.trang_thai === 'inactive') assertStoreLifecyclePermission(req);

        if (!payload.ten_cua_hang) {
            return res.redirect('/cua-hang?mode=create&error=missing_name');
        }

        if (!payload.ma_cua_hang) {
            payload.ma_cua_hang = await makeStoreCode();
        }

        var store = await CuaHang.create(payload);
        res.redirect('/cua-hang?store=' + store._id + '&success=created');
    } catch (error) {
        if (error.status || error.statusCode) return respondStoreLifecycle(req, res, null, error);
        if (error && error.code === 11000) {
            return res.redirect('/cua-hang?mode=create&error=duplicate_code');
        }

        next(error);
    }
};

const update = async function(req, res, next) {
    try {
        var storeId = normalizeIdParam(req?.params?.id);
        if (!mongoose.isObjectIdOrHexString(storeId)) throw warehouseError('Cửa hàng không hợp lệ.', 400, 'store_invalid');

        var payload = normalizeStorePayload(req?.body);

        if (!payload.ten_cua_hang) {
            return res.redirect('/cua-hang?edit=' + storeId + '&error=missing_name');
        }

        if (!payload.ma_cua_hang) {
            delete payload.ma_cua_hang;
        }

        const current = await CuaHang.findById(storeId).lean();
        if (!current) throw warehouseError('Không tìm thấy cửa hàng.', 404, 'store_not_found');
        if (!Object.hasOwn(req.body || {}, 'trang_thai')) delete payload.trang_thai;
        else if (!['active', 'inactive'].includes(req.body.trang_thai)) throw warehouseError('Trạng thái cửa hàng không hợp lệ.', 400, 'store_invalid');
        if (payload.trang_thai && payload.trang_thai !== current.trang_thai) {
            assertStoreLifecyclePermission(req);
            const result = await mutateStore({ storeId, operation: 'update', payload });
            if (result.data.trang_thai === 'inactive') clearStoreSession(req, storeId);
            return respondStoreLifecycle(req, res, result);
        }
        delete payload.trang_thai;
        const updated = await CuaHang.findOneAndUpdate({ _id: storeId, trang_thai: current.trang_thai }, { $set: payload }, { runValidators: true, returnDocument: 'after' });
        if (!updated) throw warehouseError('Trạng thái cửa hàng đã thay đổi. Vui lòng tải lại trang.', 409, 'store_conflict');
        res.redirect('/cua-hang?store=' + storeId + '&success=updated');
    } catch (error) {
        if (error.status || error.statusCode) return respondStoreLifecycle(req, res, null, error);
        if (error && error.code === 11000) {
            return res.redirect('/cua-hang?error=duplicate_code');
        }

        next(error);
    }
};

const updateNotes = async function(req, res) {
    try {
        var storeId = normalizeIdParam(req?.params?.id);
        if (!mongoose.Types.ObjectId.isValid(storeId)) {
            return res.status(400).json({ success: false, message: 'Cửa hàng không hợp lệ.' });
        }
        if (typeof req?.body?.ghi_chu !== 'string') {
            return res.status(400).json({ success: false, message: 'Nội dung ghi chú không hợp lệ.' });
        }

        var notes = req.body.ghi_chu.trim();
        var store = await CuaHang.findByIdAndUpdate(
            storeId,
            { $set: { ghi_chu: notes } },
            { new: true, runValidators: true }
        ).select('_id ghi_chu').lean();
        if (!store) {
            return res.status(404).json({ success: false, message: 'Không tìm thấy cửa hàng.' });
        }

        return res.json({
            success: true,
            message: notes ? 'Đã lưu ghi chú cửa hàng.' : 'Đã xóa ghi chú cửa hàng.',
            ghi_chu: store.ghi_chu || ''
        });
    } catch (error) {
        console.error('[StoreNotes]', error);
        return res.status(500).json({ success: false, message: 'Không thể lưu ghi chú cửa hàng. Vui lòng thử lại.' });
    }
};

module.exports = {
    add,
    update,
    updateNotes
};

