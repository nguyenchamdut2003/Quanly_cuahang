const mongoose = require('mongoose');
const { DoiTacGiaoHang, XeVanChuyen, KhachHang, KhachHangNhaXe, VanDon } = require('../../models/kiot.model');

const idOf = value => String(value?._id || value || '');
const assignedVehicles = link => [...new Set([...(link?.xe_ids || []), link?.xe_mac_dinh_id].filter(Boolean).map(idOf))];
const httpError = (status, message) => Object.assign(new Error(message), { status });

function storeId(req) {
    const id = idOf(req.user?.cua_hang_id);
    if (!mongoose.isObjectIdOrHexString(id)) throw httpError(400, 'Vui lòng chọn cửa hàng.');
    return id;
}

function customerScope(currentStore) {
    // Customer creation also supports a shared catalog without cua_hang_id.
    return { trang_thai: { $ne: 'inactive' }, $or: [{ cua_hang_id: currentStore }, { cua_hang_id: null }] };
}

async function context(req, vehicleId, session, activeOnly = false) {
    if (![req.params.id, vehicleId].every(mongoose.isObjectIdOrHexString)) throw httpError(400, 'ID nhà xe hoặc xe không hợp lệ.');
    const partner = await DoiTacGiaoHang.findOne({ _id: req.params.id, trang_thai: 'active' }).session(session);
    const vehicle = await XeVanChuyen.findOne({ _id: vehicleId, doi_tac_giao_hang_id: req.params.id, ...(activeOnly ? { trang_thai: 'active' } : {}) }).session(session);
    const currentStore = storeId(req);
    if (!partner || !vehicle || (partner.cua_hang_id && idOf(partner.cua_hang_id) !== currentStore)) {
        throw httpError(400, 'Nhà xe hoặc xe không hợp lệ trong cửa hàng đang chọn.');
    }
    return { partner, vehicle, currentStore };
}

function fail(res, error) {
    return res.status(error.status || (error.code === 11000 ? 409 : 500)).json({ success: false,
        message: error.status ? error.message : error.code === 11000 ? 'Liên kết bị trùng, vui lòng thử lại.' : 'Không xử lý được danh sách khách hàng. Vui lòng thử lại.' });
}

exports.getCustomers = async (req, res) => {
    try {
        const { vehicle, currentStore } = await context(req, req.params.vehicleId, null);
        const customers = await KhachHang.find(customerScope(currentStore))
            .select('ma_khach_hang ten_khach_hang sdt').sort({ ten_khach_hang: 1, _id: 1 }).lean();
        const customerIds = customers.map(customer => customer._id);
        const [links, pending] = await Promise.all([
            KhachHangNhaXe.find({ doi_tac_giao_hang_id: req.params.id, khach_hang_id: { $in: customerIds }, trang_thai: 'active' }).lean(),
            VanDon.aggregate([
                { $match: { cua_hang_id: new mongoose.Types.ObjectId(currentStore), khach_hang_id: { $in: customerIds }, trang_thai: 'draft', loai_van_don: { $nin: ['lay_hang_tra', 'doi_hang'] } } },
                { $group: { _id: { customer: '$khach_hang_id', order: { $ifNull: ['$don_hang_id', { $ifNull: ['$hoa_don_id', '$_id'] }] } } } },
                { $group: { _id: '$_id.customer', count: { $sum: 1 } } }
            ])
        ]);
        const linksByCustomer = new Map(links.map(link => [idOf(link.khach_hang_id), link]));
        const pendingByCustomer = new Map(pending.map(row => [idOf(row._id), row.count]));
        const rows = customers.map(customer => {
            const link = linksByCustomer.get(idOf(customer._id));
            return { ...customer, assigned: assignedVehicles(link).includes(idOf(vehicle._id)),
                uu_tien: !!link?.mac_dinh && idOf(link.xe_mac_dinh_id) === idOf(vehicle._id),
                so_don_cho_van_chuyen: pendingByCustomer.get(idOf(customer._id)) || 0 };
        });
        res.json({ success: true, data: {
            vehicle: { _id: vehicle._id, ma_xe: vehicle.ma_xe, bien_so_xe: vehicle.bien_so_xe },
            can_assign: vehicle.trang_thai === 'active',
            customers: req.query?.unassigned === '1' ? rows.filter(customer => !customer.assigned) : rows
        } });
    } catch (error) { return fail(res, error); }
};

exports.saveCustomers = async (req, res) => {
    let session;
    try {
        const body = req.body || {};
        const action = body.action || 'assign';
        if (!['assign', 'priority'].includes(action)) throw httpError(400, 'Thao tác không hợp lệ.');
        const selections = Array.isArray(body.customers) ? body.customers : [{ khach_hang_id: body.khach_hang_id, uu_tien: body.uu_tien }];
        if (!selections.length || !selections.every(row => row && mongoose.isObjectIdOrHexString(row.khach_hang_id) && typeof row.uu_tien === 'boolean')) {
            throw httpError(400, 'Vui lòng chọn khách hàng và trạng thái ưu tiên hợp lệ.');
        }
        const unique = new Map(selections.map(row => [idOf(row.khach_hang_id), row]));
        if (unique.size !== selections.length) throw httpError(400, 'Danh sách khách hàng bị trùng.');
        session = await mongoose.startSession();
        await session.withTransaction(async () => {
            const { partner, vehicle, currentStore } = await context(req, body.xe_id, session, true);
            const customerIds = [...unique.keys()];
            const customers = await KhachHang.find({ ...customerScope(currentStore), _id: { $in: customerIds } }).session(session).lean();
            if (customers.length !== customerIds.length) throw httpError(400, 'Có khách hàng không còn hoạt động hoặc không thuộc cửa hàng đang chọn.');
            for (const selection of unique.values()) {
                const filter = { khach_hang_id: selection.khach_hang_id, doi_tac_giao_hang_id: partner._id };
                const existing = await KhachHangNhaXe.findOne(filter).session(session).lean();
                const vehicles = assignedVehicles(existing);
                if (action === 'priority' && (existing?.trang_thai !== 'active' || !vehicles.includes(idOf(vehicle._id)))) {
                    throw httpError(400, 'Khách hàng chưa được gán cho xe này.');
                }
                const update = { xe_ids: [...new Set([...vehicles, idOf(vehicle._id)])], trang_thai: 'active' };
                if (selection.uu_tien) {
                    await KhachHangNhaXe.updateMany({ khach_hang_id: selection.khach_hang_id, mac_dinh: true }, { $set: { mac_dinh: false } }, { session });
                    update.xe_mac_dinh_id = vehicle._id;
                    update.mac_dinh = true;
                } else if (idOf(existing?.xe_mac_dinh_id) === idOf(vehicle._id)) {
                    update.xe_mac_dinh_id = null;
                    update.mac_dinh = false;
                }
                await KhachHangNhaXe.updateOne(filter, { $set: update }, { upsert: true, runValidators: true, session });
            }
        });
        res.json({ success: true });
    } catch (error) { return fail(res, error); }
    finally { if (session) await session.endSession(); }
};
