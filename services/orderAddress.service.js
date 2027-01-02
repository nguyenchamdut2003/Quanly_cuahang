const { DiaChiKhachHang, KhachHang } = require('../models/kiot.model');
const { addAddress } = require('../controllers/khachhangcontroller/services/address.service');
const { getProvinces, getWardsByProvince } = require('./ghnAddress.service');
const { normalizeAddress } = require('../utils/address');

function invalid(message) {
    throw Object.assign(new Error(message), { statusCode: 400 });
}

async function prepareAddress(body) {
    if (body.dia_chi_khach_hang_id) {
        if (!/^[a-f0-9]{24}$/i.test(body.dia_chi_khach_hang_id)) invalid('Mã địa chỉ không hợp lệ.');
        return null;
    }
    const detail = String(body.dia_chi_chi_tiet || body.dia_chi_nhan || '').trim();
    if (!detail) invalid('Bắt buộc nhập địa chỉ nhận hàng.');
    const province = (await getProvinces()).find(p => String(p.province_id) === String(body.tinh_thanh_id));
    if (!province) invalid('Vui lòng chọn tỉnh/thành phố.');
    const wards = await getWardsByProvince(province.province_id);
    const ward = wards.find(w => String(w.ward_code) === String(body.phuong_xa_code));
    if (!ward) invalid('Vui lòng chọn phường/xã thuộc tỉnh/thành phố đã chọn.');
    return normalizeAddress({
        dia_chi_chi_tiet: detail, tinh_thanh: province.province_name, tinh_thanh_id: province.province_id,
        phuong_xa: ward.ward_name, phuong_xa_code: ward.ward_code
    });
}

async function resolveAddress(body, input, store, session) {
    const customerId = body.khach_hang_id;
    const filter = { khach_hang_id: customerId, trang_thai: 'active' };
    if (!input) {
        const saved = await DiaChiKhachHang.findOne({ ...filter, _id: body.dia_chi_khach_hang_id }).session(session);
        if (!saved || !(saved.dia_chi_chi_tiet || saved.dia_chi_day_du || saved.so_nha))
            invalid('Vui lòng nhập địa chỉ nhận hàng hợp lệ của khách.');
        return saved;
    }
    // Hai đơn đặt cùng lúc có thể cùng thêm một địa chỉ cho khách.
    const customer = await KhachHang.findOneAndUpdate(
        { _id: customerId, $or: [{ cua_hang_id: store }, { cua_hang_id: null }] },
        { $inc: { __v: 1 } }, { session, timestamps: false });
    if (!customer) invalid('Không tìm thấy khách hàng tại cửa hàng này.');
    const addresses = await DiaChiKhachHang.find(filter).session(session);
    const key = s => String(s || '').trim().toLowerCase().replace(/\s+/g, ' ');
    const match = addresses.find(a => key(a.dia_chi_day_du) === key(input.dia_chi_day_du));
    if (match) return match;
    return addAddress({ customerId, session, body: {
        ...input, mac_dinh: !addresses.length, ten_nguoi_nhan: body.ten_nguoi_nhan || customer.ten_khach_hang,
        sdt_nguoi_nhan: body.sdt_nguoi_nhan || customer.sdt
    } });
}
module.exports = { prepareAddress, resolveAddress };
