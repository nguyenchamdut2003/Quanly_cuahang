const {
    Kho,
    NhaCungCap,
    HangHoa,
    TonKho,
    TonKhoLo,
    TonKhoLoQuyCach,
    LoHang,
    DiaChiDoiTuong,
    DiaChiKhachHang,
    DiaChiNcc,
    LoaiDiaChiKhachHang,
    PhanBoHang,
    CTPhanBoHang,
    PhieuNhap,
    DonHang,
    CTDonHang,
    BangGia,
    CTBangGia,
    HoaDonBanHang,
    PhieuTraHang,
    PhieuKiemKho,
    PhieuXuatNoiBo,
    PhieuXuatHuy
} = require('../models/kiot.model');
const { layTonKhoTheoKho, layTonKhoTheoLo } = require('../services/kho.service');
const { resolveSalePrice } = require('../services/salePrice.service');
const { resolveStoreId, resolveUserStoreId } = require('../utils/storeScope');
const { tinhPhiGiaoHang } = require('../services/phiGiaoHang.service');
const { mutateWarehouse } = require('../services/warehouseLifecycleMutation.service');
const { assertWarehouseManagement, warehouseError } = require('../utils/warehousePermission');
const { assertSupplierManagement, assertSupplierAccess, supplierError } = require('../utils/supplierPermission');
const { validateAddressTypeAssignment } = require('../services/addressTypeWriteGuard.service');
const mongoose = require('mongoose');

async function lotWarehouseAccess(req, warehouseId) {
    const storeId = assertSupplierManagement(req);
    warehouseId = warehouseId && warehouseId._id || warehouseId;
    if (!mongoose.isObjectIdOrHexString(warehouseId)) throw supplierError('Kho không hợp lệ.', 400);
    const warehouse = await Kho.findOne({ _id: warehouseId, cua_hang_id: storeId }).lean();
    if (!warehouse) throw supplierError('Kho không thuộc cửa hàng đang làm việc.', 403, 'supplier_forbidden');
    return warehouse;
}

async function lotAccess(req, lotId) {
    assertSupplierManagement(req);
    if (!mongoose.isObjectIdOrHexString(lotId)) throw supplierError('Lô hàng không hợp lệ.', 400);
    const lot = await LoHang.findById(lotId).lean();
    if (!lot) throw supplierError('Không tìm thấy lô hàng.', 404, 'supplier_not_found');
    const warehouse = await lotWarehouseAccess(req, lot.kho_id);
    if (lot.cua_hang_id && String(lot.cua_hang_id) !== String(warehouse.cua_hang_id)) throw supplierError('Lô hàng không thuộc cửa hàng đang làm việc.', 403, 'supplier_forbidden');
    if (lot.nha_cung_cap_id) await assertSupplierAccess(req, lot.nha_cung_cap_id, { model: NhaCungCap });
    return lot;
}
const {
    formatLotName,
    buildStockMaps,
    enrichKiemKhoLine
} = require('../utils/kiemKhoDisplay');
const {
    buildVariantKey,
    buildLotKey,
    getReservedQuantitiesForSale,
    getReservedQuantityForStock
} = require('../services/availability.service');

async function classificationWarehouseScope(req, warehouseId) {
    const storeId = resolveUserStoreId(req);
    if (!storeId) throw Object.assign(new Error('Chưa chọn cửa hàng trong phiên đăng nhập.'), { statusCode: 403 });
    const warehouse = await Kho.findOne({ _id: warehouseId, cua_hang_id: storeId, trang_thai: 'active' }).lean();
    if (!warehouse) throw Object.assign(new Error('Kho không thuộc cửa hàng đang làm việc hoặc đã ngừng hoạt động.'), { statusCode: 403 });
    return storeId;
}

function collapseLotStockRows(rows) {
    const groups = new Map();
    for (const row of rows) {
        const lotId = String(row.lo_hang_id?._id || row.lo_hang_id || '');
        const productId = String(row.hang_hoa_id?._id || row.hang_hoa_id || '');
        const key = productId + '|' + lotId;
        if (!groups.has(key)) groups.set(key, { ...row, so_luong: 0, _classificationValue: 0 });
        const group = groups.get(key), qty = Number(row.so_luong || 0);
        group.so_luong += qty;
        group._classificationValue += qty * Number(row.gia_von ?? row.lo_hang_id?.gia_von ?? 0);
    }
    return Array.from(groups.values()).map(row => {
        const { _classificationValue, ...result } = row;
        result.gia_von = result.so_luong > 0 ? _classificationValue / result.so_luong : Number(row.gia_von || 0);
        return result;
    });
}

function parseItems(rawItems) {
    if (Array.isArray(rawItems)) return rawItems;
    if (typeof rawItems === 'string' && rawItems.trim() !== '') {
        try {
            const parsed = JSON.parse(rawItems);
            return Array.isArray(parsed) ? parsed : [];
        } catch (_) {
            return [];
        }
    }
    return [];
}

function scopedBody(body = {}) {
    const data = { ...body };
    delete data._id;
    delete data.created_at;
    delete data.updated_at;
    return data;
}

