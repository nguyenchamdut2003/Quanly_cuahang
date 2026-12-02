const test = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const { warehouseWriteGuardPlugin } = require('../../services/warehouseWriteGuard.service');
const { lockAddressTypeForWrite, validateAddressTypeAssignment, addressTypeRelatedSchema } = require('../../services/addressTypeWriteGuard.service');
const oid = () => new mongoose.Types.ObjectId();
const ref = value => String(value && value._id || value || '');
const query = value => ({ select() { return this; }, session() { return this; }, lean: async () => value });

// The real Mongoose middleware runs with disconnected collection adapters.
function fixture(collection = 'dia_chi_khach_hang') {
    const connection = mongoose.createConnection();
    const state = { events: [], rows: [], types: [{ _id: oid(), ma_loai: 'kho', ten_loai: 'Kho giao hàng', trang_thai: 'active' }] };
    const options = { bufferCommands: false, autoCreate: false, autoIndex: false };
    const session = () => ({ running: false, inTransaction() { return this.running; },
        startTransaction() { this.running = true; state.events.push('begin'); },
        async commitTransaction() { this.running = false; state.events.push('commit'); },
        async abortTransaction() { this.running = false; state.events.push('abort'); }, async endSession() { state.events.push('end'); } });
    connection.startSession = async () => session();
    const Type = connection.model('LoaiDiaChiKhachHang', new mongoose.Schema({}, options));
    const matches = (row, filter) => Object.entries(filter).every(([key, value]) => ref(row[key]) === ref(value));
    Type.findOne = filter => query(state.types.find(row => matches(row, filter)) || null);
    Type.findOneAndUpdate = async (filter, update, opts) => {
        assert.equal(opts.session.inTransaction(), true); assert.equal(opts.timestamps, false);
        state.events.push('type:' + filter.ma_loai);
        let row = state.types.find(row => matches(row, filter));
        if (!row && opts.upsert) { row = { _id: oid(), ...update.$setOnInsert }; state.types.push(row); }
        return row || null;
    };
    const schema = new mongoose.Schema({ loai_dia_chi: String, sdt_nguoi_nhan: String, ghi_chu: String, mac_dinh: Boolean }, { ...options, collection });
    schema.plugin(warehouseWriteGuardPlugin);
    const Model = connection.model('AddressGuardFixture', schema);
    Model.collection.find = () => ({ toArray: async () => state.rows });
    Model.collection.findOne = filter => Promise.resolve(state.rows.find(row => !filter._id || ref(row._id) === ref(filter._id)) || null);
    Model.collection.insertOne = async (row, opts) => { assert.equal(opts.session.inTransaction(), true); state.events.push('insert'); state.rows.push(row); return { acknowledged: true, insertedId: row._id }; };
    Model.collection.insertMany = async (rows, opts) => { assert.equal(opts.session.inTransaction(), true); state.events.push('insertMany'); state.rows.push(...rows); return { acknowledged: true, insertedCount: rows.length, insertedIds: rows.map(row => row._id) }; };
    Model.collection.updateOne = async (_filter, _update, opts) => { assert.equal(opts.session.inTransaction(), true); state.events.push('update'); return { acknowledged: true, matchedCount: 1 }; };
    Model.collection.replaceOne = Model.collection.updateOne;
    Model.collection.bulkWrite = async (_operations, opts) => { assert.equal(opts.session.inTransaction(), true); state.events.push('bulkWrite'); return { acknowledged: true }; };
    return { state, connection, Model, Type, session };
}

