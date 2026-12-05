const mongoose = require('mongoose');
const { cachedFence, rememberFence } = require('./purchaseReturnTransaction.service');
const { AsyncLocalStorage } = require('node:async_hooks');

const movementContext = new AsyncLocalStorage();
const metadataFields = new Set(['ghi_chu', 'created_at', 'updated_at', '__v']);
const stockCollections = new Set(['ton_kho', 'ton_kho_lo', 'ton_kho_lo_quy_cach', 'lo_hang', 'lich_su_kho']);
const masterCollections = new Set(['gia_ban_hang_hoa', 'ct_bang_gia', 'gia_tri_thuoc_tinh']);
const documentLines = {
  phieu_nhap: ['CTPhieuNhap', 'phieu_nhap_id'], don_hang: ['CTDonHang', 'don_hang_id'],
  hoa_don_ban_hang: ['CTHoaDonBanHang', 'hoa_don_id'], phieu_tra_hang: ['CTPhieuTraHang', 'phieu_tra_hang_id'],
  phieu_tra_hang_nhap: ['CTPhieuTraHangNhap', 'phieu_tra_nhap_id'], phieu_kiem_kho: ['CTPhieuKiemKho', 'phieu_kiem_kho_id'],
  phieu_xuat_noi_bo: ['CTXuatNoiBo', 'phieu_xuat_id'], phieu_xuat_huy: ['CTXuatHuy', 'phieu_xuat_huy_id'],
  phan_bo_hang: ['CTPhanBoHang', 'phan_bo_hang_id']
};
const parentModels = {
  phieu_nhap_id: 'PhieuNhap', don_hang_id: 'DonHang', hoa_don_id: 'HoaDonBanHang',
  phieu_tra_hang_id: 'PhieuTraHang', phieu_tra_nhap_id: 'PhieuTraHangNhap',
  phieu_kiem_kho_id: 'PhieuKiemKho', phieu_xuat_id: 'PhieuXuatNoiBo',
  phieu_xuat_huy_id: 'PhieuXuatHuy', phan_bo_hang_id: 'PhanBoHang'
};
const idText = value => String(value && value._id || value || '');
const productIsActive = product => product && (product.trang_thai === 'active' || product.trang_thai == null);
const guardError = (message, code = 'PRODUCT_UNAVAILABLE', status = 409) =>
  Object.assign(new Error(message), { code, status, statusCode: status });

function productReferencePaths(schema, prefix = '') {
  const paths = [];
  if (!schema || !schema.eachPath) return paths;
  schema.eachPath((name, type) => {
    if (type.options && type.options.ref === 'HangHoa'
      || type.caster && type.caster.options && type.caster.options.ref === 'HangHoa') paths.push(prefix + name);
    if (type.schema) paths.push(...productReferencePaths(type.schema, prefix + name + '.'));
  });
  return paths;
}

function productRelatedSchema(schema) {
  return productReferencePaths(schema).length > 0 || Boolean(documentLines[schema.options.collection]) || schema.options.collection === 'van_don';
}

function updateFields(update) {
  return Object.entries(update || {}).flatMap(([key, value]) => key.startsWith('$') ? Object.keys(value || {}) : [key]);
}

function productUpdateRelevant(schema, update) {
  if (!productRelatedSchema(schema)) return false;
  if (Array.isArray(update)) return true;
  return updateFields(update).some(field => !metadataFields.has(field));
}