exports.postGiaoHangTinhPhi = async (req, res) => {
    try {
        if (!req.body.khach_hang_id || !req.body.dia_chi_khach_hang_id || !req.body.doi_tac_giao_hang_id) {
            return res.status(400).json({
                success: false,
                message: 'Vui lòng chọn đủ khách hàng, địa chỉ nhận hàng và đối tác giao hàng'
            });
        }
        const result = await tinhPhiGiaoHang({
            cua_hang_id: req.body.cua_hang_id,
            khach_hang_id: req.body.khach_hang_id,
            dia_chi_khach_hang_id: req.body.dia_chi_khach_hang_id,
            doi_tac_giao_hang_id: req.body.doi_tac_giao_hang_id,
            diem_di: req.body.diem_di,
            diem_den: req.body.diem_den,
            khoang_cach_km: req.body.khoang_cach_km
        });
        res.json(result);
    } catch (error) {
        res.status(500).json({ success: false, message: error.message || 'Không tính được phí giao hàng' });
    }
};

function warehouseApiError(res, next, error) {
    if (error && error.code === 11000) error = warehouseError('Mã kho đã tồn tại.', 409, 'warehouse_duplicate_code');
    if (error && (error.status || error.statusCode)) {
        return res.status(error.status || error.statusCode).json({
            success: false, code: error.code, message: error.message, blockers: error.blockers || []
        });
    }
    return next(error);
}

function warehouseApiPayload(body = {}) {
    const allowed = ['ma_kho', 'ten_kho', 'dia_chi', 'dia_chi_chi_tiet', 'phuong_xa', 'tinh_thanh', 'dia_chi_day_du', 'trang_thai'];
    const payload = {};
    for (const field of allowed) if (Object.prototype.hasOwnProperty.call(body, field)) payload[field] = body[field];
    if (payload.trang_thai != null && !['active', 'inactive'].includes(payload.trang_thai)) {
        throw warehouseError('Trạng thái kho không hợp lệ.', 400, 'warehouse_invalid');
    }
    return payload;
}

exports.getKho = async (req, res, next) => {
    try {
        const filter = {};
        if (req.query.cua_hang_id) filter.cua_hang_id = req.query.cua_hang_id;
        if (req.query.chi_nhanh_id) filter.chi_nhanh_id = req.query.chi_nhanh_id;
        filter.trang_thai = req.query.trang_thai || 'active';

        const data = await Kho.find(filter)
            .populate('cua_hang_id')
            .sort({ ten_kho: 1 });
        res.json({ success: true, data });
    } catch (error) {
        next(error);
    }
};

exports.getCuaHangIdKho = async (req, res, next) => {
    try {
        const data = await Kho.find({
            cua_hang_id: req.params.id,
            trang_thai: req.query.trang_thai || 'active'
        })
            .sort({ ten_kho: 1, ma_kho: 1 });
        res.json({ success: true, data });
    } catch (error) {
        next(error);
    }
};

exports.getKhoId = async (req, res, next) => {
    try {
        const data = await Kho.findById(req.params.id)
            .populate('cua_hang_id');
        if (!data) return res.status(404).json({ success: false, message: 'Không tìm thấy kho' });
        res.json({ success: true, data });
    } catch (error) {
        next(error);
    }
};

exports.postKho = async (req, res, next) => {
    try {
        const storeId = assertWarehouseManagement(req, req.body && req.body.cua_hang_id);
        const data = await Kho.create({ ...warehouseApiPayload(req.body), cua_hang_id: storeId });
        res.status(201).json({ success: true, data });
    } catch (error) {
        warehouseApiError(res, next, error);
    }
};

exports.putKhoId = async (req, res, next) => {
    try {
        const storeId = assertWarehouseManagement(req, req.body && req.body.cua_hang_id);
        const result = await mutateWarehouse({ warehouseId: req.params.id, storeId, operation: 'update', payload: warehouseApiPayload(req.body) });
        res.json({ success: true, ...result });
    } catch (error) {
        warehouseApiError(res, next, error);
    }
};

exports.deleteKhoId = async (req, res, next) => {
    try {
        const storeId = assertWarehouseManagement(req);
        const result = await mutateWarehouse({ warehouseId: req.params.id, storeId, operation: 'remove' });
        res.json({ success: true, ...result });
    } catch (error) {
        warehouseApiError(res, next, error);
    }
};

exports.getTonKho = async (req, res, next) => {
    try {
        if (!req.query.kho_id) {
            return res.status(400).json({ success: false, message: 'Thiếu kho_id' });
        }

        const data = await layTonKhoTheoKho(req.query.kho_id);
        res.json({ success: true, data });
    } catch (error) {
        next(error);
    }
};

exports.getKhoIdTonKho = async (req, res, next) => {
    try {
        const data = await layTonKhoTheoKho(req.params.id);
        res.json({ success: true, data });
    } catch (error) {
        next(error);
    }
};

exports.getKhoIdTonKhoLo = async (req, res, next) => {
    try {
        const filter = { kho_id: req.params.id };
        if (req.query.hang_hoa_id) filter.hang_hoa_id = req.query.hang_hoa_id;
        const rows = await TonKhoLo.find(filter)
            .populate({ path: 'hang_hoa_id', select: 'ma_hang ten_hang gia_von' })
            .populate({ path: 'kho_id', select: 'ma_kho ten_kho' })
            .populate({ path: 'lo_hang_id', select: 'ma_lo ten_lo ngay_nhap han_su_dung trang_thai' })
            .sort({ updated_at: -1, created_at: -1 })
            .lean();
        res.json({ success: true, data: rows });
    } catch (error) {
        next(error);
    }
};

