const { HangHoa, NhaCungCap, TonKho, LichSuKho, makeProductCode, normalizeProductPayload,
    getDefaultWarehouseForProduct, createDefaultLotFromInventory, normalizeIdParam,
    shouldRespondJson } = require('../helpers/common.helper');
const { inspectProductUsage, mutateProduct } = require('../../../services/productLifecycle.service');
const { lockStoreForWrite } = require('../../../services/warehouseWriteGuard.service');
const { assertProductManagement, productError } = require('../../../utils/productPermission');
const { assertSupplierAccess } = require('../../../utils/supplierPermission');
const { validateProductGroupAssignment } = require('../../../services/productGroupWriteGuard.service');
const { validateProductUnitAssignment } = require('../../../services/productUnitWriteGuard.service');

function selectedIds(value) {
    return [...new Set((Array.isArray(value) ? value : [value]).map(item => String(item || '').trim()).filter(Boolean))];
}

function summaryFor(items) {
    const summary = { deleted: 0, deactivated: 0, blocked: 0 };
    for (const item of items) {
        if (item.action === 'delete') summary.deleted++;
        else if (item.action === 'deactivate') summary.deactivated++;
        else if (item.action === 'blocked') summary.blocked++;
    }
    return summary;
}

function resultItem(productId, result) {
    const product = result.data || result.product || {};
    return { id: productId, productId, code: product.ma_hang || result.productCode || '',
        name: product.ten_hang || result.productName || result.name || productId,
        action: result.action, message: result.message, reasons: result.reasons || [] };
}

function blockedItem(productId, error) {
    return { id: productId, productId, name: productId, action: 'blocked', errorCode: error.code,
        message: error.status || error.statusCode ? error.message : 'Không thể xử lý hàng hóa này. Vui lòng thử lại.',
        reasons: error.reasons || error.blockers || [] };
}

function respond(req, res, result, error) {
    const status = error ? error.status || error.statusCode || 500 : 200;
    if (shouldRespondJson(req) || status === 401 || status === 403) {
        return res.status(status).json(error ? { ...result, success: false, code: error.code, message: error.message,
            reasons: error.reasons || error.blockers || [] } : { success: true, ...result });
    }
    const code = error ? (/^product_/.test(error.code || '') ? error.code : 'product_failed') : result.code;
    const params = new URLSearchParams({ [error ? 'error' : 'success']: code || 'product_updated', message: error ? error.message : result.message });
    if (result && result.summary) for (const [key, count] of Object.entries(result.summary)) params.set(key, String(count));
    const productId = normalizeIdParam(req.params && req.params.id);
    return res.redirect('/hang-hoa?' + params + (productId && (!result || result.action !== 'delete') ? '#p-' + encodeURIComponent(productId) : ''));
}

function handleError(req, res, next, error) {
    if (error && error.code === 11000) error = productError('Mã hàng hóa đã tồn tại.', 409, 'product_duplicate_code');
    if (error && (error.status || error.statusCode)) return respond(req, res, null, error);
    return next(error);
}

function lotOptions(req, session) {
    return { session,
        ma_lo: String(req?.body?.initial_lot_ma || '').trim() || undefined,
        ten_lo: String(req?.body?.initial_lot_ten || '').trim() || undefined,
        han_su_dung: req?.body?.initial_lot_han_su_dung ? new Date(req.body.initial_lot_han_su_dung) : undefined };
}

function editablePayload(req, preserveStatus) {
    if (Object.hasOwn(req.body || {}, 'trang_thai') && !['active', 'inactive'].includes(req.body.trang_thai)) {
        throw productError('Trạng thái hàng hóa không hợp lệ.', 400, 'product_invalid');
    }
    const payload = normalizeProductPayload(req.body, { preserveStatus });
    // Missing hidden fields must never reset prices through normalizer defaults.
    const {typeForKey}=require('../../../utils/permissionData');
    const {priceAllowed}=require('../../../services/permissionPolicy.service');
    for(const field of Object.keys(payload)){
        const type=typeForKey(field,'mixed');
        if(type&&(!priceAllowed(req.user,type)||preserveStatus&&!Object.hasOwn(req.body||{},field)))delete payload[field];
    }
    if (!payload.ten_hang) throw productError('Vui lòng nhập tên hàng hóa.', 400, 'product_missing_name');
    for (const field of ['ma_hang', 'nhom_hang_id', 'don_vi_tinh_id', 'nha_cung_cap_id']) if (!payload[field]) delete payload[field];
    return payload;
}

