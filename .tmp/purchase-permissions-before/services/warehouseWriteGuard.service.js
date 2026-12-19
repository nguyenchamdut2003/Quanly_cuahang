const mongoose = require('mongoose');
const { cachedFence, rememberFence } = require('./purchaseReturnTransaction.service');
const { guardSupplierRows, supplierRelatedSchema, supplierUpdateRelevant } = require('./supplierWriteGuard.service');
const { guardProductRows, productRelatedSchema, productUpdateRelevant } = require('./productWriteGuard.service');
const { guardAddressTypeRows, addressTypeRelatedSchema, addressTypeUpdateRelevant } = require('./addressTypeWriteGuard.service');
const { guardProductGroupRows, productGroupRelatedSchema, productGroupUpdateRelevant } = require('./productGroupWriteGuard.service');

const operationState = Symbol('warehouseWriteTransaction');
const stockCollections = new Set(['ton_kho', 'ton_kho_lo', 'ton_kho_lo_quy_cach', 'lo_hang']);
const indirectCollections = new Set([
  'ct_phieu_nhap', 'ct_phieu_tra_hang_nhap', 'ct_don_hang', 'ct_hoa_don_ban_hang',
  'ct_phieu_tra_hang', 'ct_phieu_kiem_kho', 'ct_xuat_noi_bo', 'ct_xuat_huy',
  'ct_phan_bo_hang', 'van_don', 'nhap_vat_chua', 'xuat_vat_chua'
]);
const parentFields = {
  phieu_nhap_id: 'PhieuNhap', phieu_tra_nhap_id: 'PhieuTraHangNhap',
  don_hang_id: 'DonHang', hoa_don_id: 'HoaDonBanHang', phieu_tra_hang_id: 'PhieuTraHang',
  phieu_kiem_kho_id: 'PhieuKiemKho', phieu_xuat_id: 'PhieuXuatNoiBo',
  phieu_xuat_huy_id: 'PhieuXuatHuy', phan_bo_hang_id: 'PhanBoHang'
};
const sourceModels = {
  phieu_nhap: 'PhieuNhap', don_hang: 'DonHang', hoa_don: 'HoaDonBanHang',
  tra_hang_ban: 'PhieuTraHang', phieu_tra_hang_nhap: 'PhieuTraHangNhap', phieu_nhap_tong_hop: 'PhieuNhapTongHop', xuat_noi_bo: 'PhieuXuatNoiBo'
};
const pendingStates = new Set(['draft', 'pending', 'processing', 'confirmed', 'shipping', 'moi', 'cho_xac_nhan', 'da_xac_nhan', 'dang_giao', 'chua_giao', 'giao_thieu']);
const metadataFields = new Set(['ghi_chu', 'created_at', 'updated_at', '__v']);

function guardError(message, code = 'WAREHOUSE_INACTIVE', status = 409) {
  return Object.assign(new Error(message), { code, status, statusCode: status });
}

function idText(value) { return String(value && value._id || value || ''); }

async function lockStoreForWrite(storeId, session, connection, requireActive = true) {
  if (!storeId || !mongoose.isObjectIdOrHexString(storeId)) throw guardError('Cửa hàng của kho không hợp lệ.', 'INVALID_STORE', 400);
  if (cachedFence(session, connection, 'CuaHang', storeId, (row, proof) => !requireActive || proof.active === true)) return;
  const filter = { _id: storeId };
  if (requireActive) filter.trang_thai = 'active';
  const store = await connection.model('CuaHang').findOneAndUpdate(filter, { $inc: { __v: 1 } }, { session, returnDocument: 'after' });
  if (!store) throw guardError('Cửa hàng không tồn tại hoặc đã Ngừng hoạt động.', 'STORE_UNAVAILABLE', requireActive ? 409 : 404);
  rememberFence(session, connection, 'CuaHang', storeId, store, { active: requireActive });
}