exports.getHangHoaGia = async function(req, res, next) {
    try {
        const productId = req.params.id;
        const product = await HangHoa.findById(productId)
            .select('ma_hang ten_hang loai_gia gia_co_dinh gia_von gia_nhap_cuoi')
            .lean();
        if (!product) return res.status(404).json({ success: false, message: 'Không tìm thấy hàng hóa' });

        const bangGiaId = String(req.query.bang_gia_id || '').trim();
        const storeId = await resolveStoreId(req);
        const resolved = await resolveSalePrice({
            hang_hoa_id: product._id,
            bang_gia_id: bangGiaId || undefined,
            product,
            tryActivePriceList: !bangGiaId,
            cua_hang_id: storeId,
            lo_hang_id: req.query.lo_hang_id,
            gia_tri_thuoc_tinh_id: req.query.gia_tri_thuoc_tinh_id,
            ten_quy_cach: req.query.ten_quy_cach,
            loai_gia_ban: req.query.loai_gia_ban
        });

        res.json({
            success: true,
            data: {
                hang_hoa_id: product._id,
                ma_hang: product.ma_hang || '',
                ten_hang: product.ten_hang || '',
                loai_gia: product.loai_gia || 'thi_truong',
                gia_ban: resolved.gia_ban > 0 ? resolved.gia_ban : null,
                nguon_gia: resolved.nguon_gia,
                gia_co_dinh: resolved.gia_co_dinh,
                gia_thi_truong: resolved.gia_thi_truong,
                loai_ap_dung: resolved.loai_ap_dung,
                gia_mac_dinh: resolved.gia_mac_dinh,
                gia_ban_resolved_from: resolved.gia_ban_resolved_from,
                cho_phep_sua_gia: resolved.cho_phep_sua_gia !== false,
                gia_von: Number(product.gia_von || 0),
                gia_nhap_cuoi: Number(product.gia_nhap_cuoi || 0),
                cho_phep_nhap_tay: product.loai_gia !== 'co_dinh' && resolved.gia_ban <= 0
            }
        });
    } catch (error) {
        next(error);
    }
};