async function add(req, res, next) {
    try {
        const storeId = assertProductManagement(req);
        const payload = editablePayload(req, false);
        if (!payload.ma_hang) payload.ma_hang = await makeProductCode();
        const initialQty = Number(payload.ton_ban_dau || 0);
        if (payload.trang_thai === 'inactive' && initialQty > 0) throw productError('Hàng hóa ngừng kinh doanh không thể có tồn ban đầu.', 409, 'product_blocked');
        if (payload.trang_thai === 'inactive') payload.ngung_kinh_doanh_at = new Date();
        const created = await HangHoa.db.transaction(async session => {
            await lockStoreForWrite(storeId, session, HangHoa.db, true);
            if (payload.nhom_hang_id) await validateProductGroupAssignment({ groupId: payload.nhom_hang_id,
                storeId, isNew: true, connection: HangHoa.db, session });
            await validateProductUnitAssignment({ unitId: payload.don_vi_tinh_id, connection: HangHoa.db, session });
            if (payload.nha_cung_cap_id) await assertSupplierAccess(req, payload.nha_cung_cap_id, { model: NhaCungCap, session });
            const product = (await HangHoa.create([payload], { session }))[0];
            if (initialQty > 0) {
                const warehouse = await getDefaultWarehouseForProduct(product, req, { session });
                if (!warehouse) throw productError('Cần có kho đang hoạt động để nhập tồn ban đầu.', 409, 'product_warehouse_required');
                const inventory = !product.quan_ly_theo_lo ? await require('../../../services/kho.service').congTonKho({
                    cua_hang_id: warehouse.cua_hang_id, kho_id: warehouse._id, hang_hoa_id: product._id,
                    so_luong: initialQty, gia_von: Number(product.gia_von || 0), nguoi_tao_id: req.user?._id,
                    loai_phieu: 'dieu_chinh', ma_phieu: 'TON_DAU_' + (product.ma_hang || product._id),
                    fifo_movement_key: 'opening:' + product._id, fifo_document_type: 'opening', fifo_line_id: product._id,
                    ghi_chu: 'Tồn ban đầu', session
                }) : await TonKho.findOneAndUpdate(
                    { kho_id: warehouse._id, hang_hoa_id: product._id },
                    { $setOnInsert: { cua_hang_id: warehouse.cua_hang_id, chi_nhanh_id: warehouse.chi_nhanh_id,
                        kho_id: warehouse._id, hang_hoa_id: product._id }, $inc: { so_luong: initialQty } },
                    { session, upsert: true, new: true, setDefaultsOnInsert: true }).lean();
                const lots = product.quan_ly_theo_lo ? await createDefaultLotFromInventory(product, [inventory], req,
                    { ...lotOptions(req, session), ghi_chu: 'Tạo từ tồn ban đầu' }) : [];
                if (LichSuKho && product.quan_ly_theo_lo) await LichSuKho.create([{
                    cua_hang_id: warehouse.cua_hang_id, chi_nhanh_id: warehouse.chi_nhanh_id,
                    kho_id: warehouse._id, hang_hoa_id: product._id, lo_hang_id: lots[0]?._id || undefined,
                    nguoi_tao_id: req.user?._id, loai_phieu: 'dieu_chinh', ma_phieu: 'TON_DAU_' + (product.ma_hang || product._id),
                    so_luong_thay_doi: initialQty, ton_kho_sau: Number(inventory.so_luong || 0),
                    gia_tri_thay_doi: initialQty * Number(product.gia_von || 0), ghi_chu: 'Tồn ban đầu'
                }], { session });
            }
            return product;
        });
        return respond(req, res, { action: 'create', code: 'created', message: 'Đã tạo hàng hóa.', data: created });
    } catch (error) { return handleError(req, res, next, error); }
}

