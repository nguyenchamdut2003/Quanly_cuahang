const test = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const { warehouseWriteGuardPlugin } = require('../../services/warehouseWriteGuard.service');
const { lockProductGroupForWrite, validateProductGroupAssignment, productGroupReferencePaths,
    productGroupUpdateRelevant } = require('../../services/productGroupWriteGuard.service');

const oid = () => new mongoose.Types.ObjectId();
const ref = value => String(value && value._id || value || '');
const query = value => ({ select() { return this; }, session() { return this; }, lean: async () => value });

// The real Mongoose middleware executes disconnected collection adapters.
// No application, db.model.js, .env or live MongoDB is loaded.
function fixture() {
    const connection = mongoose.createConnection();
    const store = oid(), foreignStore = oid(), groupId = oid();
    const state = { rows: [], events: [], group: { _id: groupId, cua_hang_id: store,
        ten_nhom_hang: 'Hàng to', ma_nhom_hang: 'NH0001', trang_thai: 'active' } };
    const opts = { bufferCommands: false, autoCreate: false, autoIndex: false };
    const session = () => ({ running: false, inTransaction() { return this.running; },
        startTransaction() { this.running = true; state.events.push('begin'); },
        async commitTransaction() { this.running = false; state.events.push('commit'); },
        async abortTransaction() { this.running = false; state.events.push('abort'); },
        async endSession() { state.events.push('end'); } });
    connection.startSession = async () => session();
    const Store = connection.model('CuaHang', new mongoose.Schema({}, opts));
    Store.findOneAndUpdate = async (_filter, _update, options) => {
        assert.equal(options.session.inTransaction(), true); state.events.push('store'); return { _id: store };
    };
    const Group = connection.model('NhomHang', new mongoose.Schema({}, opts));
    Group.findById = group => query(state.group && ref(group) === ref(state.group._id) ? state.group : null);
    Group.findOneAndUpdate = async (filter, _update, options) => {
        assert.equal(options.session.inTransaction(), true); assert.equal(options.timestamps, false);
        state.events.push('group:' + ref(filter._id));
        const row = state.group;
        if (!row || ref(filter._id) !== ref(row._id) || filter.trang_thai && filter.trang_thai !== row.trang_thai) return null;
        if (filter.$or && !filter.$or.some(scope => scope.cua_hang_id == null ? row.cua_hang_id == null : ref(scope.cua_hang_id) === ref(row.cua_hang_id))) return null;
        return row;
    };
    const schema = new mongoose.Schema({ cua_hang_id: { type: mongoose.Schema.Types.ObjectId, ref: 'CuaHang' },
        nhom_hang_id: { type: mongoose.Schema.Types.ObjectId, ref: 'NhomHang' }, ten_hang: String,
        gia_von: Number, trang_thai: String }, { ...opts, collection: 'hang_hoa' });
    schema.plugin(warehouseWriteGuardPlugin);
    const Product = connection.model('HangHoa', schema);
    Product.collection.find = () => ({ toArray: async () => state.rows });
    Product.collection.findOne = async filter => state.rows.find(row => ref(row._id) === ref(filter._id)) || null;
    Product.collection.insertOne = async (row, options) => { assert.equal(options.session.inTransaction(), true); state.events.push('insert'); state.rows.push(row); return { acknowledged: true, insertedId: row._id }; };
    Product.collection.insertMany = async (rows, options) => { assert.equal(options.session.inTransaction(), true); state.events.push('insertMany'); state.rows.push(...rows); return { acknowledged: true, insertedIds: rows.map(row => row._id), insertedCount: rows.length }; };
    Product.collection.updateOne = async (_filter, _update, options) => { assert.equal(options.session.inTransaction(), true); state.events.push('update'); return { acknowledged: true, matchedCount: 1 }; };
    Product.collection.replaceOne = Product.collection.updateOne;
    Product.collection.bulkWrite = async (_operations, options) => { assert.equal(options.session.inTransaction(), true); state.events.push('bulkWrite'); return { acknowledged: true }; };
    return { connection, Product, Group, state, store, foreignStore, groupId, session };
}

