const test = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const { warehouseWriteGuardPlugin } = require('../../services/warehouseWriteGuard.service');
const { lockProductForWrite, lockProductForStockMovement, withProductStockMovement, guardProductRows,
  withProductDocumentCorrection, productReferencePaths } = require('../../services/productWriteGuard.service');

const oid = () => new mongoose.Types.ObjectId();
const id = value => String(value && value._id || value || '');
const query = value => ({ select() { return this; }, session() { return this; }, async lean() { return value; } });

// Real Mongoose middleware with disconnected collection adapters. This file
// never imports db.model.js, application environment, or a live database.
function fixture(collection = 'ct_don_hang', fields = {}) {
  const conn = mongoose.createConnection();
  const store = oid(), otherStore = oid(), productId = oid(), warehouseId = oid();
  const state = { events: [], rows: [], active: true, owner: store, cutoff: new Date('2025-02-01'), missingStatus: false };
  const options = { bufferCommands: false, autoCreate: false, autoIndex: false };
  const session = () => ({ running: false, inTransaction() { return this.running; },
    startTransaction() { this.running = true; state.events.push('begin'); },
    async commitTransaction() { this.running = false; state.events.push('commit'); },
    async abortTransaction() { this.running = false; state.events.push('abort'); },
    async endSession() { state.events.push('end'); } });
  conn.startSession = async () => session();
  const Store = conn.model('CuaHang', new mongoose.Schema({}, options));
  Store.findOneAndUpdate = async (_filter, _update, opts) => {
    assert.equal(opts.session.inTransaction(), true); state.events.push('store'); return { _id: store };
  };
  const Product = conn.model('HangHoa', new mongoose.Schema({}, options));
  const product = () => ({ _id: productId, cua_hang_id: state.owner, trang_thai: state.missingStatus ? undefined : state.active ? 'active' : 'inactive',
    ngung_kinh_doanh_at: state.cutoff, updated_at: new Date('2025-02-01') });
  Product.findOneAndUpdate = async (filter, _update, opts) => {
    assert.equal(opts.session.inTransaction(), true); assert.equal(opts.timestamps, false); state.events.push('product');
    if (id(filter._id) !== id(productId) || filter.trang_thai && !state.active && !state.missingStatus) return null;
    if (filter.$or && !filter.$or.some(scope => scope.cua_hang_id == null ? state.owner == null : id(scope.cua_hang_id) === id(state.owner))) return null;
    return product();
  };
  const schema = new mongoose.Schema({ cua_hang_id: { type: mongoose.Schema.Types.ObjectId, ref: 'CuaHang' },
    hang_hoa_id: { type: mongoose.Schema.Types.ObjectId, ref: 'HangHoa' }, so_luong: Number, ghi_chu: String, ...fields },
  { ...options, collection });
  schema.plugin(warehouseWriteGuardPlugin);
  const Model = conn.model('Guarded', schema);
  Model.collection.find = () => ({ toArray: async () => state.rows });
  Model.collection.findOne = async () => state.rows[0] || null;
  Model.collection.insertOne = async (row, opts) => {
    assert.equal(opts.session.inTransaction(), true); state.events.push('insert'); state.rows.push(row);
    return { acknowledged: true, insertedId: row._id };
  };
  Model.collection.insertMany = async (rows, opts) => {
    assert.equal(opts.session.inTransaction(), true); state.events.push('insertMany'); state.rows.push(...rows);
    return { acknowledged: true, insertedCount: rows.length, insertedIds: rows.map(row => row._id) };
  };
  Model.collection.updateOne = async () => { state.events.push('update'); return { acknowledged: true, matchedCount: 1 }; };
  Model.collection.bulkWrite = async () => { state.events.push('bulkWrite'); return { acknowledged: true }; };
  function source(name, value) {
    let Parent = conn.models[name];
    const collections = { CTPhieuTraHang: 'ct_phieu_tra_hang', CTHoaDonBanHang: 'ct_hoa_don_ban_hang',
      CTPhieuNhap: 'ct_phieu_nhap', CTDonHang: 'ct_don_hang' };
    if (!Parent) Parent = conn.model(name, new mongoose.Schema({}, { ...options, collection: collections[name] }));
    Parent.findById = () => query(value);
    Parent.findOne = filter => {
      const matches = value && Object.entries(filter).every(([key, expected]) => {
        if (key === '$or' || key.includes('.')) return true;
        if (expected && Object.hasOwn(expected, '$ne')) return id(value[key]) !== id(expected.$ne);
        return id(value[key]) === id(expected);
      });
      return query(matches ? value : null);
    };
    Parent.find = (filter = {}) => query(value && !(filter.loai_dong && filter.loai_dong.$ne === value.loai_dong) ? [value] : []);
    return Parent;
  }
  function warehouse() {
    const row = { _id: warehouseId, cua_hang_id: store };
    const Warehouse = source('Kho', row);
    Warehouse.findOneAndUpdate = async () => { state.events.push('warehouse'); return row; };
    return row;
  }
  return { conn, Model, state, session, source, warehouse, product, store, otherStore, productId, warehouseId };
}

