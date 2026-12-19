const mongoose = require('mongoose');
const { cachedFence, rememberFence } = require('./purchaseReturnTransaction.service');

const metadataFields = new Set(['ghi_chu', 'created_at', 'updated_at', '__v']);
const referenceFields = new Set(['nha_cung_cap_id', 'doi_tuong_id', 'doi_tuong_type', 'loai_doi_tuong', 'source_id', 'source_type',
    'phieu_nhap_id', 'phieu_nhap_tong_hop_id', 'phieu_tra_nhap_id', 'phieu_tra_hang_nhap_id', 'phieu_tra_tong_hop_id',
    'phieu_tam_ung_id', 'phieu_thanh_toan_id', 'nhap_vat_chua_id', 'xuat_vat_chua_id', 'phieu_xuat_id',
    'loai_nguoi_nhan', 'nguoi_nhan', 'phieu_nhan_id']);
const parentFields = {
    phieu_nhap_id: 'PhieuNhap', phieu_nhap_tong_hop_id: 'PhieuNhapTongHop',
    phieu_tra_nhap_id: 'PhieuTraHangNhap', phieu_tra_hang_nhap_id: 'PhieuTraHangNhap',
    phieu_tra_tong_hop_id: 'PhieuTraHangTongHop', phieu_tam_ung_id: 'PhieuTamUng',
    phieu_thanh_toan_id: 'PhieuThuChi', nhap_vat_chua_id: 'NhapVatChua', xuat_vat_chua_id: 'XuatVatChua',
    phieu_xuat_id: 'PhieuXuatNoiBo', phieu_nhan_id: 'PhieuNhap'
};
const sourceModels = { phieu_nhap: 'PhieuNhap', phieu_tra_hang_nhap: 'PhieuTraHangNhap', phieu_nhap_tong_hop: 'PhieuNhapTongHop', xuat_noi_bo: 'PhieuXuatNoiBo' };
const transactionalCollections = new Set(['phieu_nhap', 'phieu_nhap_tong_hop', 'gop_phieu_nhap', 'ct_phieu_nhap',
    'phieu_tra_hang_nhap', 'phieu_tra_hang_nhap_tong_hop', 'ct_phieu_tra_hang_nhap',
    'phieu_tam_ung', 'phieu_thanh_toan_tam_ung', 'cong_no_nha_cung_cap', 'giao_dich_cong_no_nha_cung_cap',
    'phieu_thu_chi', 'nhap_vat_chua', 'xuat_vat_chua', 'phieu_xuat_noi_bo', 'ct_xuat_noi_bo']);
const idText = value => String(value && value._id || value || '');
const error = (message, code, status = 409) => Object.assign(new Error(message), { code, status, statusCode: status });

function supplierReferencePaths(schema, prefix = '') {
    const paths = [];
    if (!schema || !schema.eachPath) return paths;
    schema.eachPath((name, type) => {
        if (type.options && type.options.ref === 'NhaCungCap'
            || type.caster && type.caster.options && type.caster.options.ref === 'NhaCungCap') paths.push(prefix + name);
        if (type.schema) paths.push(...supplierReferencePaths(type.schema, prefix + name + '.'));
    });
    return paths;
}

function supplierRelatedSchema(schema) {
    return supplierReferencePaths(schema).length > 0
        || Object.keys(parentFields).some(field => schema.path(field))
        || Boolean(schema.path('doi_tuong_id') && schema.path('doi_tuong_type'));
}

function updateFields(update) {
    if (!update || Array.isArray(update)) return [];
    return Object.entries(update).flatMap(([field, value]) => field.startsWith('$') ? Object.keys(value || {}) : [field]);
}

function supplierReferenceChanged(update) {
    return updateFields(update).some(field => referenceFields.has(field.split('.')[0]));
}

function supplierUpdateRelevant(schema, update) {
    if (!supplierRelatedSchema(schema)) return false;
    if (Array.isArray(update)) return true;
    return supplierReferenceChanged(update) || transactionalCollections.has(schema.options.collection)
        && updateFields(update).some(field => !metadataFields.has(field));
}

async function lockSupplierForWrite({ supplierId, storeId, session, connection = mongoose.connection,
    requireActive = true, lockStore = true }) {
    supplierId = supplierId && (supplierId._id || supplierId);
    storeId = storeId && (storeId._id || storeId);
    if (!session || !session.inTransaction()) throw error('Thao tác nhà cung cấp cần transaction MongoDB.', 'SUPPLIER_TRANSACTION_REQUIRED', 503);
    if (!mongoose.isObjectIdOrHexString(supplierId) || storeId && !mongoose.isObjectIdOrHexString(storeId)) {
        throw error('Nhà cung cấp hoặc cửa hàng không hợp lệ.', 'SUPPLIER_INVALID', 400);
    }
    // Keep the shared ordering: store/warehouse first, then supplier. A global
    // supplier is serialized by its own row even when another store writes it.
    if (lockStore && storeId) {
        await require('./warehouseWriteGuard.service').lockStoreForWrite(storeId, session, connection, requireActive);
    }
    const cached = cachedFence(session, connection, 'NhaCungCap', supplierId, (row, proof) =>
      (!storeId || row.cua_hang_id == null || idText(row.cua_hang_id) === idText(storeId)) && (!requireActive || proof.active === true));
    if (cached) return cached;
    const filter = { _id: supplierId };
    if (storeId) filter.$or = [{ cua_hang_id: storeId }, { cua_hang_id: null }];
    if (requireActive) filter.trang_thai = 'active';
    const supplier = await connection.model('NhaCungCap').findOneAndUpdate(filter, { $inc: { __v: 1 } }, { session, returnDocument: 'after' });
    if (!supplier) throw error(requireActive
        ? 'Nhà cung cấp không tồn tại, không thuộc phạm vi cửa hàng hoặc đã Ngừng hoạt động.'
        : 'Không tìm thấy nhà cung cấp trong phạm vi cửa hàng.', 'SUPPLIER_UNAVAILABLE', requireActive ? 409 : 404);
    return rememberFence(session, connection, 'NhaCungCap', supplierId, supplier, { active: requireActive });
}