exports.getKhoIdHangBanHang = async (req, res, next) => {
    try {
        const khoId = req.params.id;
        if (!khoId) {
            return res.status(400).json({ success: false, message: 'Thiếu kho_id' });
        }
        const storeId = await classificationWarehouseScope(req, khoId);

        const today = new Date();
        today.setHours(0, 0, 0, 0);

        const normalRows = await TonKho.find({ kho_id: khoId, so_luong: { $gt: 0 } })
            .populate({
                path: 'hang_hoa_id',
                populate: { path: 'nha_cung_cap_id', select: 'ma_ncc ten_ncc ten_cong_ty' }
            })
            .sort({ updated_at: -1, created_at: -1 })
            .lean();

        const products = new Map();
        const supplierFields = product => {
            const supplier = product.nha_cung_cap_id;
            return {
                nha_cung_cap_id: supplier ? String(supplier._id || supplier) : '',
                ten_ncc: supplier ? (supplier.ten_ncc || supplier.ten_cong_ty || '') : '',
                ma_ncc: supplier ? (supplier.ma_ncc || '') : ''
            };
        };
        normalRows
            .filter(row => row.hang_hoa_id && !row.hang_hoa_id.quan_ly_theo_lo && row.hang_hoa_id.trang_thai !== 'inactive')
            .forEach(row => {
                const product = row.hang_hoa_id;
                products.set(String(product._id), {
                    _id: String(product._id),
                    ma_hang: product.ma_hang || '',
                    ten_hang: product.ten_hang || '',
                    gia_co_dinh: Number(product.gia_co_dinh || 0),
                    quan_ly_theo_lo: false,
                    ton_kho: Number(row.so_luong || 0),
                    ...supplierFields(product)
                });
            });

        const lotRows = await TonKhoLo.find({ kho_id: khoId, so_luong: { $gt: 0 } })
            .populate({
                path: 'hang_hoa_id',
                populate: { path: 'nha_cung_cap_id', select: 'ma_ncc ten_ncc ten_cong_ty' }
            })
            .populate({ path: 'lo_hang_id', select: 'ma_lo ten_lo ngay_nhap han_su_dung so_luong_con_lai trang_thai' })
            .lean();

        const validLotRows = collapseLotStockRows(lotRows
            .filter(row => {
                if (!row.hang_hoa_id || !row.hang_hoa_id.quan_ly_theo_lo || row.hang_hoa_id.trang_thai === 'inactive') return false;
                if (!row.lo_hang_id || row.lo_hang_id.trang_thai === 'huy') return false;
                if (!row.lo_hang_id.han_su_dung) return true;
                const expiry = new Date(row.lo_hang_id.han_su_dung);
                expiry.setHours(0, 0, 0, 0);
                return expiry.getTime() >= today.getTime();
            }));
        const validLotMap = validLotRows.reduce((map, row) => {
            map[String(row.lo_hang_id?._id || row.lo_hang_id || '')] = row;
            return map;
        }, {});

        validLotRows.forEach(row => {
                const product = row.hang_hoa_id;
                const id = String(product._id);
                const current = products.get(id) || {
                    _id: id,
                    ma_hang: product.ma_hang || '',
                    ten_hang: product.ten_hang || '',
                    gia_co_dinh: Number(product.gia_co_dinh || 0),
                    quan_ly_theo_lo: true,
                    ton_kho: 0,
                    ...supplierFields(product)
                };
                current.ton_kho += Number(row.so_luong || 0);
                if (!Array.isArray(current.lot_items)) current.lot_items = [];
                current.lot_items.push({
                    lo_hang_id: String(row.lo_hang_id?._id || row.lo_hang_id || ''),
                    ma_lo: row.lo_hang_id?.ma_lo || '',
                    ten_lo: row.lo_hang_id?.ten_lo || '',
                    ngay_nhap: row.lo_hang_id?.ngay_nhap || '',
                    han_su_dung: row.lo_hang_id?.han_su_dung || '',
                    ton_kho: Number(row.so_luong || 0),
                    ton_hien_tai: Number(row.so_luong || 0),
                    gia_von: Number(row.gia_von || row.lo_hang_id?.gia_von || 0),
                    don_gia_nhap: Number(row.lo_hang_id?.don_gia_nhap || row.gia_von || 0)
                });
                products.set(id, current);
            });

        const activeProducts = await HangHoa.find({ trang_thai: { $ne: 'inactive' },
            $or: [{ cua_hang_id: storeId }, { cua_hang_id: null }] })
            .select('_id ma_hang ten_hang gia_co_dinh quan_ly_theo_lo nha_cung_cap_id')
            .populate('nha_cung_cap_id', 'ma_ncc ten_ncc ten_cong_ty')
            .lean();
        activeProducts.forEach(product => {
            const id = String(product._id);
            if (products.has(id)) return;
            products.set(id, {
                _id: id,
                ma_hang: product.ma_hang || '',
                ten_hang: product.ten_hang || '',
                gia_co_dinh: Number(product.gia_co_dinh || 0),
                quan_ly_theo_lo: !!product.quan_ly_theo_lo,
                ton_kho: 0,
                ...supplierFields(product)
            });
        });

        const qcRows = await TonKhoLoQuyCach.find({ kho_id: khoId, so_luong: { $gt: 0 } }).lean();
        qcRows.forEach(row => {
            const productId = String(row.hang_hoa_id || '');
            const name = String(row.ten_quy_cach || row.ten_thuoc_tinh || '').trim();
            const lotId = String(row.lo_hang_id || '');
            const lotStock = validLotMap[lotId];
            if (!productId || !name) return;
            const product = products.get(productId);
            if (!product) return;
            if (product.quan_ly_theo_lo ? !lotStock : Boolean(lotId)) return;
            if (!Array.isArray(product.quy_cach_items)) product.quy_cach_items = [];
            product.quy_cach_items.push({
                lo_hang_id: lotId,
                gia_tri_thuoc_tinh_id: row.gia_tri_thuoc_tinh_id || null,
                ton_kho_lo_quy_cach_id: row._id,
                ma_lo: lotStock?.lo_hang_id?.ma_lo || '',
                ten_lo: lotStock?.lo_hang_id?.ten_lo || '',
                ngay_nhap: lotStock?.lo_hang_id?.ngay_nhap || '',
                han_su_dung: lotStock?.lo_hang_id?.han_su_dung || '',
                ten_quy_cach: name,
                ten_thuoc_tinh: String(row.ten_thuoc_tinh || name),
                ton_hien_tai: Number(row.so_luong || 0),
                ton_kho: Number(row.so_luong || 0),
                gia_von: Number(row.gia_von || 0),
                don_gia_nhap: Number(row.don_gia_nhap || 0)
            });
            product.has_quy_cach = true;
        });
        const productIds = Array.from(products.keys());
        const reserved = await getReservedQuantitiesForSale({
            kho_id: khoId,
            hang_hoa_ids: productIds
        });
        products.forEach((product, productId) => {
            const tonThucTe = Number(product.ton_kho || product.ton || 0);
            const soLuongKhachDat = Number(reserved.byProduct[productId]?.so_luong_khach_dat || 0);
            product.ton_thuc_te = tonThucTe;
            product.so_luong_khach_dat = soLuongKhachDat;
            product.so_luong_kha_dung = tonThucTe - soLuongKhachDat;

            if (Array.isArray(product.lot_items)) {
                product.lot_items = product.lot_items.map(lot => {
                    const lotTonThucTe = Number(lot.ton_kho ?? lot.ton_hien_tai ?? lot.ton ?? 0);
                    const lotKey = buildLotKey(productId, lot.lo_hang_id);
                    const lotKhachDat = Number(reserved.byLot[lotKey]?.so_luong_khach_dat || 0);
                    return Object.assign({}, lot, {
                        ton_kho: lotTonThucTe,
                        ton_thuc_te: lotTonThucTe,
                        so_luong_khach_dat: lotKhachDat,
                        so_luong_kha_dung: lotTonThucTe - lotKhachDat
                    });
                });
            }

            if (Array.isArray(product.quy_cach_items)) {
                product.quy_cach_items = product.quy_cach_items.map(qc => {
                    const qcTonThucTe = Number(qc.ton_kho ?? qc.ton_hien_tai ?? qc.ton ?? 0);
                    const qcKhachDat = getReservedQuantityForStock(reserved, {
                        hang_hoa_id: productId, gia_tri_thuoc_tinh_id: qc.gia_tri_thuoc_tinh_id || '',
                        ten_quy_cach: qc.ten_quy_cach || qc.ten_thuoc_tinh || '', lo_hang_id: qc.lo_hang_id || null
                    });
                    return Object.assign({}, qc, {
                        ton_kho: qcTonThucTe,
                        ton_thuc_te: qcTonThucTe,
                        so_luong_khach_dat: qcKhachDat,
                        so_luong_kha_dung: qcTonThucTe - qcKhachDat
                    });
                });
            }
        });

        res.json({
            success: true,
            data: Array.from(products.values())
        });
    } catch (error) {
        next(error);
    }
};