test('product fence validates transaction, scope and populated references', async () => {
  const f = fixture(); const session = f.session();
  await assert.rejects(lockProductForWrite({ productId: f.productId, storeId: f.store, session, connection: f.conn }), { code: 'PRODUCT_TRANSACTION_REQUIRED' });
  session.startTransaction();
  await assert.rejects(lockProductForWrite({ productId: 'bad', storeId: f.store, session, connection: f.conn }), { code: 'PRODUCT_INVALID' });
  await assert.rejects(lockProductForWrite({ productId: f.productId, storeId: f.otherStore, session, connection: f.conn, requireActive: false }), { code: 'PRODUCT_UNAVAILABLE' });
  f.state.owner = null;
  const row = await lockProductForWrite({ productId: { _id: f.productId }, storeId: { _id: f.otherStore }, session, connection: f.conn });
  assert.equal(id(row._id), id(f.productId)); assert.equal(f.state.owner, null);
});

test('new dependency uses store then product fence and one transaction', async () => {
  const f = fixture();
  await f.Model.create({ cua_hang_id: f.store, hang_hoa_id: f.productId, so_luong: 1 });
  assert.deepEqual(f.state.events, ['begin', 'store', 'product', 'insert', 'commit', 'end']);
});

test('legacy product with missing status retains its existing active semantics', async () => {
  const f = fixture(); f.state.missingStatus = true;
  await f.Model.create({ cua_hang_id: f.store, hang_hoa_id: f.productId });
  const session = f.session(); session.startTransaction();
  await lockProductForWrite({ productId: f.productId, storeId: f.store, session, connection: f.conn });
  await lockProductForStockMovement({ productId: f.productId, storeId: f.store,
    warehouseId: f.warehouseId, session, connection: f.conn, params: {} });
});

test('inactive products cannot enter normal business lines or new stock', async () => {
  for (const collection of ['ct_phieu_nhap', 'ct_don_hang', 'ct_hoa_don_ban_hang', 'ct_xuat_noi_bo', 'ct_xuat_huy', 'ct_phan_bo_hang', 'ct_phieu_kiem_kho', 'ton_kho', 'ton_kho_lo', 'ton_kho_lo_quy_cach', 'lo_hang', 'lich_su_kho']) {
    const f = fixture(collection); f.state.active = false;
    await assert.rejects(f.Model.create({ cua_hang_id: f.store, hang_hoa_id: f.productId }), { code: 'PRODUCT_UNAVAILABLE' });
    assert.equal(f.state.rows.length, 0, collection); assert.equal(f.state.events.includes('insert'), false);
  }
});