// Both lifecycle decisions and every warehouse writer increment this same row
// inside their transaction. A conflicting transaction cannot commit using an
// earlier active/empty warehouse snapshot.
async function lockWarehouseForWrite({ warehouseId, storeId, session, requireActive = true, connection }) {
  if (!session || !session.inTransaction()) throw guardError('Thao tác kho cần giao dịch MongoDB.', 'WAREHOUSE_TRANSACTION_REQUIRED', 503);
  if (!mongoose.isObjectIdOrHexString(warehouseId) || storeId && !mongoose.isObjectIdOrHexString(storeId)) {
    throw guardError('Mã kho hoặc cửa hàng không hợp lệ.', 'INVALID_WAREHOUSE', 400);
  }
  const db = connection || mongoose.connection;
  const cached = cachedFence(session, db, 'Kho', warehouseId, (row, proof) =>
    (!storeId || idText(row.cua_hang_id) === idText(storeId)) && (!requireActive || proof.active === true));
  let effectiveStoreId = storeId || (cached && cached.cua_hang_id);
  if (!effectiveStoreId) {
    const scope = await db.model('Kho').findById(warehouseId).select('cua_hang_id').session(session).lean();
    if (!scope) throw guardError('Không tìm thấy kho.', 'WAREHOUSE_UNAVAILABLE', 404);
    effectiveStoreId = scope.cua_hang_id;
  }
  // Container quantities belong to the store in the existing schema. This
  // common fence also serializes manual container movements with lifecycle
  // decisions for warehouses linked to those container types.
  await lockStoreForWrite(effectiveStoreId, session, db, requireActive);
  if (cached) return cached;
  const filter = { _id: warehouseId };
  if (storeId) filter.cua_hang_id = storeId;
  if (requireActive) filter.trang_thai = 'active';
  const warehouse = await db.model('Kho').findOneAndUpdate(filter, { $inc: { __v: 1 } }, { session, returnDocument: 'after' });
  if (!warehouse) throw guardError(requireActive ? 'Kho không tồn tại, không thuộc cửa hàng hoặc đã Ngừng hoạt động.' : 'Không tìm thấy kho thuộc cửa hàng.', 'WAREHOUSE_UNAVAILABLE', requireActive ? 409 : 404);
  return rememberFence(session, db, 'Kho', warehouseId, warehouse, { active: requireActive });
}

async function withWarehouseTransaction(work, connection = mongoose.connection) {
  return connection.transaction(work);
}

async function beginOperation(context, model, existingSession, setSession) {
  const session = existingSession || await model.db.startSession();
  const ownTransaction = !session.inTransaction();
  context[operationState] = { session, ownTransaction, ownSession: !existingSession, setSession, previousSession: existingSession };
  if (ownTransaction) session.startTransaction();
  setSession(session);
  return session;
}

async function finishOperation(context, error) {
  const state = context[operationState];
  if (!state) return;
  delete context[operationState];
  try {
    if (state.ownTransaction) {
      if (error) { if (state.session.inTransaction()) await state.session.abortTransaction(); }
      else await state.session.commitTransaction();
    }
  } finally {
    if (state.ownSession) {
      state.setSession(state.previousSession || null);
      await state.session.endSession();
    }
  }
}

async function warehouseScopes(model, row, session) {
  const scopes = row.kho_id ? [{ warehouseId: row.kho_id, storeId: row.cua_hang_id }] : [];
  const links = Object.entries(parentFields).filter(([field]) => row[field]);
  if (row.source_id && sourceModels[row.source_type]) links.push(['source_id', sourceModels[row.source_type]]);
  for (const [field, parentName] of links) {
    const parent = await model.db.model(parentName).findById(row[field]).select('kho_id cua_hang_id').session(session).lean();
    if (!parent) throw guardError('Không tìm thấy chứng từ liên kết kho.', 'WAREHOUSE_SOURCE_NOT_FOUND', 400);
    if (parent.kho_id) scopes.push({ warehouseId: parent.kho_id, storeId: row.cua_hang_id || parent.cua_hang_id });
  }
  return scopes;
}

async function guardRows(model, rows, session, supplierOptions = {}) {
  if (model.collection.name === 'vat_chua') {
    const storeIds = [...new Set(rows.map(row => idText(row.cua_hang_id)).filter(Boolean))].sort();
    for (const storeId of storeIds) await lockStoreForWrite(storeId, session, model.db);
    return;
  }
  const scopes = new Map();
  const stores = new Set();
  for (const row of rows) {
    const warehouseRows = await warehouseScopes(model, row, session);
    if (!warehouseRows.length && row.cua_hang_id) stores.add(idText(row.cua_hang_id));
    for (const scope of warehouseRows) scopes.set(idText(scope.warehouseId) + ':' + idText(scope.storeId), scope);
  }
  for (const storeId of [...stores].sort()) await lockStoreForWrite(storeId, session, model.db);
  for (const key of [...scopes.keys()].sort()) await lockWarehouseForWrite({ ...scopes.get(key), session, connection: model.db });
  await guardSupplierRows({ model, rows, session, ...supplierOptions });
  await guardProductRows({ model, rows, session, ...supplierOptions });
  await guardAddressTypeRows({ model, rows, session, ...supplierOptions });
  await guardProductGroupRows({ model, rows, session, ...supplierOptions });
}