async function lockProductForWrite({ productId, storeId, session, connection = mongoose.connection,
  requireActive = true, lockStore = true }) {
  productId = productId && (productId._id || productId);
  storeId = storeId && (storeId._id || storeId);
  if (!session || !session.inTransaction()) throw guardError('Thao tác hàng hóa cần transaction MongoDB.', 'PRODUCT_TRANSACTION_REQUIRED', 503);
  if (!mongoose.isObjectIdOrHexString(productId) || storeId && !mongoose.isObjectIdOrHexString(storeId)) {
    throw guardError('Hàng hóa hoặc cửa hàng không hợp lệ.', 'PRODUCT_INVALID', 400);
  }
  if (lockStore && storeId) await require('./warehouseWriteGuard.service').lockStoreForWrite(storeId, session, connection, requireActive);
  const cached = cachedFence(session, connection, 'HangHoa', productId, (row, proof) =>
    (!storeId || row.cua_hang_id == null || idText(row.cua_hang_id) === idText(storeId)) && (!requireActive || proof.active === true));
  if (cached) return cached;
  const filter = { _id: productId };
  if (storeId) filter.$or = [{ cua_hang_id: storeId }, { cua_hang_id: null }];
  if (requireActive) filter.trang_thai = { $in: ['active', null] };
  // This fence is shared with lifecycle inspection/deletion and must not alter
  // the business metadata timestamp.
  const product = await connection.model('HangHoa').findOneAndUpdate(filter, { $inc: { __v: 1 } },
    { session, returnDocument: 'after', timestamps: false });
  if (!product) throw guardError(requireActive
    ? 'Hàng hóa không tồn tại, không thuộc cửa hàng hoặc đã Ngừng kinh doanh.'
    : 'Không tìm thấy hàng hóa trong phạm vi cửa hàng.', 'PRODUCT_UNAVAILABLE', requireActive ? 409 : 404);
  return rememberFence(session, connection, 'HangHoa', productId, product, { active: requireActive });
}

function valuesAtPath(value, path) {
  const parts = path.split('.');
  function walk(row, index) {
    if (Array.isArray(row)) return row.flatMap(item => walk(item, index));
    if (index === parts.length) return row == null ? [] : [row];
    return row == null ? [] : walk(row[parts[index]], index + 1);
  }
  return walk(value, 0);
}

async function findOne(connection, modelName, filter, session) {
  const model = connection.models[modelName];
  return model ? model.findOne(filter).session(session).lean() : null;
}

function scopeMatches(source, storeId, warehouseId) {
  return source && (!storeId || idText(source.cua_hang_id) === idText(storeId))
    && (!warehouseId || idText(source.kho_id) === idText(warehouseId));
}

function predatesDeactivation(source, product) {
  const created = new Date(source && source.created_at).getTime();
  // Legacy updated_at can change during unrelated metadata edits; it cannot
  // establish when trading stopped. Missing lifecycle evidence fails closed.
  const cutoff = product.ngung_kinh_doanh_at && new Date(product.ngung_kinh_doanh_at).getTime();
  return Number.isFinite(created) && Number.isFinite(cutoff) && created <= cutoff;
}

function sourceUnavailable() {
  return guardError('Hàng hóa đã Ngừng kinh doanh; chứng từ gốc không hợp lệ cho trả hàng hoặc điều chỉnh.', 'PRODUCT_HISTORICAL_SOURCE_INVALID');
}

async function verifiedOriginalLine({ connection, session, product, storeId, warehouseId, source, lineModel, parentField, lineId, line }) {
  if (!product.ngung_kinh_doanh_at || !Number.isFinite(new Date(product.ngung_kinh_doanh_at).getTime())) {
    throw guardError('Chưa xác định được thời điểm Ngừng kinh doanh của hàng hóa; cần đối soát trước khi trả hàng hoặc điều chỉnh tồn.', 'PRODUCT_HISTORICAL_BOUNDARY_UNKNOWN');
  }
  if (!scopeMatches(source, storeId, warehouseId) || !predatesDeactivation(source, product)
    || source.deleted_at || source.trang_thai_du_lieu === 'inactive'
    || ['draft', 'pending', 'processing', 'cancelled', 'huy', 'merged', 'failed'].includes(source.trang_thai)) throw sourceUnavailable();
  const filter = { [parentField]: source._id, hang_hoa_id: product._id };
  if (lineId) filter._id = lineId;
  else if (line) {
    if (line.lo_hang_id) filter.$or = [{ lo_hang_id: line.lo_hang_id }, { 'lot_allocations.lo_hang_id': line.lo_hang_id }];
    if (line.gia_tri_thuoc_tinh_id) filter.gia_tri_thuoc_tinh_id = line.gia_tri_thuoc_tinh_id;
  }
  const original = await findOne(connection, lineModel, filter, session);
  if (!original) throw sourceUnavailable();
  // A line ID cannot be transplanted from another product, lot or variant.
  if (line) for (const field of ['lo_hang_id', 'gia_tri_thuoc_tinh_id']) {
    if (line[field] && idText(line[field]) !== idText(original[field])
      && !(field === 'lo_hang_id' && (original.lot_allocations || []).some(item => idText(item.lo_hang_id) === idText(line[field])))) throw sourceUnavailable();
  }
  assertSameSpecification(line, original);
  return original;
}

