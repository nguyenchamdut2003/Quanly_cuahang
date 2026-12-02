const test = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const { warehouseWriteGuardPlugin } = require('../../services/warehouseWriteGuard.service');
const { lockSupplierForWrite } = require('../../services/supplierWriteGuard.service');

test('embedded allocation schemas are guarded by their owning collection', () => {
    const nested = new mongoose.Schema({ phieu_nhap_id: { type: mongoose.Schema.Types.ObjectId, ref: 'PhieuNhap' },
        nha_cung_cap_id: { type: mongoose.Schema.Types.ObjectId, ref: 'NhaCungCap' } }, { _id: false });
    assert.doesNotThrow(() => warehouseWriteGuardPlugin(nested));
    assert.equal(nested.statics.insertMany, undefined);
});

// Exercise the actual shared Mongoose middleware with disconnected collection
// adapters; importing this file never loads db.model.js, dotenv or a real DB.
function fixture(collection = 'phieu_nhap', extraFields = {}) {
    const conn = mongoose.createConnection();
    const store = new mongoose.Types.ObjectId(), otherStore = new mongoose.Types.ObjectId(), supplierId = new mongoose.Types.ObjectId();
    const state = { events: [], rows: [], active: true, shared: false, owner: store };
    const opts = { bufferCommands: false, autoCreate: false, autoIndex: false };
    function session() {
        return { running: false, inTransaction() { return this.running; },
            startTransaction() { this.running = true; state.events.push('begin'); },
            async commitTransaction() { this.running = false; state.events.push('commit'); },
            async abortTransaction() { this.running = false; state.events.push('abort'); },
            async endSession() { state.events.push('end'); } };
    }
    conn.startSession = async () => session();
    const Store = conn.model('CuaHang', new mongoose.Schema({}, opts));
    Store.findOneAndUpdate = async (_filter, _update, options) => {
        assert.equal(options.session.inTransaction(), true); state.events.push('store-fence'); return { _id: store };
    };
    const supplierRow = () => ({ _id: supplierId, cua_hang_id: state.shared ? null : state.owner, trang_thai: state.active ? 'active' : 'inactive', tong_no: 0, ten_ncc: 'Supplier history' });
    const supplierSchema = new mongoose.Schema({ cua_hang_id: { type: mongoose.Schema.Types.ObjectId, ref: 'CuaHang' },
        trang_thai: String, tong_no: Number, ten_ncc: String }, { ...opts, collection: 'nha_cung_cap', timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' } });
    supplierSchema.plugin(warehouseWriteGuardPlugin);
    const Supplier = conn.model('NhaCungCap', supplierSchema);
    Supplier.collection.find = () => ({ toArray: async () => [supplierRow()] });
    Supplier.collection.findOne = async () => supplierRow();
    Supplier.collection.findOneAndUpdate = async (filter, update, options) => {
        assert.equal(options.session.inTransaction(), true);
        state.events.push('supplier-fence');
        const row = supplierRow();
        if (filter.trang_thai && filter.trang_thai !== row.trang_thai) return null;
        if (filter.$or && !filter.$or.some(branch => branch.cua_hang_id === null ? row.cua_hang_id == null : String(branch.cua_hang_id) === String(row.cua_hang_id))) return null;
        return row;
    };
    Supplier.collection.updateOne = async () => { state.events.push('balance-update'); return { acknowledged: true, matchedCount: 1, modifiedCount: 1 }; };
    if (collection === 'dia_chi_ncc') {
        const Type = conn.model('LoaiDiaChiKhachHang', new mongoose.Schema({}, opts));
        Type.findOneAndUpdate = async (filter, _update, options) => {
            assert.equal(options.session.inTransaction(), true); assert.equal(options.timestamps, false);
            assert.equal(filter.ma_loai, 'khac'); state.events.push('address-type-fence');
            return { _id: new mongoose.Types.ObjectId(), ma_loai: 'khac', ten_loai: 'Khác', trang_thai: 'active' };
        };
    }
    const schema = new mongoose.Schema({ cua_hang_id: { type: mongoose.Schema.Types.ObjectId, ref: 'CuaHang' },
        nha_cung_cap_id: { type: mongoose.Schema.Types.ObjectId, ref: 'NhaCungCap' }, trang_thai: String,
        ghi_chu: String, ten_hang: String, so_luong_con_lai: Number, loai_dia_chi: String, ...extraFields }, { ...opts, collection });
    schema.plugin(warehouseWriteGuardPlugin);
    const Model = conn.model('Guarded', schema);
    Model.collection.find = () => ({ toArray: async () => state.rows });
    Model.collection.findOne = async () => state.rows[0] || null;
    Model.collection.insertOne = async (doc, options) => {
        assert.equal(options.session.inTransaction(), true); state.events.push('insert'); state.rows.push(doc);
        return { acknowledged: true, insertedId: doc._id };
    };
    Model.collection.insertMany = async (docs, options) => {
        assert.equal(options.session.inTransaction(), true); state.events.push('insertMany'); state.rows.push(...docs);
        return { acknowledged: true, insertedCount: docs.length, insertedIds: docs.map(doc => doc._id) };
    };
    Model.collection.updateOne = async () => { state.events.push('update'); return { acknowledged: true, matchedCount: 1, modifiedCount: 1 }; };
    Model.collection.bulkWrite = async (_operations, options) => {
        assert.equal(options.session.inTransaction(), true); state.events.push('bulkWrite'); return { acknowledged: true, insertedCount: 1 };
    };
    function parent(name, value) {
        const Parent = conn.model(name, new mongoose.Schema({ nha_cung_cap_id: { type: mongoose.Schema.Types.ObjectId, ref: 'NhaCungCap' },
            cua_hang_id: mongoose.Schema.Types.ObjectId }, opts));
        Parent.findById = () => ({ session() { return this; }, select() { return this; }, async lean() { return value; } });
    }
    function warehouse(warehouseStore = store) {
        const warehouseId = new mongoose.Types.ObjectId();
        const Warehouse = conn.model('Kho', new mongoose.Schema({ cua_hang_id: mongoose.Schema.Types.ObjectId }, opts));
        Warehouse.findById = () => ({ select() { return this; }, session() { return this; }, async lean() { return { _id: warehouseId, cua_hang_id: warehouseStore }; } });
        Warehouse.findOneAndUpdate = async () => { state.events.push('warehouse-fence'); return { _id: warehouseId, cua_hang_id: warehouseStore }; };
        return warehouseId;
    }
    return { conn, Model, Supplier, state, store, otherStore, supplierId, session, parent, warehouse };
}

test('supplier fence validates transaction and preserves current-store/private access', async () => {
    const f = fixture(); const session = f.session();
    await assert.rejects(lockSupplierForWrite({ supplierId: f.supplierId, storeId: f.store, session, connection: f.conn }), { code: 'SUPPLIER_TRANSACTION_REQUIRED' });
    session.startTransaction();
    await assert.rejects(lockSupplierForWrite({ supplierId: 'bad', storeId: f.store, session, connection: f.conn }), { code: 'SUPPLIER_INVALID' });
    await assert.rejects(lockSupplierForWrite({ supplierId: f.supplierId, storeId: f.otherStore, session, connection: f.conn, requireActive: false }), { code: 'SUPPLIER_UNAVAILABLE' });
});

test('supplier fence accepts populated supplier/store references', async () => {
    const f = fixture(); const session = f.session(); session.startTransaction();
    const supplier = await lockSupplierForWrite({ supplierId: { _id: f.supplierId, ten_ncc: 'Populated' },
        storeId: { _id: f.store }, session, connection: f.conn });
    assert.equal(String(supplier._id), String(f.supplierId));
});

test('new purchase takes store then supplier fence in its one transaction', async () => {
    const f = fixture();
    await f.Model.create({ cua_hang_id: f.store, nha_cung_cap_id: f.supplierId, trang_thai: 'draft' });
    assert.deepEqual(f.state.events, ['begin', 'store-fence', 'supplier-fence', 'insert', 'commit', 'end']);
});

test('new purchase rejects inactive supplier before document insertion', async () => {
    const f = fixture(); f.state.active = false;
    await assert.rejects(f.Model.create({ cua_hang_id: f.store, nha_cung_cap_id: f.supplierId }), { code: 'SUPPLIER_UNAVAILABLE' });
    assert.equal(f.state.rows.length, 0); assert.deepEqual(f.state.events.slice(-2), ['abort', 'end']);
});

test('shared supplier remains usable from another store without changing owner', async () => {
    const f = fixture(); f.state.shared = true;
    await f.Model.create({ cua_hang_id: f.otherStore, nha_cung_cap_id: f.supplierId });
    assert.equal(f.state.rows.length, 1); assert.equal((await f.Supplier.findById(f.supplierId)).cua_hang_id, null);
});

test('private supplier is rejected from another store', async () => {
    const f = fixture();
    await assert.rejects(f.Model.create({ cua_hang_id: f.otherStore, nha_cung_cap_id: f.supplierId }), { code: 'SUPPLIER_UNAVAILABLE' });
    assert.equal(f.state.rows.length, 0);
});

test('omitting store on a new lot derives scope from warehouse instead of accepting a foreign private supplier', async () => {
    const f = fixture('lo_hang', { kho_id: { type: mongoose.Schema.Types.ObjectId, ref: 'Kho' } });
    const warehouseId = f.warehouse(); f.state.owner = f.otherStore;
    await assert.rejects(f.Model.create({ kho_id: warehouseId, nha_cung_cap_id: f.supplierId }), { code: 'SUPPLIER_UNAVAILABLE' });
    assert.equal(f.state.rows.length, 0);
    f.state.owner = f.store;
    await f.Model.create({ kho_id: warehouseId, nha_cung_cap_id: f.supplierId });
    assert.equal(f.state.rows.length, 1);
});

test('indirect parent without store inherits the child store for supplier access checks', async () => {
    const f = fixture('ct_phieu_nhap', { phieu_nhap_id: { type: mongoose.Schema.Types.ObjectId, ref: 'PhieuNhap' } });
    f.parent('PhieuNhap', { _id: new mongoose.Types.ObjectId(), nha_cung_cap_id: f.supplierId });
    f.state.owner = f.otherStore;
    await assert.rejects(f.Model.create({ cua_hang_id: f.store, phieu_nhap_id: new mongoose.Types.ObjectId() }), { code: 'SUPPLIER_UNAVAILABLE' });
    assert.equal(f.state.rows.length, 0);
});

test('indirect purchase line resolves its supplier under the same transaction', async () => {
    const f = fixture('ct_phieu_nhap', { phieu_nhap_id: { type: mongoose.Schema.Types.ObjectId, ref: 'PhieuNhap' } });
    f.parent('PhieuNhap', { _id: new mongoose.Types.ObjectId(), cua_hang_id: f.store, nha_cung_cap_id: f.supplierId });
    f.state.active = false;
    await assert.rejects(f.Model.create({ phieu_nhap_id: new mongoose.Types.ObjectId() }), { code: 'SUPPLIER_UNAVAILABLE' });
    assert.equal(f.state.rows.length, 0);
});

test('polymorphic supplier container and advance writes cannot bypass active status', async () => {
    for (const collection of ['nhap_vat_chua', 'phieu_tam_ung']) {
        const f = fixture(collection, { doi_tuong_type: String, doi_tuong_id: mongoose.Schema.Types.ObjectId }); f.state.active = false;
        await assert.rejects(f.Model.create({ cua_hang_id: f.store, doi_tuong_type: 'nha_cung_cap', doi_tuong_id: f.supplierId }), { code: 'SUPPLIER_UNAVAILABLE' });
        assert.equal(f.state.rows.length, 0);
    }
});

test('internal-use recipient labels fence exact matching supplier without remapping the voucher', async () => {
    const f = fixture('phieu_xuat_noi_bo', { loai_nguoi_nhan: String, nguoi_nhan: String });
    f.state.active = false;
    await assert.rejects(f.Model.create({ cua_hang_id: f.store, loai_nguoi_nhan: 'nha_cung_cap', nguoi_nhan: 'Supplier history' }), { code: 'SUPPLIER_UNAVAILABLE' });
    f.state.active = true;
    const row = await f.Model.create({ cua_hang_id: f.store, loai_nguoi_nhan: 'nha_cung_cap', nguoi_nhan: 'Supplier history' });
    assert.equal(row.nguoi_nhan, 'Supplier history'); assert.equal(row.nha_cung_cap_id, undefined);
});

test('insertMany and bulkWrite enforce supplier validation', async () => {
    for (const method of ['insertMany', 'bulkWrite']) {
        const f = fixture(); f.state.active = false;
        const row = { cua_hang_id: f.store, nha_cung_cap_id: f.supplierId };
        await assert.rejects(method === 'insertMany' ? f.Model.insertMany([row]) : f.Model.bulkWrite([{ insertOne: { document: row } }]), { code: 'SUPPLIER_UNAVAILABLE' });
        assert.equal(f.state.rows.length, 0); assert.equal(f.state.events.includes(method), false);
    }
});

test('upsert creates only after validating supplier', async () => {
    const f = fixture(); f.state.active = false;
    await assert.rejects(f.Model.updateOne({ cua_hang_id: f.store, nha_cung_cap_id: f.supplierId }, { $set: { trang_thai: 'draft' } }, { upsert: true }), { code: 'SUPPLIER_UNAVAILABLE' });
    assert.equal(f.state.events.includes('update'), false);
});

test('new master-data dependency is serialized but existing goods and lots remain usable when supplier inactive', async () => {
    for (const collection of ['hang_hoa', 'lo_hang', 'dia_chi_ncc']) {
        const f = fixture(collection); f.state.active = false;
        await f.Model.create({ cua_hang_id: f.store, nha_cung_cap_id: f.supplierId, ...(collection === 'dia_chi_ncc' ? { loai_dia_chi: 'khac' } : {}) });
        assert.equal(f.state.events.includes('supplier-fence'), true, 'new references protect against concurrent hard delete');
        f.state.events.length = 0;
        await f.Model.updateOne({ _id: f.state.rows[0]._id }, { $set: collection === 'lo_hang' ? { so_luong_con_lai: 5 } : { ten_hang: 'Historical goods metadata' } });
        assert.equal(f.state.events.includes('supplier-fence'), false, 'existing goods/stock must not require supplier active');
    }
});

test('supplier balance mutation validates active status without recursive fence', async () => {
    const f = fixture(); f.state.active = false;
    await assert.rejects(f.Supplier.updateOne({ _id: f.supplierId }, { $inc: { tong_no: 10 } }), { code: 'SUPPLIER_UNAVAILABLE' });
    assert.equal(f.state.events.includes('balance-update'), false);
    f.state.events.length = 0; f.state.active = true;
    await f.Supplier.updateOne({ _id: f.supplierId }, { $inc: { tong_no: 10 } });
    assert.equal(f.state.events.filter(event => event === 'supplier-fence').length, 1);
});

test('caller owns the final commit and inactive supplier history remains readable', async () => {
    const f = fixture(); const session = f.session(); session.startTransaction();
    await f.Model.create([{ cua_hang_id: f.store, nha_cung_cap_id: f.supplierId }], { session });
    assert.equal(session.inTransaction(), true); assert.equal(f.state.events.includes('commit'), false);
    f.state.active = false;
    const history = await f.Supplier.findById(f.supplierId).lean();
    assert.equal(history.ten_ncc, 'Supplier history'); assert.equal(history.trang_thai, 'inactive');
});