exports.getKhoIdHangKiemKho = async (req, res, next) => {
    try {
        const khoId = req.params.id;
        if (!khoId) {
            return res.status(400).json({ success: false, message: 'Thiếu kho_id' });
        }
        await classificationWarehouseScope(req, khoId);

        const today = new Date();
        today.setHours(0, 0, 0, 0);

        const totalRows = await TonKho.find({ kho_id: khoId, so_luong: { $gt: 0 } })
            .populate({
                path: 'hang_hoa_id',
                populate: [
                    { path: 'don_vi_tinh_id', select: 'ten_don_vi' },
                    { path: 'nhom_hang_id', select: 'ten_nhom_hang' }
                ]
            })
            .sort({ updated_at: -1, created_at: -1 })
            .lean();

        let normalRows = totalRows
            .filter(row => row.hang_hoa_id && !row.hang_hoa_id.quan_ly_theo_lo)
            .map(row => ({
                hang_hoa_id: row.hang_hoa_id._id,
                lo_hang_id: null,
                ma_hang: row.hang_hoa_id.ma_hang || '',
                ten_hang: row.hang_hoa_id.ten_hang || '',
                don_vi_tinh: row.hang_hoa_id.don_vi_tinh_id?.ten_don_vi || '',
                nhom_hang: row.hang_hoa_id.nhom_hang_id?.ten_nhom_hang || '',
                quan_ly_theo_lo: false,
                ma_lo: '',
                han_su_dung: '',
                ton_kho_he_thong: Number(row.so_luong || 0)
            }));

        const lotRows = await TonKhoLo.find({ kho_id: khoId, so_luong: { $gt: 0 } })
            .populate({
                path: 'hang_hoa_id',
                populate: [
                    { path: 'don_vi_tinh_id', select: 'ten_don_vi' },
                    { path: 'nhom_hang_id', select: 'ten_nhom_hang' }
                ]
            })
            .populate({
                path: 'lo_hang_id',
                select: 'ten_lo ma_lo han_su_dung ngay_nhap trang_thai gia_von nha_cung_cap_id',
                populate: { path: 'nha_cung_cap_id', select: 'ten_ncc ma_ncc' }
            })
            .sort({ updated_at: -1, created_at: -1 })
            .lean();

        const validLots = collapseLotStockRows(lotRows
            .filter(row => {
                if (!row.hang_hoa_id || !row.hang_hoa_id.quan_ly_theo_lo || !row.lo_hang_id) return false;
                if (row.lo_hang_id.trang_thai === 'huy') return false;
                if (!row.lo_hang_id.han_su_dung) return true;
                const expiry = new Date(row.lo_hang_id.han_su_dung);
                expiry.setHours(0, 0, 0, 0);
                return expiry.getTime() >= today.getTime();
            }));

        const lotIds = validLots.map(row => row.lo_hang_id._id).filter(Boolean);
        const qcRows = await TonKhoLoQuyCach.find({
                kho_id: khoId,
                $or: [{ lo_hang_id: { $in: lotIds } }, { lo_hang_id: null }],
                so_luong: { $gt: 0 }
            }).lean();
        normalRows = normalRows.flatMap(row => {
            const variants = qcRows.filter(qc => !qc.lo_hang_id && String(qc.hang_hoa_id) === String(row.hang_hoa_id));
            if (!variants.length) return [row];
            return variants.map(qc => ({ ...row, ten_quy_cach: qc.ten_quy_cach || qc.ten_thuoc_tinh || '',
                gia_tri_thuoc_tinh_id: qc.gia_tri_thuoc_tinh_id || null,
                ton_kho_lo_quy_cach_id: qc._id, gia_von: Number(qc.gia_von || 0),
                ton_kho_he_thong: Number(qc.so_luong || 0) }));
        });
        const qcByLot = qcRows.reduce((map, row) => {
            const key = String(row.lo_hang_id);
            if (!map[key]) map[key] = [];
            map[key].push(row);
            return map;
        }, {});

        const validLotRows = validLots.flatMap(row => {
            const lotCode = row.lo_hang_id.ma_lo || '';
            const base = {
                hang_hoa_id: row.hang_hoa_id._id,
                lo_hang_id: row.lo_hang_id._id,
                ma_hang: row.hang_hoa_id.ma_hang || '',
                ten_hang: row.hang_hoa_id.ten_hang || '',
                don_vi_tinh: row.hang_hoa_id.don_vi_tinh_id?.ten_don_vi || '',
                nhom_hang: row.hang_hoa_id.nhom_hang_id?.ten_nhom_hang || '',
                quan_ly_theo_lo: true,
                ten_lo: row.lo_hang_id.ten_lo || '',
                ma_lo: lotCode,
                han_su_dung: row.lo_hang_id.han_su_dung || ''
            };
            const lotQcRows = qcByLot[String(row.lo_hang_id._id)] || [];
            if (!lotQcRows.length) {
                return [Object.assign({}, base, { ten_quy_cach: '', ton_kho_he_thong: Number(row.so_luong || 0) })];
            }
            return lotQcRows.map(qc => {
                const tenQuyCach = String(qc.ten_quy_cach || qc.ten_thuoc_tinh || '').trim();
                return Object.assign({}, base, {
                    ten_quy_cach: tenQuyCach,
                    ten_lo: row.lo_hang_id.ten_lo || '',
                    ma_lo: lotCode,
                    ton_kho_he_thong: Number(qc.so_luong || 0)
                });
            });
        });

        const allRows = normalRows.concat(validLotRows);
        const hangIds = [...new Set(allRows.map(row => String(row.hang_hoa_id)))];

        const [products, tonLoList, loList] = await Promise.all([
            hangIds.length
                ? HangHoa.find({ _id: { $in: hangIds } })
                    .select('gia_von nha_cung_cap_id')
                    .populate('nha_cung_cap_id', 'ten_ncc ma_ncc')
                    .lean()
                : [],
            lotIds.length
                ? TonKhoLo.find({ kho_id: khoId, lo_hang_id: { $in: lotIds } }).lean()
                : [],
            lotIds.length
                ? LoHang.find({ _id: { $in: lotIds } })
                    .select('gia_von nha_cung_cap_id')
                    .populate('nha_cung_cap_id', 'ten_ncc ma_ncc')
                    .lean()
                : []
        ]);

        const maps = buildStockMaps({
            products,
            tonLoList,
            qcList: qcRows,
            loList
        });

        const data = allRows.map(row => enrichKiemKhoLine(row, maps));
        res.json({ success: true, data });
    } catch (error) {
        next(error);
    }
};