function assertSameSpecification(requested, original) {
  const normalize = value => String(value || '').trim().replace(/\s+/g, ' ');
  const name = normalize(requested && (requested.ten_quy_cach || requested.ten_thuoc_tinh));
  if (!name) return;
  const names = [original.ten_quy_cach, original.ten_thuoc_tinh,
    ...(original.lot_info && original.lot_info.quy_cach_items || []).map(item => item.ten_quy_cach || item.ten_thuoc_tinh)]
    .map(normalize).filter(Boolean);
  if (!(names.length ? names : ['Chưa phân loại']).includes(name)) throw sourceUnavailable();
}

async function verifyReturnLine({ model, row, product, storeId, warehouseId, session }) {
  const connection = model.db;
  if (model.collection.name === 'ct_phieu_tra_hang' && row.loai_dong !== 'hang_doi') {
    const slip = await findOne(connection, 'PhieuTraHang', { _id: row.phieu_tra_hang_id }, session);
    if (!scopeMatches(slip, storeId, warehouseId) || !slip.hoa_don_id || slip.deleted_at
      || slip.trang_thai_du_lieu === 'inactive' || slip.trang_thai === 'cancelled') throw sourceUnavailable();
    const source = await findOne(connection, 'HoaDonBanHang', { _id: slip.hoa_don_id }, session);
    // Sales returns may be received at another active warehouse of the same
    // store. The return's warehouse is checked separately from the old sale.
    if (source && source.kho_id && connection.models.Kho) {
      const originalWarehouse = await findOne(connection, 'Kho', { _id: source.kho_id, cua_hang_id: storeId }, session);
      if (!originalWarehouse) throw sourceUnavailable();
    }
    await verifiedOriginalLine({ connection, session, product, storeId, warehouseId: source && source.kho_id, source,
      lineModel: 'CTHoaDonBanHang', parentField: 'hoa_don_id', lineId: row.ct_hoa_don_id, line: row });
    return true;
  }
  if (model.collection.name === 'ct_phieu_tra_hang_nhap') {
    const slip = await findOne(connection, 'PhieuTraHangNhap', { _id: row.phieu_tra_nhap_id }, session);
    if (!scopeMatches(slip, storeId, warehouseId) || slip.deleted_at
      || slip.trang_thai_du_lieu === 'inactive' || slip.trang_thai === 'cancelled') throw sourceUnavailable();
    const receiptId = row.phieu_nhap_id || slip.phieu_nhap_id;
    if (!receiptId || slip.phieu_nhap_id && idText(receiptId) !== idText(slip.phieu_nhap_id)) throw sourceUnavailable();
    const source = await findOne(connection, 'PhieuNhap', { _id: receiptId }, session);
    await verifiedOriginalLine({ connection, session, product, storeId, warehouseId, source,
      lineModel: 'CTPhieuNhap', parentField: 'phieu_nhap_id', lineId: row.ct_phieu_nhap_id, line: row });
    return true;
  }
  return false;
}