function changedValues(update) {
  if (Array.isArray(update)) throw guardError('Cập nhật kho bằng pipeline không được hỗ trợ.', 'WAREHOUSE_UPDATE_UNSUPPORTED', 400);
  for (const operator of ['$unset', '$rename']) {
    const changed = update && update[operator] || {};
    if (['kho_id', ...Object.keys(parentFields), 'source_id'].some(field => Object.hasOwn(changed, field))
      || operator === '$rename' && Object.values(changed).some(field => field === 'kho_id' || Object.hasOwn(parentFields, field))) {
      throw guardError('Không được bỏ hoặc đổi liên kết kho của chứng từ.', 'WAREHOUSE_REFERENCE_IMMUTABLE', 409);
    }
  }
  return { ...(update || {}), ...(update && update.$setOnInsert || {}), ...(update && update.$set || {}) };
}

function lineContentChanged(update) {
  return Object.entries(update || {}).some(([key, value]) => key.startsWith('$')
    ? Object.keys(value || {}).some(field => !metadataFields.has(field)) : !metadataFields.has(key));
}

function needsExistingGuard(isStock, update, isLine) {
  const values = changedValues(update);
  return isStock || isLine && lineContentChanged(update) || Object.hasOwn(values, 'kho_id') || Object.hasOwn(values, 'cua_hang_id') || pendingStates.has(values.trang_thai)
    || pendingStates.has(values.trang_thai_giao_hang) || values.trang_thai_giao_hang === 'giao_mot_phan'
    || values.trang_thai_du_lieu === 'active' || ['chua_thu', 'da_thu'].includes(values.trang_thai_cod)
    || values.da_tru_ton_kho === false
    || values.trang_thai === 'active'
    || ['source_id', ...Object.keys(parentFields)].some(field => Object.hasOwn(values, field));
}

async function guardUpdate(model, filter, update, options, isStock, session, replacement, isLine) {
  const values = changedValues(update);
  const rows = await model.find(filter).session(session).lean();
  if (replacement || needsExistingGuard(isStock, update, isLine) || supplierUpdateRelevant(model.schema, update) || productUpdateRelevant(model.schema, update) || addressTypeUpdateRelevant(model.schema, update) || productGroupUpdateRelevant(model.schema, update)) {
    for (const row of rows) {
      if ((Object.hasOwn(values, 'kho_id') || replacement) && idText(values.kho_id) !== idText(row.kho_id)) {
        throw guardError('Không được đổi kho của chứng từ đã tạo.', 'WAREHOUSE_REFERENCE_IMMUTABLE', 409);
      }
    }
    await guardRows(model, rows.map(row => ({ ...row, ...values })), session, { update, replacement });
  }
  if (!rows.length && options.upsert) {
    const equalityFilter = Object.fromEntries(Object.entries(filter || {}).filter(([key, value]) => !key.startsWith('$') && (value == null || typeof value !== 'object' || value._bsontype === 'ObjectId')));
    await guardRows(model, [{ ...equalityFilter, ...values }], session, { isNew: true, update });
  }
}

