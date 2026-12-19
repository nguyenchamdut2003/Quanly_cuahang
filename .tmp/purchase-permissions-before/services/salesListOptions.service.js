'use strict';
// Keep original catalog visibility rules; only move the time of loading.
async function loadSalesListOptions({ models, storeId, kind, addAverageCost }) {
    const { VatChua, KhachHang, SoQuy } = models;
    const cashBookQuery = storeId ? { trang_thai: 'active', $or: [{ cua_hang_id: storeId }, { cua_hang_id: { $exists: false } }, { cua_hang_id: null }] } : { trang_thai: 'active' };
    if (kind === 'cash') return { cashBooks: await SoQuy.find(cashBookQuery).sort({ ten_so_quy: 1 }).lean() };
    const vatQuery = { cua_hang_id: storeId, trang_thai: 'active' };
    const vatQueryRequest = VatChua.find(vatQuery).sort(kind === 'invoice' ? { ten_vat_chua: 1, ma_vat_chua: 1 } : { ten_vat_chua: 1 })
        .select(kind === 'invoice' ? 'ma_vat_chua ten_vat_chua so_luong_ton' : 'ten_vat_chua ma_vat_chua').lean();
    async function loadCustomers() {
        const base = { trang_thai: { $ne: 'inactive' } };
        const find = filter => KhachHang.find(filter).sort({ ten_khach_hang: 1 }).select('ma_khach_hang ten_khach_hang sdt sdt2').lean();
        const scoped = await find({ ...base, cua_hang_id: storeId });
        return scoped.length ? scoped : find(base);
    }
    const [vatChuaList, customers, cashBooks] = await Promise.all([
        vatQueryRequest,
        kind === 'invoice' ? loadCustomers() : [],
        kind === 'order' ? SoQuy.find(cashBookQuery).sort({ ten_so_quy: 1 }).lean() : []
    ]);
    if (vatChuaList.length) await addAverageCost(storeId, vatChuaList);
    return { vatChuaList, customers, cashBooks };
}
module.exports = { loadSalesListOptions };