async function resolveScope(model, row, session, inherited = {}) {
  let storeId = row.cua_hang_id || inherited.storeId;
  let warehouseId = row.kho_id || inherited.warehouseId;
  const shipment = model.collection.name === 'van_don';
  for (const [field, name] of Object.entries(parentModels)) if (row[field] && model.db.models[name]) {
    const parent = await findOne(model.db, name, { _id: row[field] }, session);
    if (!parent) throw guardError('Không tìm thấy chứng từ liên kết hàng hóa.', 'PRODUCT_SOURCE_NOT_FOUND', 400);
    const originalSale = model.collection.name === 'phieu_tra_hang' && field === 'hoa_don_id';
    if (storeId && parent.cua_hang_id && idText(storeId) !== idText(parent.cua_hang_id)
      || !shipment && !originalSale && warehouseId && parent.kho_id && idText(warehouseId) !== idText(parent.kho_id)) throw sourceUnavailable();
    storeId = storeId || parent.cua_hang_id;
    if (!shipment && !originalSale) warehouseId = warehouseId || parent.kho_id;
  }
  if (warehouseId && model.db.models.Kho) {
    const warehouse = cachedFence(session, model.db, 'Kho', warehouseId, undefined, true) || await findOne(model.db, 'Kho', { _id: warehouseId }, session);
    if (!warehouse || storeId && idText(warehouse.cua_hang_id) !== idText(storeId)) throw sourceUnavailable();
    storeId = storeId || warehouse.cua_hang_id;
  }
  return { storeId, warehouseId };
}

async function verifyMovementSource({ params, product, storeId, warehouseId, session, connection }) {
  const kind = params.loai_phieu;
  const code = String(params.ma_phieu || '');
  if (!code) throw sourceUnavailable();
  if (kind === 'tra_hang' || kind === 'tra_hang_nhap') {
    const sales = kind === 'tra_hang';
    const headerName = sales ? 'PhieuTraHang' : 'PhieuTraHangNhap';
    const headerCode = sales ? 'ma_phieu_tra' : 'ma_phieu_tra_nhap';
    const lineName = sales ? 'CTPhieuTraHang' : 'CTPhieuTraHangNhap';
    const field = sales ? 'phieu_tra_hang_id' : 'phieu_tra_nhap_id';
    const header = await findOne(connection, headerName, { [headerCode]: code, cua_hang_id: storeId, kho_id: warehouseId }, session);
    if (!header) throw sourceUnavailable();
    const filter = { [field]: header._id, hang_hoa_id: product._id };
    if (params.lo_hang_id) filter.lo_hang_id = params.lo_hang_id;
    const line = await findOne(connection, lineName, filter, session);
    if (!line) throw sourceUnavailable();
    assertSameSpecification(params, line);
    if (params.gia_tri_thuoc_tinh_id && idText(params.gia_tri_thuoc_tinh_id) !== idText(line.gia_tri_thuoc_tinh_id)) throw sourceUnavailable();
    // Exchanges are new sales. Only rollback of an already existing exchange
    // may restore it, and its own voucher must predate deactivation.
    if (sales && line.loai_dong === 'hang_doi') {
      if (params.product_source_operation !== 'rollback' || !predatesDeactivation(header, product)) throw sourceUnavailable();
    } else await verifyReturnLine({ model: connection.models[lineName], row: line, product, storeId, warehouseId, session });
    return;
  }
  const sources = {
    dieu_chinh_ban_hang: ['HoaDonBanHang', 'ma_hoa_don', 'CTHoaDonBanHang', 'hoa_don_id'],
    huy_hoa_don: ['HoaDonBanHang', 'ma_hoa_don', 'CTHoaDonBanHang', 'hoa_don_id'],
    kiem_kho: ['PhieuKiemKho', 'ma_kiem_kho', 'CTPhieuKiemKho', 'phieu_kiem_kho_id'],
    xuat_noi_bo: ['PhieuXuatNoiBo', 'ma_xuat_noi_bo', 'CTXuatNoiBo', 'phieu_xuat_id']
  };
  const config = sources[kind];
  if (!config || ['kiem_kho', 'xuat_noi_bo'].includes(kind) && params.product_source_operation !== 'rollback') throw sourceUnavailable();
  const [name, field, lineModel, parentField] = config;
  const filter = { cua_hang_id: storeId, kho_id: warehouseId };
  filter.$or = [{ [field]: code }, ...(mongoose.isObjectIdOrHexString(code) ? [{ _id: code }] : [])];
  const source = await findOne(connection, name, filter, session);
  await verifiedOriginalLine({ connection, session, product, storeId, warehouseId, source, lineModel, parentField, line: params });
}

