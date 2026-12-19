const mongoose = require('mongoose');
const { KhachHang, KhachHangNhaXe, DoiTacGiaoHang, XeVanChuyen, VanDon } = require('../../../models/kiot.model');

const idOf = value => String(value?._id || value || '');
const assignedIds = link => [...new Set([...(link?.xe_ids || []), link?.xe_mac_dinh_id].filter(Boolean).map(idOf))];

async function loadCustomerVehiclesTab(options = {}) {
    const customerId = idOf(options.customerId);
    if (!mongoose.isObjectIdOrHexString(customerId)) return null;
    const selectedCustomer = await KhachHang.findOne({ _id: customerId }).lean();
    if (!selectedCustomer) return null;
    const req = options.req || {};
    const currentStore = idOf(req.currentStore || req.user?.cua_hang_id || req.session?.cua_hang_id);
    if (!mongoose.isObjectIdOrHexString(currentStore)) throw Object.assign(new Error('Vui lòng chọn cửa hàng.'), { status: 400 });
    if (selectedCustomer.cua_hang_id && idOf(selectedCustomer.cua_hang_id) !== currentStore) return null;

    const links = (await KhachHangNhaXe.find({ khach_hang_id: selectedCustomer._id, trang_thai: 'active' })
        .populate('doi_tac_giao_hang_id', 'ma_doi_tac ten_doi_tac cua_hang_id trang_thai').lean())
        .filter(link => link.doi_tac_giao_hang_id && (!link.doi_tac_giao_hang_id.cua_hang_id || idOf(link.doi_tac_giao_hang_id.cua_hang_id) === currentStore));
    const vehicleIds = [...new Set(links.flatMap(assignedIds))].filter(mongoose.isObjectIdOrHexString);
    if (!vehicleIds.length) return { selectedCustomer, customerVehicles: [] };
    const linkByPartner = new Map(links.map(link => [idOf(link.doi_tac_giao_hang_id), link]));
    const vehicles = (await XeVanChuyen.find({ _id: { $in: vehicleIds }, doi_tac_giao_hang_id: { $in: links.map(link => link.doi_tac_giao_hang_id._id) } })
        .select('ma_xe doi_tac_giao_hang_id tai_xe_ten bien_so_xe trang_thai').lean())
        .filter(vehicle => assignedIds(linkByPartner.get(idOf(vehicle.doi_tac_giao_hang_id))).includes(idOf(vehicle._id)));
    if (!vehicles.length) return { selectedCustomer, customerVehicles: [] };
    const stats = await VanDon.aggregate([
        { $match: { khach_hang_id: new mongoose.Types.ObjectId(customerId), cua_hang_id: new mongoose.Types.ObjectId(currentStore),
            trang_thai: { $in: ['completed', 'shipping'] }, loai_van_don: { $nin: ['lay_hang_tra', 'doi_hang'] } } },
        { $lookup: { from: 'chuyen_xe', localField: 'chuyen_xe_id', foreignField: '_id', as: 'trip' } },
        { $unwind: '$trip' },
        { $match: { 'trip.xe_id': { $in: vehicles.map(vehicle => new mongoose.Types.ObjectId(idOf(vehicle._id))) },
            'trip.cua_hang_id': new mongoose.Types.ObjectId(currentStore), 'trip.trang_thai_du_lieu': { $ne: 'inactive' },
            'trip.trang_thai': { $ne: 'huy' }, $expr: { $eq: ['$trip.doi_tac_giao_hang_id', '$doi_tac_giao_hang_id'] } } },
        { $group: { _id: { vehicle: '$trip.xe_id', status: '$trang_thai', order: { $ifNull: ['$don_hang_id', { $ifNull: ['$hoa_don_id', '$_id'] }] } } } },
        { $group: { _id: '$_id.vehicle', da_giao: { $sum: { $cond: [{ $eq: ['$_id.status', 'completed'] }, 1, 0] } },
            dang_giao: { $sum: { $cond: [{ $eq: ['$_id.status', 'shipping'] }, 1, 0] } } } }
    ]);
    const statsByVehicle = new Map(stats.map(row => [idOf(row._id), row]));
    const customerVehicles = vehicles.map(vehicle => {
        const link = linkByPartner.get(idOf(vehicle.doi_tac_giao_hang_id));
        const partner = link.doi_tac_giao_hang_id;
        const counts = statsByVehicle.get(idOf(vehicle._id));
        return { partner_id: partner._id, ma_doi_tac: partner.ma_doi_tac || '', ten_doi_tac: partner.ten_doi_tac || '',
            xe_id: vehicle._id, ma_xe: vehicle.ma_xe || '', tai_xe_ten: vehicle.tai_xe_ten || '', bien_so_xe: vehicle.bien_so_xe || '',
            da_giao: Number(counts?.da_giao || 0), dang_giao: Number(counts?.dang_giao || 0),
            uu_tien: link.mac_dinh === true && idOf(link.xe_mac_dinh_id) === idOf(vehicle._id),
            can_set_priority: selectedCustomer.trang_thai !== 'inactive' && partner.trang_thai === 'active' && vehicle.trang_thai === 'active' };
    }).sort((a, b) => a.ma_doi_tac.localeCompare(b.ma_doi_tac, 'vi', { numeric: true }) || a.ma_xe.localeCompare(b.ma_xe, 'vi', { numeric: true }));
    return { selectedCustomer, customerVehicles };
}