test('save, insertMany, bulkWrite, upsert and existing line mutations all guard products', async () => {
  for (const method of ['insertMany', 'bulkWrite', 'upsert', 'update', 'save']) {
    const f = fixture(); f.state.active = false;
    const row = { _id: oid(), cua_hang_id: f.store, hang_hoa_id: f.productId, so_luong: 1 };
    if (['update', 'save'].includes(method)) f.state.rows.push(row);
    let operation;
    if (method === 'insertMany') operation = f.Model.insertMany([row]);
    if (method === 'bulkWrite') operation = f.Model.bulkWrite([{ insertOne: { document: row } }]);
    if (method === 'upsert') operation = f.Model.updateOne(row, { $set: { so_luong: 2 } }, { upsert: true });
    if (method === 'update') operation = f.Model.updateMany({ _id: row._id }, { $inc: { so_luong: 1 } });
    if (method === 'save') { const doc = f.Model.hydrate(row); doc.so_luong = 2; operation = doc.save(); }
    await assert.rejects(operation, { code: 'PRODUCT_UNAVAILABLE' }, method);
    assert.equal(f.state.events.some(event => ['insertMany', 'bulkWrite', 'update'].includes(event)), false);
  }
});

test('price and attribute references fence inactive product without changing business status', async () => {
  for (const collection of ['gia_ban_hang_hoa', 'ct_bang_gia', 'gia_tri_thuoc_tinh']) {
    const f = fixture(collection); f.state.active = false;
    await f.Model.create({ cua_hang_id: f.store, hang_hoa_id: f.productId });
    assert.equal(f.state.rows.length, 1); assert.equal(f.state.events.includes('product'), true); assert.equal(f.state.active, false);
  }
});

test('caller transaction remains open and nested array references cannot bypass the fence', async () => {
  const f = fixture('guarded_nested', { items: [{ hang_hoa_id: { type: mongoose.Schema.Types.ObjectId, ref: 'HangHoa' } }] });
  const session = f.session(); session.startTransaction();
  await f.Model.create([{ cua_hang_id: f.store, items: [{ hang_hoa_id: f.productId }] }], { session });
  assert.equal(session.inTransaction(), true); assert.equal(f.state.events.includes('commit'), false);
  assert.deepEqual(productReferencePaths(f.Model.schema).sort(), ['hang_hoa_id', 'items.hang_hoa_id']);
  f.state.active = false;
  await assert.rejects(f.Model.updateOne({}, { $push: { items: { hang_hoa_id: f.productId } } }, { session }), { code: 'PRODUCT_UNAVAILABLE' });
  await assert.rejects(f.Model.updateOne({}, { $set: { 'items.0.hang_hoa_id': f.productId } }, { session }), { code: 'PRODUCT_UNAVAILABLE' });
  await assert.rejects(f.Model.updateOne({}, { $set: { 'items.0': { hang_hoa_id: f.productId } } }, { session }), { code: 'PRODUCT_UNAVAILABLE' });
});

function historicalReturn() {
  const f = fixture('ct_phieu_tra_hang', { phieu_tra_hang_id: mongoose.Schema.Types.ObjectId,
    ct_hoa_don_id: mongoose.Schema.Types.ObjectId, loai_dong: String });
  f.warehouse(); f.state.active = false;
  const invoice = { _id: oid(), cua_hang_id: f.store, kho_id: f.warehouseId, ma_hoa_don: 'HD0001',
    created_at: new Date('2025-01-01'), trang_thai: 'completed' };
  const original = { _id: oid(), hoa_don_id: invoice._id, hang_hoa_id: f.productId, so_luong: 3 };
  const slip = { _id: oid(), cua_hang_id: f.store, kho_id: f.warehouseId, hoa_don_id: invoice._id, ma_phieu_tra: 'TH0001' };
  f.source('HoaDonBanHang', invoice); f.source('CTHoaDonBanHang', original); f.source('PhieuTraHang', slip);
  const row = { _id: oid(), phieu_tra_hang_id: slip._id, ct_hoa_don_id: original._id,
    hang_hoa_id: f.productId, loai_dong: 'hang_tra', so_luong: 1 };
  return { ...f, invoice, original, slip, row };
}