test('group fence requires a transaction and strict IDs', async () => {
    const f = fixture(), session = f.session();
    await assert.rejects(lockProductGroupForWrite({ groupId: f.groupId, session, connection: f.connection }), { code: 'product_group_transaction_required' });
    session.startTransaction();
    await assert.rejects(lockProductGroupForWrite({ groupId: 'bad', session, connection: f.connection }), { code: 'product_group_invalid' });
});

test('new product fences store and active group inside the document transaction', async () => {
    const f = fixture();
    await f.Product.create({ cua_hang_id: f.store, nhom_hang_id: f.groupId, ten_hang: 'A', trang_thai: 'active' });
    assert.deepEqual(f.state.events, ['begin', 'store', 'group:' + f.groupId, 'insert', 'commit', 'end']);
});

test('inactive group rejects new products before insertion without affecting product status or stock', async () => {
    const f = fixture(); f.state.group.trang_thai = 'inactive';
    await assert.rejects(f.Product.create({ cua_hang_id: f.store, nhom_hang_id: f.groupId, ten_hang: 'A' }), { code: 'product_group_inactive' });
    assert.equal(f.state.rows.length, 0); assert.equal(f.state.events.includes('insert'), false);
    assert.deepEqual(f.state.events.slice(-2), ['abort', 'end']);
});

test('existing inactive classification survives save and ordinary query metadata edits', async () => {
    for (const method of ['save', 'query']) {
        const f = fixture(); f.state.group.trang_thai = 'inactive';
        const row = { _id: oid(), cua_hang_id: f.store, nhom_hang_id: f.groupId, ten_hang: 'Cũ', trang_thai: 'active' };
        f.state.rows.push(row);
        if (method === 'save') { const document = f.Product.hydrate(row); document.gia_von = 999; await document.save(); }
        else await f.Product.updateOne({ _id: row._id }, { $set: { gia_von: 999, ten_hang: 'Tên mới' } });
        assert.equal(f.state.events.includes('update'), true); assert.equal(row.trang_thai, 'active'); assert.equal(ref(row.nhom_hang_id), ref(f.groupId));
    }
});

test('unchanged missing legacy group is retained while new missing references fail closed', async () => {
    const f = fixture(); f.state.group = null;
    const row = { _id: oid(), cua_hang_id: f.store, nhom_hang_id: f.groupId, ten_hang: 'Cũ' }; f.state.rows.push(row);
    await f.Product.updateOne({ _id: row._id }, { $set: { gia_von: 22 } });
    assert.equal(f.state.events.includes('update'), true);
    await assert.rejects(f.Product.create({ cua_hang_id: f.store, nhom_hang_id: f.groupId }), { code: 'product_group_inactive' });
});

test('direct update cannot assign another inactive group', async () => {
    const f = fixture(); f.state.group.trang_thai = 'inactive';
    const row = { _id: oid(), cua_hang_id: f.store, ten_hang: 'A' }; f.state.rows.push(row);
    await assert.rejects(f.Product.findOneAndUpdate({ _id: row._id }, { $set: { nhom_hang_id: f.groupId } }), { code: 'product_group_inactive' });
    assert.equal(f.state.events.includes('update'), false);
});

test('private foreign group is rejected; shared groups keep existing cross-store assignment policy', async () => {
    const f = fixture();
    await assert.rejects(f.Product.create({ cua_hang_id: f.foreignStore, nhom_hang_id: f.groupId }), { code: 'product_group_inactive' });
    f.state.group.cua_hang_id = null;
    await f.Product.create({ cua_hang_id: f.foreignStore, nhom_hang_id: f.groupId });
    assert.equal(f.state.rows.length, 1);
});

