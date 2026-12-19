const { TonKho, TonKhoLo, TonKhoLoQuyCach } = require('../../../models/kiot.model');
const { congTonKho, truTonKho, resolveTenQuyCachFromParams } = require('../../../services/kho.service');
const { normalizeTenQuyCach } = require('../helpers/common.helper');
const { shouldSyncQuyCach } = require('../helpers/stock.helper');

const scoped = (query, session) => session ? query.session(session) : query;

async function buildStockAdjustmentContext({ kho, item, session }) {
    const stock = item.lo_hang_id
        ? await scoped(TonKhoLo.findOne({ kho_id: kho._id, hang_hoa_id: item.hang_hoa_id, lo_hang_id: item.lo_hang_id }), session)
        : await scoped(TonKho.findOne({ kho_id: kho._id, hang_hoa_id: item.hang_hoa_id }), session);
    const tenQuyCach = normalizeTenQuyCach(item.ten_quy_cach || item.ten_thuoc_tinh || await resolveTenQuyCachFromParams({ ...item, session }));
    const syncQuyCach = await shouldSyncQuyCach(kho._id, item.hang_hoa_id, item.lo_hang_id, tenQuyCach, session);
    if (syncQuyCach && !tenQuyCach) {
        const error = new Error('Hàng có phân loại, vui lòng kiểm kho theo từng phân loại');
        error.status = 400;
        throw error;
    }
    let systemQuantity = Number(stock?.so_luong || 0);
    if (tenQuyCach) {
        const qcStock = await scoped(TonKhoLoQuyCach.findOne({
            kho_id: kho._id,
            hang_hoa_id: item.hang_hoa_id,
            lo_hang_id: item.lo_hang_id || null,
            $or: [{ ten_quy_cach: tenQuyCach }, { ten_thuoc_tinh: tenQuyCach }]
        }), session);
        systemQuantity = Number(qcStock?.so_luong || 0);
        if (!qcStock && !item.lo_hang_id && tenQuyCach === 'Chưa phân loại') {
            const hasVariants = await scoped(TonKhoLoQuyCach.exists({ kho_id: kho._id,
                hang_hoa_id: item.hang_hoa_id, lo_hang_id: null }), session);
            if (!hasVariants) systemQuantity = Number(stock?.so_luong || 0);
        }
    }
    return { systemQuantity, tenQuyCach, syncQuyCach };
}

async function applyKiemKhoDifference({ difference, kho, item, cost, userId, maPhieu, ngay, ghiChu, differenceReason, tenQuyCach, syncQuyCach, lineId, session }) {
    const fifoContext = { session, cua_hang_id: kho.cua_hang_id, fifo_line_id: String(lineId), fifo_movement_key: 'stocktake:' + lineId };
    if (difference > 0) {
        await congTonKho({
            ...fifoContext,
            kho_id: kho._id,
            hang_hoa_id: item.hang_hoa_id,
            lo_hang_id: item.lo_hang_id,
            ten_quy_cach: tenQuyCach,
            gia_tri_thuoc_tinh_id: item.gia_tri_thuoc_tinh_id,
            sync_quy_cach: syncQuyCach,
            so_luong: difference,
            gia_von: cost,
            nguoi_tao_id: userId,
            loai_phieu: 'kiem_kho',
            ma_phieu: maPhieu,
            ngay,
            ghi_chu: differenceReason || ghiChu
        });
    } else if (difference < 0) {
        await truTonKho({
            ...fifoContext,
            kho_id: kho._id,
            hang_hoa_id: item.hang_hoa_id,
            lo_hang_id: item.lo_hang_id,
            ten_quy_cach: tenQuyCach,
            gia_tri_thuoc_tinh_id: item.gia_tri_thuoc_tinh_id,
            sync_quy_cach: syncQuyCach,
            so_luong: Math.abs(difference),
            nguoi_tao_id: userId,
            loai_phieu: 'kiem_kho',
            ma_phieu: maPhieu,
            ngay,
            ghi_chu: differenceReason || ghiChu
        });
    }
}

module.exports = { buildStockAdjustmentContext, applyKiemKhoDifference };