test('historical sales return accepts only its genuine original product, line and store', async () => {
  const f = historicalReturn();
  await f.Model.create(f.row);
  f.invoice.cua_hang_id = f.otherStore;
  await assert.rejects(f.Model.create(f.row), { code: 'PRODUCT_HISTORICAL_SOURCE_INVALID' });
  f.invoice.cua_hang_id = f.store; f.original.hang_hoa_id = oid();
  await assert.rejects(f.Model.create(f.row), { code: 'PRODUCT_HISTORICAL_SOURCE_INVALID' });
  f.original.hang_hoa_id = f.productId; f.invoice.created_at = new Date('2025-03-01');
  await assert.rejects(f.Model.create(f.row), { code: 'PRODUCT_HISTORICAL_SOURCE_INVALID' });
  f.invoice.created_at = new Date('2025-01-01');
  await assert.rejects(f.Model.create({ ...f.row, ct_hoa_don_id: oid() }), { code: 'PRODUCT_HISTORICAL_SOURCE_INVALID' });
  await assert.rejects(f.Model.create({ ...f.row, loai_dong: 'hang_doi' }), { code: 'PRODUCT_UNAVAILABLE' });
  f.original.ten_quy_cach = 'Bao 25kg';
  const rowModel = { db: f.conn, collection: { name: 'ct_phieu_tra_hang' }, schema: f.Model.schema };
  const session = f.session(); session.startTransaction();
  await assert.rejects(guardProductRows({ model: rowModel, rows: [{ ...f.row, ten_quy_cach: 'Bao 50kg' }], session, isNew: true }), { code: 'PRODUCT_HISTORICAL_SOURCE_INVALID' });
  f.invoice.deleted_at = new Date();
  await assert.rejects(f.Model.create(f.row), { code: 'PRODUCT_HISTORICAL_SOURCE_INVALID' });
  delete f.invoice.deleted_at; f.invoice.trang_thai = 'merged';
  await assert.rejects(f.Model.create(f.row), { code: 'PRODUCT_HISTORICAL_SOURCE_INVALID' });
});

test('historical stock permission is source checked, scope checked and limited to its operation', async () => {
  const f = historicalReturn();
  f.source('CTPhieuTraHang', f.row);
  const session = f.session(); session.startTransaction();
  const params = { loai_phieu: 'tra_hang', ma_phieu: 'TH0001' };
  const stock = { db: f.conn, collection: { name: 'ton_kho' }, schema: f.Model.schema };
  const row = { cua_hang_id: f.store, kho_id: f.warehouseId, hang_hoa_id: f.productId };
  await withProductStockMovement(params, async () => {
    await lockProductForStockMovement({ productId: f.productId, storeId: f.store, warehouseId: f.warehouseId,
      session, connection: f.conn, params });
    await guardProductRows({ model: stock, rows: [row], session, isNew: true });
    await assert.rejects(guardProductRows({ model: stock, rows: [{ ...row, cua_hang_id: f.otherStore }], session, isNew: true }), { code: 'PRODUCT_HISTORICAL_SOURCE_INVALID' });
  });
  await assert.rejects(guardProductRows({ model: stock, rows: [row], session, isNew: true }), { code: 'PRODUCT_UNAVAILABLE' });
  await assert.rejects(withProductStockMovement(params, () => lockProductForStockMovement({ productId: f.productId, storeId: f.store,
    warehouseId: f.warehouseId, session, connection: f.conn, params: { loai_phieu: 'ban_hang', ma_phieu: 'HD0001' } })), { code: 'PRODUCT_HISTORICAL_SOURCE_INVALID' });
  await assert.rejects(withProductStockMovement(params, () => lockProductForStockMovement({ productId: f.productId, storeId: f.store,
    warehouseId: f.warehouseId, session, connection: f.conn, params: { ...params, ma_phieu: 'forged' } })), { code: 'PRODUCT_HISTORICAL_SOURCE_INVALID' });
});

