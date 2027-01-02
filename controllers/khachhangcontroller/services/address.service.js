var { DiaChiKhachHang, LoaiDiaChiKhachHang } = require('../../../models/kiot.model');
var { normalizeAddressPayload } = require('../helpers/address.helper');
var { makeAddressCode } = require('../helpers/code.helper');
var { validateAddressTypeAssignment } = require('../../../services/addressTypeWriteGuard.service');

function hasRequiredAddressData(payload) {
    return payload.ten_nguoi_nhan || payload.sdt_nguoi_nhan || payload.dia_chi_day_du;
}

async function addAddress(options) {
    options = options || {};
    var payload = normalizeAddressPayload(options.body);
    if (!hasRequiredAddressData(payload)) {
        var error = new Error('missing_address_data');
        error.code = 'missing_address_data';
        throw error;
    }
    if (!payload.ma_dia_chi) payload.ma_dia_chi = await makeAddressCode(options.session);
    if (!payload.loai_dia_chi) payload.loai_dia_chi = 'khac';
    payload.khach_hang_id = options.customerId;

    async function insert(session) {
        await validateAddressTypeAssignment({ code: payload.loai_dia_chi, isNew: true, session, models: { LoaiDiaChiKhachHang } });
        if (payload.mac_dinh) {
            await DiaChiKhachHang.updateMany({ khach_hang_id: options.customerId }, { $set: { mac_dinh: false } }, { session });
        }
        return (await DiaChiKhachHang.create([payload], { session }))[0];
    }
    return options.session ? insert(options.session) : DiaChiKhachHang.db.transaction(insert);
}

async function updateAddress(options) {
    options = options || {};
    var payload = normalizeAddressPayload(options.body);
    if (!hasRequiredAddressData(payload)) {
        var error = new Error('missing_address_data');
        error.code = 'missing_address_data';
        throw error;
    }
    if (!payload.ma_dia_chi) delete payload.ma_dia_chi;
    var requestedAddressType = payload.loai_dia_chi;
    return DiaChiKhachHang.db.transaction(async function(session) {
        var filter = { _id: options.addressId, khach_hang_id: options.customerId };
        var existingAddress = await DiaChiKhachHang.findOne(filter).session(session).lean();
        if (!existingAddress) throw Object.assign(new Error('Không tìm thấy địa chỉ.'), { code: 'invalid_address', statusCode: 404 });
        payload.loai_dia_chi = requestedAddressType || existingAddress.loai_dia_chi;
        await validateAddressTypeAssignment({ code: payload.loai_dia_chi, previousCode: existingAddress.loai_dia_chi,
            session, models: { LoaiDiaChiKhachHang } });
        if (payload.mac_dinh) {
            await DiaChiKhachHang.updateMany(
                { khach_hang_id: options.customerId, _id: { $ne: options.addressId } },
                { $set: { mac_dinh: false } }, { session }
            );
        }
        return DiaChiKhachHang.findOneAndUpdate(filter, payload, { runValidators: true, session });
    });
}

async function removeAddress(options) {
    await DiaChiKhachHang.findOneAndUpdate(
        { _id: options.addressId, khach_hang_id: options.customerId },
        { $set: { trang_thai: 'inactive', mac_dinh: false } },
        { runValidators: true }
    );
}

module.exports = {
    addAddress,
    updateAddress,
    removeAddress
};
