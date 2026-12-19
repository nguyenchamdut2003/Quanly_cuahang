'use strict';

// Legacy decoration assigns order-level receipts to the last matching invoice,
// and shipment fallback to the first. A page alone is equivalent only when it
// contains every matching sibling of its linked orders. Preserve the full
// path otherwise (and for debt-warning filtering, which needs computed debt).
async function loadInvoiceListPage({ Model, filter, settings, page, pageSize, decorate, applyWarnings, filterWarnings }) {
    const query = () => Model.find(filter)
        .populate('khach_hang_id').populate('don_hang_id')
        .populate('kho_id').populate('nguoi_ban_id')
        .sort({ created_at: -1, _id: -1 });
    const pagination = (total, requested) => {
        const totalPages = Math.max(1, Math.ceil(total / pageSize));
        const page = Math.min(requested, totalPages);
        const skip = (page - 1) * pageSize;
        return { total, page, limit: pageSize, totalPages, from: total === 0 ? 0 : skip + 1, to: Math.min(skip + pageSize, total) };
    };
    async function fullPath() {
        const raw = await query();
        const all = filterWarnings(applyWarnings(raw.length ? await decorate(raw) : [], settings), settings);
        const p = pagination(all.length, page);
        return { invoices: all.slice((p.page - 1) * pageSize, p.page * pageSize), pagination: p };
    }
    if (settings.warnOnly) return fullPath();
    const total = await Model.countDocuments(filter);
    const p = pagination(total, page);
    if (!total) return { invoices: [], pagination: p };
    const raw = await query().skip((p.page - 1) * pageSize).limit(pageSize);
    const orderIds = [...new Set(raw.map(row => String(row.don_hang_id?._id || row.don_hang_id || '')).filter(Boolean))];
    if (orderIds.length && await Model.exists({ $and: [filter, {
        don_hang_id: { $in: orderIds }, _id: { $nin: raw.map(row => row._id) }
    }] })) return fullPath();
    return { invoices: applyWarnings(raw.length ? await decorate(raw) : [], settings), pagination: p };
}
module.exports = { loadInvoiceListPage };