function valuesAtPath(row, path) {
    const parts = path.split('.');
    function walk(value, index) {
        if (Array.isArray(value)) return value.flatMap(item => walk(item, index));
        if (index === parts.length) return value == null ? [] : [value];
        return value == null ? [] : walk(value[parts[index]], index + 1);
    }
    return walk(row, 0);
}

async function supplierScopes(model, row, session, visited = new Set(), depth = 0, inheritedStoreId) {
    if (depth > 4) return [];
    let effectiveStoreId = row.cua_hang_id || inheritedStoreId;
    if (!effectiveStoreId && row.kho_id) {
        if (!model.db.models.Kho) throw error('Không thể xác định cửa hàng của kho liên kết nhà cung cấp.', 'SUPPLIER_SOURCE_NOT_FOUND', 400);
        const warehouseId = row.kho_id._id || row.kho_id;
        const warehouse = cachedFence(session, model.db, 'Kho', warehouseId, undefined, true) || await model.db.models.Kho.findById(warehouseId).select('cua_hang_id').session(session).lean();
        if (!warehouse) throw error('Không tìm thấy kho liên kết nhà cung cấp.', 'SUPPLIER_SOURCE_NOT_FOUND', 400);
        effectiveStoreId = warehouse.cua_hang_id;
    }
    const scopes = [];
    for (const path of supplierReferencePaths(model.schema)) for (const value of valuesAtPath(row, path)) {
        if (value) scopes.push({ supplierId: value, storeId: effectiveStoreId });
    }
    if ((row.doi_tuong_type === 'nha_cung_cap' || row.loai_doi_tuong === 'nha_cung_cap') && row.doi_tuong_id) {
        scopes.push({ supplierId: row.doi_tuong_id, storeId: effectiveStoreId });
    }
    // Internal-use vouchers currently retain a recipient label rather than an
    // ObjectId. Fence any exact matching supplier; unrelated free-text labels
    // retain their existing behavior. No supplier or voucher is remapped.
    if (row.loai_nguoi_nhan === 'nha_cung_cap' && row.nguoi_nhan && model.db.models.NhaCungCap) {
        const label = String(row.nguoi_nhan).trim();
        const filter = { $or: [{ ten_ncc: label }, { ten_cong_ty: label }, { ma_ncc: label }] };
        if (effectiveStoreId) filter.$and = [{ $or: [{ cua_hang_id: effectiveStoreId }, { cua_hang_id: null }] }];
        const suppliers = await model.db.models.NhaCungCap.find(filter).session(session).lean();
        for (const supplier of suppliers) scopes.push({ supplierId: supplier._id, storeId: effectiveStoreId });
    }
    const links = Object.entries(parentFields).filter(([field]) => row[field]).map(([field, name]) => ({ id: row[field], name }));
    if (row.source_id && sourceModels[row.source_type]) links.push({ id: row.source_id, name: sourceModels[row.source_type] });
    if (model.collection.name === 'xuat_vat_chua' && row.source_type === 'manual' && row.loai_xuat === 'tra_hang_nhap' && row.source_id) {
        links.push({ id: row.source_id, name: 'NhapVatChua' });
    }
    for (const allocation of row.allocations || []) for (const [field, name] of Object.entries(parentFields)) {
        if (allocation[field]) links.push({ id: allocation[field], name });
    }
    for (const link of links) {
        const parentModel = model.db.models[link.name];
        if (!parentModel) continue;
        const key = link.name + ':' + idText(link.id);
        if (visited.has(key)) continue;
        visited.add(key);
        const parent = await parentModel.findById(link.id).session(session).lean();
        if (!parent) throw error('Không tìm thấy chứng từ liên kết nhà cung cấp.', 'SUPPLIER_SOURCE_NOT_FOUND', 400);
        scopes.push(...await supplierScopes(parentModel, parent, session, visited, depth + 1, effectiveStoreId));
    }
    return scopes;
}

async function guardSupplierRows({ model, rows, session, isNew = false, update, referenceChanged = false }) {
    const collection = model.collection.name;
    const fields = updateFields(update);
    if (collection === 'nha_cung_cap') {
        if (isNew) return;
        // Lifecycle/ordinary master-data edits have their own authorization.
        // Only balance movements need an active supplier here; version-fence
        // updates must not recurse into this method.
        if (!fields.some(field => ['tong_no', 'tong_mua'].includes(field))) return;
    } else if (!transactionalCollections.has(collection) && !isNew && !referenceChanged && !supplierReferenceChanged(update)) {
        // Existing goods/lots must remain sellable after supplier deactivation.
        return;
    }
    const scopes = new Map();
    for (const row of rows) {
        const rowScopes = collection === 'nha_cung_cap'
            ? [{ supplierId: row._id, storeId: row.cua_hang_id }]
            : await supplierScopes(model, row, session);
        for (const scope of rowScopes) scopes.set(idText(scope.supplierId) + ':' + idText(scope.storeId), scope);
    }
    for (const key of [...scopes.keys()].sort()) await lockSupplierForWrite({ ...scopes.get(key), session,
        connection: model.db, lockStore: false, requireActive: transactionalCollections.has(collection) || collection === 'nha_cung_cap' });
}

module.exports = { lockSupplierForWrite, guardSupplierRows, supplierReferencePaths, supplierRelatedSchema,
    supplierUpdateRelevant, supplierReferenceChanged };