function withProductStockMovement(params, operation) {
  const parent = movementContext.getStore();
  return movementContext.run({ params, authorized: null, documentCorrection: parent && parent.documentCorrection }, operation);
}

function withProductDocumentCorrection(source, operation) {
  return movementContext.run({ documentCorrection: source, authorized: null }, operation);
}

async function verifyDocumentCorrection({ scope, product, session, connection }) {
  const context = movementContext.getStore();
  const correction = context && context.documentCorrection;
  if (!correction) return false;
  if (correction.session !== session || idText(correction.storeId) !== idText(scope.storeId)
    || correction.sourceType !== 'phieu_nhap') throw sourceUnavailable();
  const source = await findOne(connection, 'PhieuNhap', { _id: correction.sourceId }, session);
  if (!source || source.trang_thai !== 'completed') throw sourceUnavailable();
  const original = await verifiedOriginalLine({ connection, session, product, storeId: scope.storeId,
    warehouseId: scope.warehouseId, source, lineModel: 'CTPhieuNhap', parentField: 'phieu_nhap_id',
    lineId: scope.model && scope.model.collection.name === 'ct_phieu_nhap' ? scope.row._id : undefined,
    line: scope.row });
  if (scope.model && scope.model.collection.name === 'lo_hang' && idText(original.lo_hang_id) !== idText(scope.row._id)) throw sourceUnavailable();
  return true;
}

async function lockProductForStockMovement({ productId, storeId, warehouseId, session, connection, params }) {
  const product = await lockProductForWrite({ productId, storeId, session, connection, requireActive: false, lockStore: false });
  if (!productIsActive(product) && product.trang_thai !== 'inactive') throw guardError('Trạng thái hàng hóa không hợp lệ.');
  if (!productIsActive(product)) {
    if (!await verifyDocumentCorrection({ scope: { productId, storeId, warehouseId }, product, session, connection })) {
      await verifyMovementSource({ params, product, storeId, warehouseId, session, connection });
    }
    const context = movementContext.getStore();
    if (!context) throw sourceUnavailable();
    context.authorized = { productId: idText(productId), storeId: idText(storeId), warehouseId: idText(warehouseId), session };
  }
  return product;
}

function hasMovementPermission(scope, session) {
  const context = movementContext.getStore();
  const permission = context && context.authorized;
  return permission && permission.session === session && session.inTransaction()
    && permission.productId === idText(scope.productId) && permission.storeId === idText(scope.storeId)
    && permission.warehouseId === idText(scope.warehouseId);
}