test('read-only controller preflight enforces known request store for global product payloads', async () => {
    const f = fixture();
    await assert.rejects(validateProductGroupAssignment({ groupId: f.groupId, storeId: f.foreignStore, isNew: true, models: { NhomHang: f.Group } }), { code: 'product_group_not_found' });
    f.state.group.trang_thai = 'inactive';
    await assert.rejects(validateProductGroupAssignment({ groupId: f.groupId, storeId: f.store, isNew: true, models: { NhomHang: f.Group } }), { code: 'product_group_inactive' });
    assert.equal((await validateProductGroupAssignment({ groupId: f.groupId, previousGroupId: f.groupId, storeId: f.store, models: { NhomHang: f.Group } })).unchanged, true);
    assert.deepEqual(f.state.events, []);
});

test('insertMany, bulk insert, upsert, bulk update and replacement reject inactive assignments', async () => {
    for (const method of ['insertMany', 'bulkInsert', 'upsert', 'bulkUpdate', 'replace']) {
        const f = fixture(); f.state.group.trang_thai = 'inactive';
        const document = { cua_hang_id: f.store, nhom_hang_id: f.groupId, ten_hang: 'Mới' };
        let work;
        if (method === 'insertMany') work = f.Product.insertMany([document]);
        else if (method === 'bulkInsert') work = f.Product.bulkWrite([{ insertOne: { document } }]);
        else if (method === 'upsert') work = f.Product.updateOne({ _id: oid() }, { $set: document }, { upsert: true });
        else {
            const row = { _id: oid(), cua_hang_id: f.store, ten_hang: 'Cũ' }; f.state.rows.push(row);
            work = method === 'bulkUpdate' ? f.Product.bulkWrite([{ updateOne: { filter: { _id: row._id }, update: { $set: document } } }])
                : f.Product.replaceOne({ _id: row._id }, document);
        }
        await assert.rejects(work, { code: 'product_group_inactive' });
        assert.equal(f.state.events.some(event => ['insert', 'insertMany', 'bulkWrite', 'update'].includes(event)), false, method);
    }
});

test('caller transaction remains open and active shared group assignment does not change product store ownership', async () => {
    const f = fixture(); f.state.group.cua_hang_id = null;
    const session = f.session(); session.startTransaction();
    await f.Product.create([{ nhom_hang_id: f.groupId, ten_hang: 'Toàn hệ thống' }], { session });
    assert.equal(session.inTransaction(), true); assert.equal(f.state.events.includes('commit'), false);
    assert.equal(f.state.events.includes('end'), false); assert.equal(f.state.rows[0].cua_hang_id, undefined);
});

test('replacement cannot silently drop an existing classification and rename cannot bypass group validation', async () => {
    const f = fixture(); const row = { _id: oid(), cua_hang_id: f.store, nhom_hang_id: f.groupId, ten_hang: 'Cũ' }; f.state.rows.push(row);
    await assert.rejects(f.Product.replaceOne({ _id: row._id }, { cua_hang_id: f.store, ten_hang: 'Mới' }), { code: 'product_group_reference_invalid' });
    await assert.rejects(f.Product.updateOne({ _id: row._id }, { $rename: { nhom_hang_id: 'old_group' } }), { code: 'product_group_reference_invalid' });
});

test('schema discovery includes embedded/array refs without involving units or unrelated collections', () => {
    const embedded = new mongoose.Schema({ groups: [{ type: mongoose.Schema.Types.ObjectId, ref: 'NhomHang' }] }, { _id: false });
    const schema = new mongoose.Schema({ nested: [embedded], unit: { type: mongoose.Schema.Types.ObjectId, ref: 'DonViTinh' } });
    assert.deepEqual(productGroupReferencePaths(schema), ['nested.groups']);
    assert.equal(productGroupUpdateRelevant(schema, { $set: { nested: [] } }), true);
    assert.equal(productGroupUpdateRelevant(schema, { $set: { unit: oid() } }), false);
});
