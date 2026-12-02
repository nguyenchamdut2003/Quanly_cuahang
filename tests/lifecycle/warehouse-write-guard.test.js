const test = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const { warehouseWriteGuardPlugin, lockWarehouseForWrite } = require('../../services/warehouseWriteGuard.service');

const storeId = new mongoose.Types.ObjectId();
const warehouseId = new mongoose.Types.ObjectId();

// Disconnected model fixtures execute real Mongoose middleware and native
// model methods against in-memory collection adapters. No .env/DB import.
function fixture(collection = 'warehouse_guard_test', fields = {}) {
  const conn = mongoose.createConnection();
  const state = { active: true, rows: [], events: [] };
  const opts = { bufferCommands: false, autoCreate: false, autoIndex: false };
  function session() {
    return {
      running: false, hasEnded: false,
      inTransaction() { return this.running; },
      startTransaction() { this.running = true; state.events.push('begin'); },
      async commitTransaction() { this.running = false; state.events.push('commit'); },
      async abortTransaction() { this.running = false; state.events.push('abort'); },
      async endSession() { this.hasEnded = true; state.events.push('end'); }
    };
  }
  conn.startSession = async () => session();
  const Store = conn.model('CuaHang', new mongoose.Schema({}, opts));
  Store.findOneAndUpdate = async (_filter, _update, options) => {
    assert.equal(options.session.inTransaction(), true);
    state.events.push('store-fence');
    return { _id: storeId };
  };
  const Warehouse = conn.model('Kho', new mongoose.Schema({}, opts));
  Warehouse.findOneAndUpdate = async (filter, _update, options) => {
    assert.equal(options.session.inTransaction(), true);
    assert.equal(String(filter.cua_hang_id || storeId), String(storeId));
    state.events.push('warehouse-fence');
    return state.active || !filter.trang_thai ? { _id: warehouseId, cua_hang_id: storeId, trang_thai: state.active ? 'active' : 'inactive' } : null;
  };
  Warehouse.findById = () => ({ select() { return this; }, session() { return this; }, async lean() { return { _id: warehouseId, cua_hang_id: storeId }; } });
  const definition = {
    cua_hang_id: mongoose.Schema.Types.ObjectId,
    ghi_chu: String, trang_thai: String, so_luong: Number,
    ...(collection.startsWith('ct_') || collection === 'van_don' || collection === 'vat_chua'
      ? {} : { kho_id: { type: mongoose.Schema.Types.ObjectId, ref: 'Kho' } }),
    ...fields
  };
  const schema = new mongoose.Schema(definition, { ...opts, collection });
  schema.plugin(warehouseWriteGuardPlugin);
  const Model = conn.model('Guarded', schema);
  Model.collection.find = () => ({ toArray: async () => state.rows });
  Model.collection.findOne = async () => state.rows[0] || null;
  Model.collection.insertOne = async (doc, options) => {
    assert.equal(options.session.inTransaction(), true);
    state.events.push('insert'); state.rows.push(doc);
    return { acknowledged: true, insertedId: doc._id };
  };
  Model.collection.insertMany = async (docs, options) => {
    assert.equal(options.session.inTransaction(), true);
    state.events.push('insertMany'); state.rows.push(...docs);
    return { acknowledged: true, insertedCount: docs.length, insertedIds: docs.map(row => row._id) };
  };
  Model.collection.updateOne = async () => { state.events.push('update'); return { acknowledged: true, matchedCount: 1, modifiedCount: 1 }; };
  Model.collection.replaceOne = async () => { state.events.push('replace'); return { acknowledged: true, matchedCount: 1, modifiedCount: 1 }; };
  Model.collection.bulkWrite = async (_ops, options) => {
    assert.equal(options.session.inTransaction(), true);
    state.events.push('bulkWrite'); return { acknowledged: true, insertedCount: 1 };
  };
  function parent(name = 'DonHang') {
    const Parent = conn.model(name, new mongoose.Schema({}, opts));
    Parent.findById = () => ({ select() { return this; }, session() { return this; }, async lean() { return { _id: new mongoose.Types.ObjectId(), kho_id: warehouseId, cua_hang_id: storeId }; } });
  }
  return { conn, state, Model, session, parent };
}

test('fence requires an active transaction and validates identifiers', async () => {
  const f = fixture();
  await assert.rejects(lockWarehouseForWrite({ warehouseId, storeId, session: f.session(), connection: f.conn }), { code: 'WAREHOUSE_TRANSACTION_REQUIRED' });
  const session = f.session(); session.startTransaction();
  await assert.rejects(lockWarehouseForWrite({ warehouseId: 'bad', storeId, session, connection: f.conn }), { code: 'INVALID_WAREHOUSE' });
});