exports.getTonKhoLo = async (req, res, next) => {
    try {
        const { kho_id, hang_hoa_id } = req.query;
        if (!kho_id || !hang_hoa_id) {
            return res.status(400).json({ success: false, message: 'Thiếu kho_id hoặc hang_hoa_id' });
        }

        const docs = await layTonKhoTheoLo(kho_id, hang_hoa_id);
        const data = docs.map(item => ({
            _id: item._id,
            kho_id: item.kho_id,
            hang_hoa_id: item.hang_hoa_id,
            lo_hang_id: item.lo_hang_id?._id || item.lo_hang_id,
            ma_lo: item.lo_hang_id?.ma_lo || '',
            ten_lo: item.lo_hang_id?.ten_lo || '',
            so_luong: item.so_luong,
            gia_von: item.gia_von
        }));
        res.json({ success: true, data });
    } catch (error) {
        next(error);
    }
};

exports.getTonKhoLoBaoCao = async (req, res, next) => {
    try {
        const filter = {};
        if (req.query.cua_hang_id) filter.cua_hang_id = req.query.cua_hang_id;
        if (req.query.kho_id) filter.kho_id = req.query.kho_id;
        if (req.query.hang_hoa_id) filter.hang_hoa_id = req.query.hang_hoa_id;
        const rows = await TonKhoLo.find(filter)
            .populate({ path: 'hang_hoa_id', select: 'ma_hang ten_hang gia_von' })
            .populate({ path: 'kho_id', select: 'ma_kho ten_kho' })
            .populate({ path: 'lo_hang_id', select: 'ma_lo ten_lo ngay_nhap han_su_dung' })
            .sort({ updated_at: -1, created_at: -1 })
            .lean();
        const data = rows.map(row => {
            const quantity = Number(row.so_luong || 0);
            const cost = Number(row.gia_von || row.hang_hoa_id?.gia_von || 0);
            return {
                hang_hoa_id: row.hang_hoa_id?._id || row.hang_hoa_id,
                ma_hang: row.hang_hoa_id?.ma_hang || '',
                ten_hang: row.hang_hoa_id?.ten_hang || '',
                kho_id: row.kho_id?._id || row.kho_id,
                ma_kho: row.kho_id?.ma_kho || '',
                ten_kho: row.kho_id?.ten_kho || '',
                lo_hang_id: row.lo_hang_id?._id || row.lo_hang_id,
                ma_lo: row.lo_hang_id?.ma_lo || '',
                ten_lo: row.lo_hang_id?.ten_lo || '',
                ngay_nhap: row.lo_hang_id?.ngay_nhap || '',
                han_su_dung: row.lo_hang_id?.han_su_dung || '',
                so_luong_con_lai: quantity,
                gia_von: cost,
                tong_gia_tri: quantity * cost
            };
        });
        res.json({ success: true, data });
    } catch (error) {
        next(error);
    }
};

exports.getLoHang = async (req, res, next) => {
    try {
        const storeId = assertSupplierManagement(req);
        const warehouses = await Kho.find({ cua_hang_id: storeId }).select('_id').lean();
        const filter = { $or: [{ cua_hang_id: storeId }, { kho_id: { $in: warehouses.map(row => row._id) } }] };
        if (req.query.kho_id) { await lotWarehouseAccess(req, req.query.kho_id); filter.kho_id = req.query.kho_id; }
        if (req.query.hang_hoa_id) filter.hang_hoa_id = req.query.hang_hoa_id;
        if (req.query.trang_thai) filter.trang_thai = req.query.trang_thai;

        const data = await LoHang.find(filter)
            .populate('hang_hoa_id')
            .populate({ path: 'nha_cung_cap_id', match: { $or: [{ cua_hang_id: storeId }, { cua_hang_id: null }] } })
            .populate('kho_id')
            .sort({ created_at: -1 });
        res.json({ success: true, data });
    } catch (error) {
        warehouseApiError(res, next, error);
    }
};

exports.getLoHangId = async (req, res, next) => {
    try {
        await lotAccess(req, req.params.id);
        const data = await LoHang.findById(req.params.id)
            .populate('hang_hoa_id')
            .populate('nha_cung_cap_id')
            .populate('kho_id');
        if (!data) return res.status(404).json({ success: false, message: 'Không tìm thấy lô hàng' });
        res.json({ success: true, data });
    } catch (error) {
        warehouseApiError(res, next, error);
    }
};

exports.postLoHang = async (req, res, next) => {
    try {
        const warehouse = await lotWarehouseAccess(req, req.body && req.body.kho_id);
        const payload = scopedBody(req.body);
        if (payload.cua_hang_id && String(payload.cua_hang_id) !== String(warehouse.cua_hang_id)) throw supplierError('Cửa hàng của lô không hợp lệ.', 403, 'supplier_forbidden');
        if (payload.nha_cung_cap_id) await assertSupplierAccess(req, payload.nha_cung_cap_id, { model: NhaCungCap });
        payload.cua_hang_id = warehouse.cua_hang_id;
        const data = await LoHang.create(payload);
        res.status(201).json({ success: true, data });
    } catch (error) {
        warehouseApiError(res, next, error);
    }
};