async function guardProductRows({ model, rows, session, isNew = false, update }) {
  const collection = model.collection.name;
  if (collection === 'hang_hoa') return; // Lifecycle/self version fences must not recurse.
  const refs = productReferencePaths(model.schema);
  const headerLines = documentLines[collection];
  if (!refs.length && collection !== 'van_don' && (isNew || !headerLines || !model.db.models[headerLines[0]])) return;
  const scopes = [];
  const values = { ...(update || {}), ...(update && update.$set || {}) };
  const openStates = new Set(['active', 'draft', 'pending', 'processing', 'confirmed', 'shipping', 'moi',
    'cho_xac_nhan', 'da_xac_nhan', 'dang_giao', 'chua_giao', 'giao_thieu', 'giao_mot_phan']);
  const reopening = openStates.has(values.trang_thai) || openStates.has(values.trang_thai_giao_hang)
    || values.da_tru_ton_kho === false && values.trang_thai !== 'cancelled' || values.trang_thai_du_lieu === 'active';
  for (const row of rows) {
    const base = await resolveScope(model, row, session);
    if (collection === 'van_don') {
      if (row.loai_van_don === 'lay_hang_tra') {
        const slip = row.phieu_tra_hang_id && await findOne(model.db, 'PhieuTraHang', { _id: row.phieu_tra_hang_id }, session);
        if (!slip || row.hoa_don_id && idText(row.hoa_don_id) !== idText(slip.hoa_don_id)) throw sourceUnavailable();
        if (row.don_hang_id) {
          const invoice = await findOne(model.db, 'HoaDonBanHang', { _id: slip.hoa_don_id }, session);
          if (!invoice || idText(row.don_hang_id) !== idText(invoice.don_hang_id)) throw sourceUnavailable();
        }
      }
      for (const [field, parentName, parentCollection] of [['don_hang_id', 'DonHang', 'don_hang'],
        ['hoa_don_id', 'HoaDonBanHang', 'hoa_don_ban_hang'], ['phieu_tra_hang_id', 'PhieuTraHang', 'phieu_tra_hang']]) {
        if (!row[field] || !model.db.models[parentName]) continue;
        if (row.loai_van_don === 'lay_hang_tra' && field !== 'phieu_tra_hang_id') continue;
        const parent = await findOne(model.db, parentName, { _id: row[field] }, session);
        if (!parent || base.storeId && idText(parent.cua_hang_id) !== idText(base.storeId)) throw sourceUnavailable();
        const config = documentLines[parentCollection];
        const lineModel = model.db.models[config[0]];
        if (!lineModel) throw sourceUnavailable();
        const lineFilter = { [config[1]]: parent._id };
        if (row.loai_van_don === 'lay_hang_tra') lineFilter.loai_dong = { $ne: 'hang_doi' };
        const lines = await lineModel.find(lineFilter).session(session).lean();
        if (row.loai_van_don === 'lay_hang_tra' && !lines.length) throw sourceUnavailable();
        for (const line of lines) if (line.hang_hoa_id) scopes.push({ storeId: base.storeId || parent.cua_hang_id,
          warehouseId: parent.kho_id, productId: line.hang_hoa_id, row: line, model: lineModel, shipment: row });
      }
    }
    for (const path of refs) for (const productId of valuesAtPath(row, path)) if (productId) scopes.push({ ...base, productId, row, model });
    for (const op of ['$set', '$setOnInsert']) for (const [path, payload] of Object.entries(update && update[op] || {})) {
      const canonical = path.split('.').filter(part => !/^\d+$/.test(part) && !part.startsWith('$')).join('.');
      for (const ref of refs) for (const productId of ref === canonical ? [payload]
        : ref.startsWith(canonical + '.') ? valuesAtPath(payload, ref.slice(canonical.length + 1)) : []) {
        if (productId) scopes.push({ ...base, productId, row, model });
      }
    }
    // Header transitions and replacements must recheck the actual persisted
    // lines, including lines whose product ID was omitted from the request.
    const lines = documentLines[collection];
    if (!isNew && lines && row._id && model.db.models[lines[0]]) {
      const lineModel = model.db.models[lines[0]];
      const persisted = await lineModel.find({ [lines[1]]: row._id }).session(session).lean();
      for (const line of persisted) if (line.hang_hoa_id) scopes.push({ ...base, productId: line.hang_hoa_id, row: line, model: lineModel });
    }
    // Batch/array mutation operators retain their own payload rather than
    // appearing in the merged row passed by the warehouse plugin.
    for (const op of ['$push', '$addToSet']) for (const [rawPath, payload] of Object.entries(update && update[op] || {})) {
      const path = rawPath.split('.').filter(part => !/^\d+$/.test(part) && !part.startsWith('$')).join('.');
      for (const ref of refs) if (ref === path || ref.startsWith(path + '.')) {
        const values = payload && payload.$each || [payload];
        for (const item of values) for (const productId of ref === path ? [item] : valuesAtPath(item, ref.slice(path.length + 1))) {
          if (productId) scopes.push({ ...base, productId, row, model });
        }
      }
    }
  }
  scopes.sort((a, b) => (idText(a.productId) + ':' + idText(a.storeId)).localeCompare(idText(b.productId) + ':' + idText(b.storeId)));
  const lockedProducts = new Map();
  for (const scope of scopes) {
    const key = idText(scope.productId) + ':' + idText(scope.storeId);
    if (!lockedProducts.has(key)) lockedProducts.set(key, await lockProductForWrite({ ...scope, session,
      connection: model.db, lockStore: false, requireActive: false }));
    const product = lockedProducts.get(key);
    if (!productIsActive(product) && product.trang_thai !== 'inactive') throw guardError('Trạng thái hàng hóa không hợp lệ.');
    if (productIsActive(product) || masterCollections.has(collection)) continue;
    if (scope.shipment) {
      const shipment = scope.shipment;
      if (!isNew && !reopening && ['cancelled', 'completed'].includes(values.trang_thai)) {
        if (await verifyReturnLine({ ...scope, product, session })) continue;
        const parentLink = Object.entries(parentModels).find(([field]) => scope.row[field]);
        const source = parentLink && await findOne(model.db, parentLink[1], { _id: scope.row[parentLink[0]] }, session);
        await verifiedOriginalLine({ connection: model.db, session, product, ...scope, source,
          lineModel: scope.model.modelName, parentField: parentLink && parentLink[0], lineId: scope.row._id });
        continue;
      }
      if (shipment.loai_van_don !== 'lay_hang_tra' || !shipment.phieu_tra_hang_id) throw guardError('Hàng hóa đã Ngừng kinh doanh, không thể tạo hoặc mở lại vận đơn giao hàng.');
      const slip = await findOne(model.db, 'PhieuTraHang', { _id: shipment.phieu_tra_hang_id }, session);
      if (!slip || shipment.hoa_don_id && idText(shipment.hoa_don_id) !== idText(slip.hoa_don_id)) throw sourceUnavailable();
      const invoice = await findOne(model.db, 'HoaDonBanHang', { _id: slip.hoa_don_id }, session);
      if (!invoice || shipment.don_hang_id && idText(shipment.don_hang_id) !== idText(invoice.don_hang_id)) throw sourceUnavailable();
      const returnedLine = await findOne(model.db, 'CTPhieuTraHang', { phieu_tra_hang_id: slip._id,
        hang_hoa_id: product._id, loai_dong: { $ne: 'hang_doi' } }, session);
      if (!returnedLine) throw sourceUnavailable();
      if (!await verifyReturnLine({ model: model.db.models.CTPhieuTraHang, row: returnedLine, product,
        storeId: scope.storeId, warehouseId: slip.kho_id, session })) throw sourceUnavailable();
      continue;
    }
    if (stockCollections.has(collection) && hasMovementPermission(scope, session)) continue;
    if ((stockCollections.has(collection) || !isNew && ['ct_phieu_nhap', 'phieu_nhap'].includes(collection))
      && await verifyDocumentCorrection({ scope, product, session, connection: model.db })) continue;
    if (await verifyReturnLine({ ...scope, product, session })) continue;
    if (!isNew && headerLines && !reopening) {
      const sourceName = Object.entries(parentModels).find(([field]) => field === headerLines[1]);
      const source = sourceName && await findOne(model.db, sourceName[1], { _id: scope.row[headerLines[1]] }, session);
      await verifiedOriginalLine({ connection: model.db, session, product, ...scope, source,
        lineModel: headerLines[0], parentField: headerLines[1], lineId: scope.row._id });
      continue;
    }
    // Existing invoice lines may be corrected using their original source;
    // changing a product reference still requires an active product.
    if (!isNew && scope.model.collection.name === 'ct_hoa_don_ban_hang'
      && !reopening
      && !updateFields(update).some(field => field.split('.')[0] === 'hang_hoa_id')) {
      const source = await findOne(model.db, 'HoaDonBanHang', { _id: scope.row.hoa_don_id }, session);
      await verifiedOriginalLine({ connection: model.db, session, product, ...scope, source,
        lineModel: 'CTHoaDonBanHang', parentField: 'hoa_don_id', lineId: scope.row._id });
      continue;
    }
    throw guardError('Hàng hóa đã Ngừng kinh doanh, không thể dùng cho giao dịch mới.');
  }
}

module.exports = { lockProductForWrite, lockProductForStockMovement, withProductStockMovement, guardProductRows,
  withProductDocumentCorrection, productRelatedSchema, productUpdateRelevant, productReferencePaths, verifyMovementSource };