test('new save locks store then warehouse and commits the document in the same transaction', async () => {
  const f = fixture();
  const doc = await new f.Model({ kho_id: warehouseId, cua_hang_id: storeId }).save();
  assert.deepEqual(f.state.events, ['begin', 'store-fence', 'warehouse-fence', 'insert', 'commit', 'end']);
  assert.equal(doc.$session(), null);
});

test('new save into inactive warehouse aborts before inserting', async () => {
  const f = fixture(); f.state.active = false;
  await assert.rejects(new f.Model({ kho_id: warehouseId, cua_hang_id: storeId }).save(), { code: 'WAREHOUSE_UNAVAILABLE' });
  assert.equal(f.state.rows.length, 0);
  assert.deepEqual(f.state.events.slice(-2), ['abort', 'end']);
});

test('caller transaction remains open and owns the final commit', async () => {
  const f = fixture(); const session = f.session(); session.startTransaction();
  await new f.Model({ kho_id: warehouseId, cua_hang_id: storeId }).save({ session });
  assert.equal(session.inTransaction(), true);
  assert.equal(f.state.events.includes('commit'), false);
  assert.equal(session.hasEnded, false);
});

test('stock upsert cannot create rows in inactive warehouse', async () => {
  const f = fixture('ton_kho'); f.state.active = false;
  await assert.rejects(f.Model.updateOne({ kho_id: warehouseId, cua_hang_id: storeId }, { $inc: { so_luong: 1 } }, { upsert: true }), { code: 'WAREHOUSE_UNAVAILABLE' });
  assert.equal(f.state.events.includes('update'), false);
});

test('direct query cannot remove or replace historical warehouse references', async () => {
  const f = fixture();
  f.state.rows.push({ _id: new mongoose.Types.ObjectId(), kho_id: warehouseId, cua_hang_id: storeId });
  await assert.rejects(f.Model.updateOne({}, { $unset: { kho_id: 1 } }), { code: 'WAREHOUSE_REFERENCE_IMMUTABLE' });
  await assert.rejects(f.Model.replaceOne({}, { cua_hang_id: storeId }), { code: 'WAREHOUSE_REFERENCE_IMMUTABLE' });
  assert.equal(f.state.events.includes('replace'), false);
});

test('line reservation quantity update checks warehouse through source order', async () => {
  const f = fixture('ct_don_hang', { don_hang_id: { type: mongoose.Schema.Types.ObjectId, ref: 'DonHang' } });
  f.parent(); f.state.active = false;
  f.state.rows.push({ _id: new mongoose.Types.ObjectId(), don_hang_id: new mongoose.Types.ObjectId(), so_luong: 0 });
  await assert.rejects(f.Model.updateOne({}, { $inc: { so_luong: 1 } }), { code: 'WAREHOUSE_UNAVAILABLE' });
});

test('historical metadata update does not require an active warehouse', async () => {
  const f = fixture('ct_don_hang', { don_hang_id: { type: mongoose.Schema.Types.ObjectId, ref: 'DonHang' } });
  f.state.active = false;
  await f.Model.updateOne({}, { $set: { ghi_chu: 'Ghi chú lịch sử' } });
  assert.deepEqual(f.state.events, ['update']);
});

test('new shipment resolves source order and rejects inactive warehouse', async () => {
  const f = fixture('van_don', { don_hang_id: { type: mongoose.Schema.Types.ObjectId, ref: 'DonHang' } });
  f.parent(); f.state.active = false;
  await assert.rejects(new f.Model({ don_hang_id: new mongoose.Types.ObjectId(), cua_hang_id: storeId }).save(), { code: 'WAREHOUSE_UNAVAILABLE' });
});

test('insertMany uses a transaction and cannot bypass warehouse status', async () => {
  const f = fixture();
  await f.Model.insertMany([{ kho_id: warehouseId, cua_hang_id: storeId }]);
  assert.equal(f.state.events.includes('insertMany'), true);
  f.state.active = false;
  await assert.rejects(f.Model.insertMany([{ kho_id: warehouseId, cua_hang_id: storeId }]), { code: 'WAREHOUSE_UNAVAILABLE' });
  assert.equal(f.state.rows.length, 1);
});

test('bulkWrite uses the same guard for inserts and reservations', async () => {
  const f = fixture(); f.state.active = false;
  await assert.rejects(f.Model.bulkWrite([{ insertOne: { document: { kho_id: warehouseId, cua_hang_id: storeId } } }]), { code: 'WAREHOUSE_UNAVAILABLE' });
  assert.equal(f.state.events.includes('bulkWrite'), false);
});

test('manual container stock takes the shared store fence', async () => {
  const f = fixture('vat_chua');
  await new f.Model({ cua_hang_id: storeId, so_luong: 10 }).save();
  assert.deepEqual(f.state.events, ['begin', 'store-fence', 'insert', 'commit', 'end']);
});
