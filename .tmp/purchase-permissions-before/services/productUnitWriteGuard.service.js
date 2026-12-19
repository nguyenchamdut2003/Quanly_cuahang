// Retired units remain attached to existing products and historical documents.
const { productError } = require('../utils/productPermission');
const idText = value => String(value && value._id || value || '');

async function validateProductUnitAssignment({ unitId, previousUnitId, connection, session }) {
    const id = idText(unitId);
    if (!id || id === idText(previousUnitId)) return;
    if (!/^[a-f\d]{24}$/i.test(id)) throw productError('Đơn vị tính không hợp lệ.', 400, 'unit_invalid');
    // Fence the unit row in the same transaction as the product write so
    // concurrent deactivation cannot race a new assignment.
    if (!session || !session.inTransaction()) throw productError('Cần giao dịch MongoDB khi đổi đơn vị tính.', 503, 'unit_transaction_required');
    const unit = await connection.model('DonViTinh').findOneAndUpdate(
        { _id: id, trang_thai: { $ne: 'inactive' } },
        { $inc: { __v: 1 } }, { session, returnDocument: 'after', timestamps: false }
    );
    if (!unit) throw productError('Đơn vị tính đã ngừng sử dụng hoặc không tồn tại. Vui lòng chọn đơn vị tính khác.', 409, 'unit_unavailable');
}
module.exports = { validateProductUnitAssignment };