exports.putLoHangId = async (req, res, next) => {
    try {
        const lot = await lotAccess(req, req.params.id);
        const payload = scopedBody(req.body);
        const storeId = assertSupplierManagement(req);
        if (payload.cua_hang_id && String(payload.cua_hang_id) !== storeId) throw supplierError('Cửa hàng của lô không hợp lệ.', 403, 'supplier_forbidden');
        if (payload.kho_id && String(payload.kho_id) !== String(lot.kho_id)) throw supplierError('Không được đổi kho của lô đã tạo.', 409, 'supplier_reference_immutable');
        if (payload.nha_cung_cap_id) await assertSupplierAccess(req, payload.nha_cung_cap_id, { model: NhaCungCap });
        delete payload.cua_hang_id;
        const data = await LoHang.findOneAndUpdate({ _id: req.params.id, kho_id: lot.kho_id }, { $set: payload }, { new: true, runValidators: true });
        if (!data) return res.status(404).json({ success: false, message: 'Không tìm thấy lô hàng' });
        res.json({ success: true, data });
    } catch (error) {
        warehouseApiError(res, next, error);
    }
};

exports.getDiaChiDoiTuong = async (req, res, next) => {
    try {
        const filter = {};
        ['loai_doi_tuong', 'khach_hang_id', 'nha_cung_cap_id', 'loai_dia_chi'].forEach(field => {
            if (req.query[field]) filter[field] = req.query[field];
        });
        if (filter.nha_cung_cap_id) await assertSupplierAccess(req, filter.nha_cung_cap_id, { model: NhaCungCap });
        else {
            const storeId = assertSupplierManagement(req);
            const allowed = await NhaCungCap.find({ $or: [{ cua_hang_id: storeId }, { cua_hang_id: null }] }).select('_id').lean();
            filter.nha_cung_cap_id = { $in: allowed.map(row => row._id) };
        }

        const data = await DiaChiDoiTuong.find(filter).sort({ mac_dinh: -1, created_at: -1 });
        res.json({ success: true, data });
    } catch (error) {
        warehouseApiError(res, next, error);
    }
};

exports.getKhachHangIdDiaChi = async (req, res, next) => {
    try {
        const data = await DiaChiKhachHang.find({
            khach_hang_id: req.params.id,
            trang_thai: 'active'
        })
            .sort({ mac_dinh: -1, created_at: -1 })
            .lean();
        res.json({ success: true, data });
    } catch (error) {
        next(error);
    }
};

exports.getNhaCungCapIdDiaChi = async (req, res, next) => {
    try {
        await assertSupplierAccess(req, req.params.id, { model: NhaCungCap });
        const data = await DiaChiNcc.find({
            nha_cung_cap_id: req.params.id,
            trang_thai: 'active'
        })
            .sort({ mac_dinh: -1, created_at: -1 })
            .lean();
        res.json({ success: true, data });
    } catch (error) {
        warehouseApiError(res, next, error);
    }
};

exports.postDiaChiDoiTuong = async (req, res, next) => {
    try {
        assertSupplierManagement(req);
        if (req.body && req.body.nha_cung_cap_id) await assertSupplierAccess(req, req.body.nha_cung_cap_id, { model: NhaCungCap });
        const payload = scopedBody(req.body);
        if (!payload.loai_dia_chi) payload.loai_dia_chi = 'khac';
        await validateAddressTypeAssignment({ code: payload.loai_dia_chi, isNew: true, models: { LoaiDiaChiKhachHang } });
        const data = await DiaChiDoiTuong.create(payload);
        res.status(201).json({ success: true, data });
    } catch (error) {
        warehouseApiError(res, next, error);
    }
};

exports.putDiaChiDoiTuongId = async (req, res, next) => {
    try {
        assertSupplierManagement(req);
        if (!mongoose.isObjectIdOrHexString(req.params.id)) throw supplierError('Địa chỉ không hợp lệ.', 400);
        const existing = await DiaChiDoiTuong.findById(req.params.id).lean();
        if (!existing) throw supplierError('Không tìm thấy địa chỉ.', 404, 'supplier_not_found');
        if (existing.nha_cung_cap_id) await assertSupplierAccess(req, existing.nha_cung_cap_id, { model: NhaCungCap });
        if (req.body && req.body.nha_cung_cap_id) await assertSupplierAccess(req, req.body.nha_cung_cap_id, { model: NhaCungCap });
        const payload = scopedBody(req.body);
        if (!payload.loai_dia_chi) delete payload.loai_dia_chi;
        await validateAddressTypeAssignment({ code: Object.hasOwn(payload, 'loai_dia_chi') ? payload.loai_dia_chi : existing.loai_dia_chi,
            previousCode: existing.loai_dia_chi, models: { LoaiDiaChiKhachHang } });
        const data = await DiaChiDoiTuong.findByIdAndUpdate(req.params.id, { $set: payload }, { new: true, runValidators: true });
        if (!data) return res.status(404).json({ success: false, message: 'Không tìm thấy địa chỉ' });
        res.json({ success: true, data });
    } catch (error) {
        warehouseApiError(res, next, error);
    }
};

