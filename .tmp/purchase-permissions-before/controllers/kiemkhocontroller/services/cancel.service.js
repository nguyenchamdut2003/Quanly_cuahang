const { PhieuKiemKho } = require('../../../models/kiot.model');
const { activeKiemKhoDocumentFilter } = require('../helpers/filter.helper');
const { rollbackKiemKhoStock, withKiemKhoTransaction } = require('./rollback.service');

async function cancelKiemKho({ id, userId, session }) {
    if (!session) return withKiemKhoTransaction(activeSession => cancelKiemKho({ id, userId, session: activeSession }));
    const phieu = await PhieuKiemKho.findOne(activeKiemKhoDocumentFilter({ _id: id })).session(session);
    if (!phieu) return { status: 404, body: { success: false, message: 'Không tìm thấy phiếu kiểm kho' } };
    if (phieu.trang_thai === 'cancelled') return { status: 200, body: { success: true, message: 'Phiếu đã hủy' } };
    await rollbackKiemKhoStock(phieu, userId, session);
    phieu.trang_thai = 'cancelled';
    phieu.trang_thai_du_lieu = 'inactive';
    await phieu.save({ session });
    return { status: 200, body: { success: true, message: 'Đã hủy phiếu kiểm kho' } };
}

module.exports = { cancelKiemKho };