test('legacy inactive without a stable cutoff cannot gain an exemption from metadata timestamps', async () => {
  const f = historicalReturn(); f.state.cutoff = undefined;
  await assert.rejects(f.Model.create(f.row), { code: 'PRODUCT_HISTORICAL_BOUNDARY_UNKNOWN' });
});

test('existing header completion rechecks persisted lines; historical cancellation stays possible', async () => {
  const f = fixture('don_hang', { trang_thai: String }); f.warehouse(); f.state.active = false;
  const row = { _id: oid(), cua_hang_id: f.store, kho_id: f.warehouseId,
    trang_thai: 'completed', created_at: new Date('2025-01-01') };
  const line = { _id: oid(), don_hang_id: row._id, hang_hoa_id: f.productId };
  f.source('CTDonHang', line); f.source('DonHang', row); f.state.rows.push(row);
  await assert.rejects(f.Model.updateOne({ _id: row._id }, { $set: { trang_thai: 'pending' } }), { code: 'PRODUCT_UNAVAILABLE' });
  await f.Model.updateOne({ _id: row._id }, { $set: { trang_thai: 'cancelled' } });
  assert.equal(f.state.events.includes('update'), true);
  row.trang_thai = 'draft';
  await assert.rejects(f.Model.updateOne({ _id: row._id }, { $set: { trang_thai: 'completed' } }), { code: 'PRODUCT_HISTORICAL_SOURCE_INVALID' });
});

test('purchase returns validate actual receipt line, original store and deactivation cutoff', async () => {
  const f = fixture('ct_phieu_tra_hang_nhap', { phieu_tra_nhap_id: mongoose.Schema.Types.ObjectId,
    phieu_nhap_id: mongoose.Schema.Types.ObjectId, ct_phieu_nhap_id: mongoose.Schema.Types.ObjectId });
  f.warehouse(); f.state.active = false;
  const receipt = { _id: oid(), cua_hang_id: f.store, kho_id: f.warehouseId, trang_thai: 'completed', created_at: new Date('2025-01-01') };
  const original = { _id: oid(), phieu_nhap_id: receipt._id, hang_hoa_id: f.productId };
  const slip = { _id: oid(), cua_hang_id: f.store, kho_id: f.warehouseId, phieu_nhap_id: receipt._id };
  f.source('PhieuNhap', receipt); f.source('CTPhieuNhap', original); f.source('PhieuTraHangNhap', slip);
  const row = { phieu_tra_nhap_id: slip._id, phieu_nhap_id: receipt._id, ct_phieu_nhap_id: original._id, hang_hoa_id: f.productId };
  await f.Model.create(row);
  await assert.rejects(f.Model.create({ ...row, phieu_nhap_id: oid() }), { code: 'PRODUCT_SOURCE_NOT_FOUND' });
  original.hang_hoa_id = oid();
  await assert.rejects(f.Model.create(row), { code: 'PRODUCT_HISTORICAL_SOURCE_INVALID' });
});