async function update(req, res, next) {
    try {
        const storeId = assertProductManagement(req);
        const payload = editablePayload(req, true);
        for (const field of ['mo_ta', 'ghi_chu_dat_hang']) {
            if (!Object.hasOwn(req.body || {}, field)) delete payload[field];
        }
        if (payload.nha_cung_cap_id) await assertSupplierAccess(req, payload.nha_cung_cap_id, { model: NhaCungCap });
        const result = await mutateProduct({ productId: normalizeIdParam(req.params && req.params.id), storeId,
            operation: 'update', payload,
            beforeUpdate: async ({ product, payload: changes, session }) => {
                if (Object.hasOwn(changes, 'don_vi_tinh_id')) await validateProductUnitAssignment({ unitId: changes.don_vi_tinh_id, previousUnitId: product.don_vi_tinh_id, connection: HangHoa.db, session });
                if (Object.hasOwn(changes, 'nhom_hang_id')) await validateProductGroupAssignment({
                    groupId: changes.nhom_hang_id, previousGroupId: product.nhom_hang_id,
                    storeId, connection: HangHoa.db, session });
            },
            afterUpdate: async ({ previousProduct, updatedProduct, session }) => {
                if (!previousProduct.quan_ly_theo_lo && updatedProduct.quan_ly_theo_lo) {
                    const inventoryRows = await TonKho.find({ hang_hoa_id: updatedProduct._id, so_luong: { $gt: 0 } }).session(session).lean();
                    await createDefaultLotFromInventory(updatedProduct, inventoryRows, req, lotOptions(req, session));
                }
            } });
        return respond(req, res, result);
    } catch (error) { return handleError(req, res, next, error); }
}

async function remove(req, res, next) {
    try {
        const storeId = assertProductManagement(req);
        const productId = normalizeIdParam(req.params && req.params.id);
        const result = await mutateProduct({ productId, storeId, operation: 'remove' });
        const items = [resultItem(productId, result)];
        return respond(req, res, { ...result, items, summary: summaryFor(items) });
    } catch (error) {
        if (error.status || error.statusCode) {
            const items = [blockedItem(normalizeIdParam(req.params && req.params.id), error)];
            return respond(req, res, { items, summary: summaryFor(items) }, error);
        }
        return handleError(req, res, next, error);
    }
}

async function deletionPreview(req, res, next) {
    try {
        const storeId = assertProductManagement(req);
        const ids = selectedIds(req.body && (req.body.ids || req.body.id));
        if (!ids.length) throw productError('Vui lòng chọn hàng hóa cần xử lý.', 400, 'product_no_selection');
        const items = [];
        for (const productId of ids) {
            try {
                const usage = await inspectProductUsage({ productId, storeId });
                items.push({ ...resultItem(productId, usage), dependencies: usage.dependencies || {}, relatedStoreIds: usage.relatedStoreIds || [] });
            } catch (error) { items.push(blockedItem(productId, error)); }
        }
        return res.json({ success: true, items, summary: summaryFor(items) });
    } catch (error) { return handleError(req, res, next, error); }
}

async function removeSelected(req, res, next) {
    try {
        const storeId = assertProductManagement(req);
        const ids = selectedIds(req.body && req.body.ids);
        if (!ids.length) throw productError('Vui lòng chọn hàng hóa cần xử lý.', 400, 'product_no_selection');
        const items = [];
        for (const productId of ids) {
            try { items.push(resultItem(productId, await mutateProduct({ productId, storeId, operation: 'remove' }))); }
            catch (error) { items.push(blockedItem(productId, error)); }
        }
        const summary = summaryFor(items);
        const message = `Đã xóa ${summary.deleted} hàng hóa chưa sử dụng, ngừng kinh doanh ${summary.deactivated} hàng hóa; ${summary.blocked} hàng hóa bị chặn.`;
        if (!shouldRespondJson(req) && req.session) req.session.productLifecycleResults = items;
        return respond(req, res, { code: 'product_bulk_processed', message, items, summary });
    } catch (error) { return handleError(req, res, next, error); }
}

module.exports = { add, update, remove, removeSelected, deletionPreview };