function warehouseWriteGuardPlugin(schema) {
  const collection = schema.options.collection;
  // Embedded schemas (for example payment allocations) are guarded through
  // their owning document. They have no independent collection or session.
  if (!collection) return;
  const direct = schema.path('kho_id') && schema.path('kho_id').options.ref === 'Kho';
  const storeScoped = schema.path('cua_hang_id') && schema.path('cua_hang_id').options.ref === 'CuaHang';
  if (!direct && !storeScoped && !indirectCollections.has(collection) && collection !== 'vat_chua' && !supplierRelatedSchema(schema) && !productRelatedSchema(schema) && !addressTypeRelatedSchema(schema) && !productGroupRelatedSchema(schema)) return;
  const isStock = stockCollections.has(collection) || collection === 'vat_chua';
  const isLine = collection.startsWith('ct_') || storeScoped && !['nguoi_dung', 'kho'].includes(collection);

  schema.pre('save', async function() {
    if (collection === 'nguoi_dung' && !this.cua_hang_id) return;
    const supplierUpdate = { $set: Object.fromEntries(this.modifiedPaths().map(field => [field, this.get(field)])) };
    const relevant = this.isNew || isStock || this.isModified('kho_id') || this.isModified('cua_hang_id')
      || supplierUpdateRelevant(schema, supplierUpdate)
      || productUpdateRelevant(schema, supplierUpdate)
      || addressTypeUpdateRelevant(schema, supplierUpdate)
      || productGroupUpdateRelevant(schema, supplierUpdate)
      || isLine && this.modifiedPaths().some(field => !metadataFields.has(field))
      || this.isModified('trang_thai') && (pendingStates.has(this.trang_thai) || this.trang_thai === 'active')
      || this.isModified('trang_thai_giao_hang') && this.trang_thai_giao_hang !== 'giao_du'
      || this.isModified('trang_thai_du_lieu') && this.trang_thai_du_lieu === 'active'
      || this.isModified('trang_thai_cod') && ['chua_thu', 'da_thu'].includes(this.trang_thai_cod)
      || this.isModified('da_tru_ton_kho') && this.da_tru_ton_kho === false
      || ['source_id', ...Object.keys(parentFields)].some(field => this.isModified(field));
    if (!relevant) return;
    try {
      const session = await beginOperation(this, this.constructor, this.$session(), value => this.$session(value));
      if (!this.isNew && this.isModified('kho_id')) {
        const old = await this.constructor.findById(this._id).select('kho_id').session(session).lean();
        if (old && idText(old.kho_id) !== idText(this.kho_id)) throw guardError('Không được đổi kho của chứng từ đã tạo.', 'WAREHOUSE_REFERENCE_IMMUTABLE');
      }
      await guardRows(this.constructor, [this], session, { isNew: this.isNew, update: supplierUpdate });
    } catch (error) { await finishOperation(this, error); throw error; }
  });
  schema.post('save', async function() { await finishOperation(this); });
  schema.post('save', function(error, doc, next) {
    finishOperation(this, error).then(() => next(error), cleanupError => next(cleanupError));
  });

  for (const op of ['updateOne', 'updateMany', 'findOneAndUpdate', 'replaceOne', 'findOneAndReplace']) {
    schema.pre(op, async function() {
      const options = this.getOptions();
      const replacement = op === 'replaceOne' || op === 'findOneAndReplace';
      if (!replacement && !options.upsert && !needsExistingGuard(isStock, this.getUpdate(), isLine) && !supplierUpdateRelevant(schema, this.getUpdate()) && !productUpdateRelevant(schema, this.getUpdate()) && !addressTypeUpdateRelevant(schema, this.getUpdate()) && !productGroupUpdateRelevant(schema, this.getUpdate())) return;
      try {
        const session = await beginOperation(this, this.model, options.session, value => this.session(value));
        await guardUpdate(this.model, this.getFilter(), this.getUpdate(), options, isStock, session, replacement, isLine);
      } catch (error) { await finishOperation(this, error); throw error; }
    });
    schema.post(op, async function() { await finishOperation(this); });
    schema.post(op, function(error, result, next) {
      finishOperation(this, error).then(() => next(error), cleanupError => next(cleanupError));
    });
  }

  // Model batch methods do not run document save/query hooks. Wrappers retain
  // per-call state (rather than storing a shared session on the Model).
  schema.statics.insertMany = async function(rows, options = {}) {
    const list = Array.isArray(rows) ? rows : [rows];
    const context = {};
    try {
      const session = await beginOperation(context, this, options.session, () => {});
      await guardRows(this, list, session, { isNew: true });
      const result = await mongoose.Model.insertMany.call(this, rows, { ...options, session, ordered: true });
      await finishOperation(context);
      return result;
    } catch (error) { await finishOperation(context, error); throw error; }
  };
  schema.statics.bulkWrite = async function(operations, options = {}) {
    const context = {};
    try {
      const session = await beginOperation(context, this, options.session, () => {});
      for (const operation of operations) {
        if (operation.insertOne) await guardRows(this, [operation.insertOne.document], session, { isNew: true });
        for (const kind of ['updateOne', 'updateMany', 'replaceOne']) if (operation[kind]) {
          const entry = operation[kind];
          await guardUpdate(this, entry.filter, entry.update || entry.replacement, entry, isStock, session, kind === 'replaceOne', isLine);
        }
      }
      const result = await mongoose.Model.bulkWrite.call(this, operations, { ...options, session, ordered: true });
      await finishOperation(context);
      return result;
    } catch (error) { await finishOperation(context, error); throw error; }
  };
}

module.exports = { lockStoreForWrite, lockWarehouseForWrite, withWarehouseTransaction, warehouseWriteGuardPlugin };