exports.deleteDiaChiDoiTuongId = async (req, res, next) => {
    try {
        const data = await DiaChiDoiTuong.findByIdAndDelete(req.params.id);
        if (!data) return res.status(404).json({ success: false, message: 'Không tìm thấy địa chỉ' });
        res.json({ success: true, message: 'Đã xóa địa chỉ' });
    } catch (error) {
        next(error);
    }
};

async function writeAllocationDetails(allocation, items) {
    await CTPhanBoHang.deleteMany({ phan_bo_hang_id: allocation._id });
    let totalQuantity = 0;

    for (const item of items) {
        const quantity = Number(item.so_luong) || 0;
        if (!item.hang_hoa_id || quantity <= 0) continue;
        totalQuantity += quantity;
        await CTPhanBoHang.create({
            phan_bo_hang_id: allocation._id,
            hang_hoa_id: item.hang_hoa_id,
            lo_hang_id: item.lo_hang_id || null,
            so_luong: quantity,
            ghi_chu: item.ghi_chu
        });
    }

    allocation.tong_so_luong = totalQuantity;
    await allocation.save();
}

exports.getPhanBoHang = async (req, res, next) => {
    try {
        const filter = {};
        if (req.query.kho_id) filter.kho_id = req.query.kho_id;
        if (req.query.khach_hang_id) filter.khach_hang_id = req.query.khach_hang_id;
        if (req.query.trang_thai) filter.trang_thai = req.query.trang_thai;

        const data = await PhanBoHang.find(filter)
            .populate('kho_id')
            .populate('khach_hang_id')
            .populate('don_hang_id')
            .sort({ created_at: -1 });
        res.json({ success: true, data });
    } catch (error) {
        next(error);
    }
};

exports.getDonHangIdPhanBo = async (req, res, next) => {
    try {
        const order = await DonHang.findById(req.params.id)
            .populate('khach_hang_id')
            .populate('kho_id')
            .lean();
        if (!order) return res.status(404).json({ success: false, message: 'Không tìm thấy đơn hàng' });
        const details = await CTDonHang.find({ don_hang_id: order._id })
            .populate({ path: 'hang_hoa_id', select: 'ma_hang ten_hang quan_ly_theo_lo gia_co_dinh loai_gia' })
            .populate({ path: 'lo_hang_id', select: 'ten_lo ma_lo han_su_dung ngay_nhap' })
            .lean();
        const allocations = await PhanBoHang.find({ don_hang_id: order._id })
            .sort({ created_at: -1 })
            .lean();
        const allocationIds = allocations.map(item => item._id);
        const allocationDetails = allocationIds.length
            ? await CTPhanBoHang.find({ phan_bo_hang_id: { $in: allocationIds } })
                .populate({ path: 'hang_hoa_id', select: 'ma_hang ten_hang' })
                .populate({ path: 'lo_hang_id', select: 'ten_lo ma_lo han_su_dung ngay_nhap' })
                .lean()
            : [];
        res.json({
            success: true,
            data: {
                don_hang: order,
                chi_tiet: details,
                phan_bo: allocations,
                chi_tiet_phan_bo: allocationDetails
            }
        });
    } catch (error) {
        next(error);
    }
};

exports.postPhanBoHang = async (req, res, next) => {
    try {
        const items = parseItems(req.body?.items);
        const count = await PhanBoHang.countDocuments();
        const allocation = await PhanBoHang.create({
            ma_phan_bo: req.body.ma_phan_bo || 'PB' + String(count + 1).padStart(6, '0'),
            cua_hang_id: req.body.cua_hang_id || null,
            chi_nhanh_id: req.body.chi_nhanh_id || null,
            kho_id: req.body.kho_id || null,
            khach_hang_id: req.body.khach_hang_id || null,
            don_hang_id: req.body.don_hang_id || null,
            nguoi_tao_id: req.user?._id,
            trang_thai: req.body.trang_thai === 'confirmed' ? 'confirmed' : 'draft',
            ghi_chu: req.body.ghi_chu
        });
        await writeAllocationDetails(allocation, items);
        res.status(201).json({ success: true, data: allocation, print_url: '/chung-tu-kho/phan-bo/' + allocation._id });
    } catch (error) {
        next(error);
    }
};

exports.putPhanBoHangId = async (req, res, next) => {
    try {
        const allocation = await PhanBoHang.findById(req.params.id);
        if (!allocation) return res.status(404).json({ success: false, message: 'Không tìm thấy phân bổ hàng' });
        if (allocation.trang_thai === 'confirmed') {
            return res.status(400).json({ success: false, message: 'Phân bổ đã xác nhận không thể sửa' });
        }

        Object.assign(allocation, scopedBody(req.body));
        await allocation.save();
        const items = parseItems(req.body?.items);
        if (items.length) await writeAllocationDetails(allocation, items);
        res.json({ success: true, data: allocation });
    } catch (error) {
        next(error);
    }
};

exports.putPhanBoHangIdXacNhan = async (req, res, next) => {
    try {
        const allocation = await PhanBoHang.findById(req.params.id);
        if (!allocation) return res.status(404).json({ success: false, message: 'Không tìm thấy phân bổ hàng' });
        if (allocation.trang_thai === 'cancelled') {
            return res.status(400).json({ success: false, message: 'Phân bổ đã hủy' });
        }

        allocation.trang_thai = 'confirmed';
        allocation.ngay_xac_nhan = new Date();
        await allocation.save();
        res.json({ success: true, message: 'Đã xác nhận phân bổ hàng. Tồn kho sẽ trừ ở bước giao hàng.', data: allocation, print_url: '/chung-tu-kho/phan-bo/' + allocation._id });
    } catch (error) {
        next(error);
    }
};