async function loadCustomerVehicleOptions(options = {}) {
    const customerId = idOf(options.customerId);
    if (!mongoose.isObjectIdOrHexString(customerId)) return null;
    // Match the existing vehicle/customer assignment endpoint's store scope.
    const currentStore = idOf(options.req?.user?.cua_hang_id);
    if (!mongoose.isObjectIdOrHexString(currentStore)) throw Object.assign(new Error('Vui lòng chọn cửa hàng.'), { status: 400 });
    const customer = await KhachHang.findOne({ _id: customerId,
        $or: [{ cua_hang_id: currentStore }, { cua_hang_id: null }] })
        .select('ma_khach_hang ten_khach_hang trang_thai').lean();
    if (!customer) return null;
    if (customer.trang_thai === 'inactive') throw Object.assign(new Error('Khách hàng đã ngừng hoạt động, không thể thêm nhà xe.'), { status: 400 });
    const partners = await DoiTacGiaoHang.find({ trang_thai: 'active',
        $or: [{ cua_hang_id: currentStore }, { cua_hang_id: null }] })
        .select('ma_doi_tac ten_doi_tac').sort({ ten_doi_tac: 1, ma_doi_tac: 1 }).lean();
    if (!partners.length) return { customer, partners: [] };
    const partnerIds = partners.map(partner => partner._id);
    const links = await KhachHangNhaXe.find({ khach_hang_id: customer._id,
        doi_tac_giao_hang_id: { $in: partnerIds }, trang_thai: 'active' }).select('doi_tac_giao_hang_id xe_ids xe_mac_dinh_id').lean();
    const linkedByPartner = new Map(links.map(link => [idOf(link.doi_tac_giao_hang_id), new Set(assignedIds(link))]));
    const vehicles = await XeVanChuyen.find({ doi_tac_giao_hang_id: { $in: partnerIds }, trang_thai: 'active' })
        .select('doi_tac_giao_hang_id ma_xe bien_so_xe tai_xe_ten').sort({ ma_xe: 1, _id: 1 }).lean();
    return { customer, partners: partners.map(partner => ({ ...partner,
        vehicles: vehicles.filter(vehicle => idOf(vehicle.doi_tac_giao_hang_id) === idOf(partner._id)
            && !linkedByPartner.get(idOf(partner._id))?.has(idOf(vehicle._id)))
    })).filter(partner => partner.vehicles.length) };
}

module.exports = { loadCustomerVehiclesTab, loadCustomerVehicleOptions };