test('address type fence requires transaction and readonly validation does not mutate anything', async () => {
    const f = fixture();
    await assert.rejects(lockAddressTypeForWrite({ code: 'kho', connection: f.connection }), { code: 'address_type_transaction_required' });
    const result = await validateAddressTypeAssignment({ code: 'kho', isNew: true, models: { LoaiDiaChiKhachHang: f.Type } });
    assert.equal(result.type.ten_loai, 'Kho giao hàng'); assert.deepEqual(f.state.events, []);
});
for (const collection of ['dia_chi_khach_hang', 'dia_chi_ncc']) {
    test(collection + ': new assignment commits in the existing common transaction with category fence', async () => {
        const f = fixture(collection); await f.Model.create({ loai_dia_chi: 'kho', sdt_nguoi_nhan: '0900000000' });
        assert.deepEqual(f.state.events, ['begin', 'type:kho', 'insert', 'commit', 'end']);
    });
    test(collection + ': inactive cannot be assigned to a new address; no address is inserted', async () => {
        const f = fixture(collection); f.state.types[0].trang_thai = 'inactive';
        await assert.rejects(f.Model.create({ loai_dia_chi: 'kho' }), { code: 'address_type_inactive' });
        assert.equal(f.state.rows.length, 0); assert.equal(f.state.events.includes('insert'), false); assert.equal(f.state.events.includes('abort'), true);
    });
}
test('existing inactive type survives phone/default/note edits in save and query APIs', async () => {
    for (const method of ['save', 'update']) {
        const f = fixture(); f.state.types[0].trang_thai = 'inactive';
        const row = { _id: oid(), loai_dia_chi: 'kho', sdt_nguoi_nhan: '0900000000' }; f.state.rows.push(row);
        if (method === 'save') { const doc = f.Model.hydrate(row); doc.sdt_nguoi_nhan = '0911111111'; await doc.save(); }
        else await f.Model.updateOne({ _id: row._id }, { $set: { sdt_nguoi_nhan: '0911111111', mac_dinh: true, ghi_chu: 'Giữ loại cũ' } });
        assert.equal(f.state.events.includes('update'), true); assert.equal(f.state.events.includes('type:kho'), true); assert.equal(row.loai_dia_chi, 'kho');
    }
});
test('changing from another code to inactive code is rejected even on an existing address', async () => {
    const f = fixture(); f.state.types[0].trang_thai = 'inactive';
    const row = { _id: oid(), loai_dia_chi: 'khac' }; f.state.rows.push(row);
    await assert.rejects(f.Model.updateOne({ _id: row._id }, { $set: { loai_dia_chi: 'kho' } }), { code: 'address_type_inactive' });
    assert.equal(f.state.events.includes('update'), false); assert.equal(row.loai_dia_chi, 'khac');
});
test('unknown or missing types cannot be newly assigned; unchanged legacy unknown/missing types remain intact', async () => {
    for (const code of ['old_deleted_type', undefined]) {
        const f = fixture(); const row = { _id: oid(), loai_dia_chi: code }; f.state.rows.push(row);
        await f.Model.updateOne({ _id: row._id }, { $set: { sdt_nguoi_nhan: '0911111111' } });
        assert.equal(row.loai_dia_chi, code);
        await assert.rejects(f.Model.create({ loai_dia_chi: code }), error => ['address_type_inactive', 'address_type_required'].includes(error.code));
    }
});
test('default khac is initialized once in the address transaction without reactivating a legacy inactive default', async () => {
    const f = fixture(); await f.Model.create({ loai_dia_chi: 'khac' });
    assert.equal(f.state.types.find(row => row.ma_loai === 'khac').trang_thai, 'active');
    assert.equal(f.state.events.at(-2), 'commit');
    f.state.types.find(row => row.ma_loai === 'khac').trang_thai = 'inactive';
    await assert.rejects(f.Model.create({ loai_dia_chi: 'khac' }), { code: 'address_type_inactive' });
    assert.equal(f.state.types.find(row => row.ma_loai === 'khac').trang_thai, 'inactive');
});
test('insertMany, bulkWrite inserts, upserts and batch updates cannot bypass inactive validation', async () => {
    for (const method of ['insertMany', 'bulkWrite', 'upsert', 'bulkUpdate']) {
        const f = fixture(); f.state.types[0].trang_thai = 'inactive';
        let work;
        if (method === 'insertMany') work = f.Model.insertMany([{ loai_dia_chi: 'kho' }]);
        else if (method === 'bulkWrite') work = f.Model.bulkWrite([{ insertOne: { document: { loai_dia_chi: 'kho' } } }]);
        else if (method === 'upsert') work = f.Model.updateOne({ _id: oid() }, { $set: { loai_dia_chi: 'kho' } }, { upsert: true });
        else { const row = { _id: oid(), loai_dia_chi: 'khac' }; f.state.rows.push(row); work = f.Model.bulkWrite([{ updateOne: { filter: { _id: row._id }, update: { $set: { loai_dia_chi: 'kho' } } } }]); }
        await assert.rejects(work, { code: 'address_type_inactive' });
        assert.equal(f.state.events.some(event => ['insert', 'insertMany', 'bulkWrite', 'update'].includes(event)), false, method);
    }
});
test('caller owns its transaction and category order is stable for multi-type batches', async () => {
    const f = fixture(); f.state.types.push({ _id: oid(), ma_loai: 'abc', ten_loai: 'Nhà riêng', trang_thai: 'active' });
    const session = f.session(); session.startTransaction();
    await f.Model.insertMany([{ loai_dia_chi: 'kho' }, { loai_dia_chi: 'abc' }], { session });
    assert.equal(session.inTransaction(), true); assert.equal(f.state.events.includes('commit'), false); assert.equal(f.state.events.includes('end'), false);
    assert.deepEqual(f.state.events.slice(1), ['type:abc', 'type:kho', 'insertMany']);
});
test('unset/rename/replacement cannot silently drop or transplant historical type classification', async () => {
    for (const mutation of [{ $unset: { loai_dia_chi: 1 } }, { $rename: { loai_dia_chi: 'ghi_chu' } }, { $rename: { ghi_chu: 'loai_dia_chi' } }]) {
        const f = fixture(); const row = { _id: oid(), loai_dia_chi: 'kho' }; f.state.rows.push(row);
        await assert.rejects(f.Model.updateOne({ _id: row._id }, mutation), { code: 'address_type_reference_invalid' });
    }
    const f = fixture(); const row = { _id: oid(), loai_dia_chi: 'kho' }; f.state.rows.push(row);
    await assert.rejects(f.Model.replaceOne({ _id: row._id }, { sdt_nguoi_nhan: '0900000000' }), { code: 'address_type_required' });
});
test('only the two shared address collections receive string-code guards; category self fences do not recurse', () => {
    assert.equal(addressTypeRelatedSchema({ options: { collection: 'dia_chi_ncc' } }), true);
    assert.equal(addressTypeRelatedSchema({ options: { collection: 'dia_chi_khach_hang' } }), true);
    assert.equal(addressTypeRelatedSchema({ options: { collection: 'loai_dia_chi_khach_hang' } }), false);
    assert.equal(addressTypeRelatedSchema({ options: {} }), false);
});