test('receipt correction authorizes only its own original lines in its current transaction', async () => {
  const f = fixture('ton_kho'); f.warehouse(); f.state.active = false;
  const receipt = { _id: oid(), cua_hang_id: f.store, kho_id: f.warehouseId, trang_thai: 'completed', created_at: new Date('2025-01-01') };
  const line = { _id: oid(), phieu_nhap_id: receipt._id, hang_hoa_id: f.productId };
  f.source('PhieuNhap', receipt); f.source('CTPhieuNhap', line);
  const session = f.session(); session.startTransaction();
  const row = { cua_hang_id: f.store, kho_id: f.warehouseId, hang_hoa_id: f.productId };
  const source = { sourceType: 'phieu_nhap', sourceId: receipt._id, storeId: f.store, session };
  await withProductDocumentCorrection(source, () => guardProductRows({ model: f.Model, rows: [row], session, isNew: true }));
  await assert.rejects(withProductDocumentCorrection({ ...source, sourceId: oid() },
    () => guardProductRows({ model: f.Model, rows: [row], session, isNew: true })), { code: 'PRODUCT_HISTORICAL_SOURCE_INVALID' });
  await assert.rejects(guardProductRows({ model: f.Model, rows: [row], session, isNew: true }), { code: 'PRODUCT_UNAVAILABLE' });
  receipt.trang_thai = 'draft';
  await assert.rejects(withProductDocumentCorrection(source,
    () => guardProductRows({ model: f.Model, rows: [row], session, isNew: true })), { code: 'PRODUCT_HISTORICAL_SOURCE_INVALID' });
});

test('new and reopened shipments fence actual source lines and reject inactive products', async () => {
  const f = fixture('van_don', { don_hang_id: mongoose.Schema.Types.ObjectId, trang_thai: String }); f.warehouse();
  const order = { _id: oid(), cua_hang_id: f.store, kho_id: f.warehouseId, created_at: new Date('2025-01-01'), trang_thai: 'completed' };
  const line = { _id: oid(), don_hang_id: order._id, hang_hoa_id: f.productId };
  f.source('DonHang', order); f.source('CTDonHang', line);
  await f.Model.create({ cua_hang_id: f.store, don_hang_id: order._id, trang_thai: 'draft' });
  assert.equal(f.state.events.includes('product'), true);
  f.state.active = false;
  await assert.rejects(f.Model.create({ cua_hang_id: f.store, don_hang_id: order._id, trang_thai: 'draft' }), { code: 'PRODUCT_UNAVAILABLE' });
  await assert.rejects(f.Model.updateOne({}, { $set: { trang_thai: 'shipping' } }), { code: 'PRODUCT_UNAVAILABLE' });
  await f.Model.updateOne({}, { $set: { trang_thai: 'cancelled' } });
});

test('return pickup shipment exempts only actual returned goods from its original invoice', async () => {
  const f = historicalReturn(); f.source('CTPhieuTraHang', f.row);
  const shipment = { db: f.conn, collection: { name: 'van_don' }, schema: new mongoose.Schema({}) };
  const session = f.session(); session.startTransaction();
  const row = { cua_hang_id: f.store, hoa_don_id: f.invoice._id, phieu_tra_hang_id: f.slip._id,
    loai_van_don: 'lay_hang_tra', trang_thai: 'draft' };
  await guardProductRows({ model: shipment, rows: [row], session, isNew: true });
  delete f.row.loai_dong;
  await guardProductRows({ model: shipment, rows: [row], session, isNew: true });
  f.row.loai_dong = 'hang_tra';
  // A pickup can receive a subset of an old invoice at another warehouse in
  // the same store. Unrelated invoice goods create no pickup obligation.
  const destination = oid(); f.slip.kho_id = destination;
  f.conn.models.Kho.findOne = filter => query([id(f.warehouseId), id(destination)].includes(id(filter._id))
    ? { _id: filter._id, cua_hang_id: f.store } : null);
  f.conn.models.CTHoaDonBanHang.find = () => query([f.original,
    { _id: oid(), hoa_don_id: f.invoice._id, hang_hoa_id: oid() }]);
  await guardProductRows({ model: shipment, rows: [row], session, isNew: true });
  await assert.rejects(guardProductRows({ model: shipment, rows: [{ ...row, loai_van_don: 'giao_hang' }], session, isNew: true }), { code: 'PRODUCT_UNAVAILABLE' });
  f.row.loai_dong = 'hang_doi';
  await assert.rejects(guardProductRows({ model: shipment, rows: [row], session, isNew: true }), { code: 'PRODUCT_HISTORICAL_SOURCE_INVALID' });
});
