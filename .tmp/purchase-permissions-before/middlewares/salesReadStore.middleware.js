'use strict';
// Only known JSON GET endpoints. Never bypass write or history validation.
const SALES_JSON_READ = /^\/(?:api\/)?don-hang\/(?:list-options|(?:hoa-don\/)?[a-f\d]{24}\/detail)\/?$/i;
async function findSelectedStoreForSalesRead(req, Model) {
    if (req.method !== 'GET' || req.storeHistory || !SALES_JSON_READ.test(String(req.path || ''))) return null;
    const value = req.session?.cua_hang_id || req.user?.cua_hang_id;
    const id = String(value?._id || value || '').trim();
    if (!/^[a-f\d]{24}$/i.test(id)) return null;
    // No cross-request cache: store lifecycle changes must take effect immediately.
    return Model.findOne({ _id: id, trang_thai: 'active', deleted_at: null }).lean();
}
module.exports = { findSelectedStoreForSalesRead };
