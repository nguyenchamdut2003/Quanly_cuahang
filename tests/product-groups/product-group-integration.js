const assert = require('node:assert/strict');

// Callable only by the existing harness that owns a fresh temporary replica
// set. No application bootstrap, environment, URI or persistent DB is loaded.
module.exports = async function runProductGroupCases({ models, isolated, store, otherStore, test, deferred, sleep }) {
    const factory = require('../../services/productGroupLifecycle.service').createProductGroupLifecycleService;
    const service = factory(isolated.models);
    let sequence = 0;
    const code = prefix => 'GROUP_LIFE_' + prefix + '_' + (++sequence);
    const ref = value => String(value && value._id || value || '');
    const group = async (extra = {}, owner = store) => service.createProductGroup({
        ma_nhom_hang: code('NH'), ten_nhom_hang: code('Tên nhóm'), ...extra
    }, { storeId: owner._id });
    const inspect = (row, owner = store) => service.inspectProductGroupUsage({ groupId: row._id, storeId: owner._id });
    const mutate = (row, operation = 'remove', payload = {}, owner = store) => service.mutateProductGroup({
        groupId: row._id, storeId: owner._id, operation, payload
    });
    const productData = (row, extra = {}, owner = store) => ({
        cua_hang_id: owner._id, ma_hang: code('HH'), ten_hang: 'Hàng thử vòng đời nhóm',
        nhom_hang_id: row && row._id, trang_thai: 'active', gia_von: 12500, gia_co_dinh: 18000, ...extra
    });
    const product = (row, extra = {}, owner = store) => models.HangHoa.create(productData(row, extra, owner));
    const rejectsAssignment = promise => assert.rejects(promise, error => /^product_group_/.test(String(error.code || '')));

    await test('product group: unused active group permanently deletes only its own catalog row', async () => {
        const row = await group(); const unrelated = await group();
        assert.equal((await inspect(row)).action, 'delete');
        const result = await mutate(row);
        assert.equal(result.action, 'delete'); assert.match(result.message, new RegExp(row.ten_nhom_hang));
        assert.equal(await models.NhomHang.findById(row._id), null);
        assert.ok(await models.NhomHang.exists({ _id: unrelated._id }));
    });
    for (const status of ['active', 'inactive']) {
        await test('product group: one ' + status + ' product forces inactive and keeps all product fields', async () => {
            const row = await group(); const item = await product(row, { trang_thai: status });
            const before = await models.HangHoa.findById(item._id).lean();
            assert.equal((await inspect(row)).usage.products, 1);
            const result = await mutate(row);
            assert.equal(result.action, 'deactivate'); assert.equal(result.usage.products, 1);
            assert.equal((await models.NhomHang.findById(row._id)).trang_thai, 'inactive');
            assert.deepEqual(await models.HangHoa.findById(item._id).lean(), before);
        });
    }
    await test('product group: mixed active/inactive references are counted together without changing classifications', async () => {
        const row = await group(); const items = [];
        for (const status of ['active', 'inactive', 'active']) items.push(await product(row, { trang_thai: status }));
        const before = await models.HangHoa.find({ _id: { $in: items.map(item => item._id) } }).sort({ _id: 1 }).lean();
        const result = await mutate(row);
        assert.equal(result.usage.products, 3); assert.equal(result.action, 'deactivate');
        assert.deepEqual(await models.HangHoa.find({ _id: { $in: items.map(item => item._id) } }).sort({ _id: 1 }).lean(), before);
    });
    await test('product group: stock, prices and unfinished orders do not block category deactivation or change business data', async () => {
        const row = await group(); const item = await product(row);
        const warehouse = await models.Kho.create({ cua_hang_id: store._id, ma_kho: code('KHO'), ten_kho: 'Kho kiểm thử nhóm' });
        const inventory = await models.TonKho.create({ cua_hang_id: store._id, kho_id: warehouse._id, hang_hoa_id: item._id, so_luong: 7.5 });
        const order = await models.DonHang.create({ cua_hang_id: store._id, kho_id: warehouse._id, ma_don_hang: code('DH'), trang_thai: 'draft' });
        const line = await models.CTDonHang.create({ cua_hang_id: store._id, don_hang_id: order._id, hang_hoa_id: item._id, so_luong: 2, don_gia: 18000 });
        const before = await Promise.all([models.HangHoa.findById(item._id).lean(), models.TonKho.findById(inventory._id).lean(),
            models.DonHang.findById(order._id).lean(), models.CTDonHang.findById(line._id).lean()]);
        assert.equal((await mutate(row)).action, 'deactivate');
        assert.deepEqual(await Promise.all([models.HangHoa.findById(item._id).lean(), models.TonKho.findById(inventory._id).lean(),
            models.DonHang.findById(order._id).lean(), models.CTDonHang.findById(line._id).lean()]), before);
        assert.equal((await models.HangHoa.findById(item._id)).trang_thai, 'active');
    });
    await test('product group: inactive referenced group stays inactive until explicit reactivation', async () => {
        const row = await group(); const item = await product(row); await mutate(row);
        assert.equal((await mutate(row)).action, 'deactivate');
        assert.ok(await models.NhomHang.exists({ _id: row._id }));
        const result = await mutate(row, 'reactivate', { ma_nhom_hang: 'FORGED', ten_nhom_hang: 'Tên giả', cua_hang_id: otherStore._id });
        assert.equal(result.action, 'reactivate');
        const saved = await models.NhomHang.findById(row._id);
        assert.equal(saved.trang_thai, 'active'); assert.equal(saved.ma_nhom_hang, row.ma_nhom_hang); assert.equal(saved.ten_nhom_hang, row.ten_nhom_hang);
        assert.equal(ref((await models.HangHoa.findById(item._id)).nhom_hang_id), ref(row._id));
        assert.ok((await service.loadProductGroups({ storeId: store._id })).some(value => ref(value._id) === ref(row._id)));
    });
    await test('product group: unused inactive group may permanently delete after a fresh dependency check', async () => {
        const row = await group(); await mutate(row, 'update', { trang_thai: 'inactive' });
        assert.equal((await mutate(row)).action, 'delete');
        assert.equal(await models.NhomHang.findById(row._id), null);
    });
    await test('product group: inactive group with its last product removed becomes deletable without a cascade', async () => {
        const row = await group(); const item = await product(row); await mutate(row);
        // Removing an unused product is an independent test setup operation;
        // group lifecycle itself never deletes or rewrites products.
        await models.HangHoa.deleteOne({ _id: item._id });
        assert.equal((await inspect(row)).usage.products, 0);
        assert.equal((await mutate(row)).action, 'delete');
    });
    await test('product group: historical inactive group remains populated and metadata updates keep the same ID', async () => {
        const row = await group(); const item = await product(row); await mutate(row);
        const populated = await models.HangHoa.findById(item._id).populate('nhom_hang_id');
        assert.equal(populated.nhom_hang_id.ten_nhom_hang, row.ten_nhom_hang);
        await models.HangHoa.updateOne({ _id: item._id }, { $set: { ten_hang: 'Đổi tên giữ nhóm', gia_von: 14000, mo_ta: '  Mô tả\n  giữ định dạng  ' } });
        await models.HangHoa.updateOne({ _id: item._id }, { $set: { nhom_hang_id: row._id, gia_co_dinh: 21000 } });
        const saved = await models.HangHoa.findById(item._id);
        assert.equal(ref(saved.nhom_hang_id), ref(row._id)); assert.equal(saved.trang_thai, 'active'); assert.equal(saved.gia_co_dinh, 21000);
    });
    await test('product group: new create and reassignment reject inactive while active reassignment remains available', async () => {
        const row = await group(); const active = await group(); const item = await product(row); const otherItem = await product(active); await mutate(row);
        await rejectsAssignment(product(row));
        await rejectsAssignment(models.HangHoa.updateOne({ _id: otherItem._id }, { $set: { nhom_hang_id: row._id } }));
        await models.HangHoa.updateOne({ _id: item._id }, { $set: { nhom_hang_id: active._id } });
        assert.equal(ref((await models.HangHoa.findById(item._id)).nhom_hang_id), ref(active._id));
        assert.equal(ref((await models.HangHoa.findById(otherItem._id)).nhom_hang_id), ref(active._id));
    });
    await test('product group: direct insertMany, bulkWrite and upsert cannot assign inactive groups', async () => {
        const row = await group(); await product(row); await mutate(row);
        await rejectsAssignment(models.HangHoa.insertMany([productData(row)]));
        await rejectsAssignment(models.HangHoa.bulkWrite([{ insertOne: { document: productData(row) } }]));
        const data = productData(row);
        await rejectsAssignment(models.HangHoa.updateOne({ ma_hang: data.ma_hang }, { $set: data }, { upsert: true }));
        assert.equal(await models.HangHoa.countDocuments({ nhom_hang_id: row._id }), 1);
    });
    await test('product group: replacement and bulk updates retain unchanged inactive links but reject reassignment or implicit removal', async () => {
        const row = await group(); const active = await group();
        const existing = await product(row); const reassigned = await product(active); await mutate(row);
        const replacement = { cua_hang_id: store._id, ma_hang: existing.ma_hang, ten_hang: 'Thay thông tin giữ nhóm',
            nhom_hang_id: row._id, trang_thai: 'active', gia_von: 13500 };
        await models.HangHoa.replaceOne({ _id: existing._id }, replacement);
        assert.equal(ref((await models.HangHoa.findById(existing._id)).nhom_hang_id), ref(row._id));
        await rejectsAssignment(models.HangHoa.replaceOne({ _id: reassigned._id }, { ...replacement, ma_hang: reassigned.ma_hang }));
        const noClassification = { ...replacement }; delete noClassification.nhom_hang_id;
        await rejectsAssignment(models.HangHoa.replaceOne({ _id: existing._id }, noClassification));
        await rejectsAssignment(models.HangHoa.bulkWrite([{ updateOne: { filter: { _id: reassigned._id }, update: { $set: { nhom_hang_id: row._id } } } }]));
        assert.equal(ref((await models.HangHoa.findById(reassigned._id)).nhom_hang_id), ref(active._id));
    });
    await test('product group: unchanged legacy missing group remains stable on metadata edits while new missing assignments reject', async () => {
        const legacyId = new isolated.Types.ObjectId();
        const inserted = await models.HangHoa.collection.insertOne(productData({ _id: legacyId }, { ten_hang: 'Phân loại legacy cần giữ' }));
        await models.HangHoa.updateOne({ _id: inserted.insertedId }, { $set: { ten_hang: 'Đổi tên giữ legacy', gia_von: 14500 } });
        assert.equal(ref((await models.HangHoa.findById(inserted.insertedId)).nhom_hang_id), ref(legacyId));
        await rejectsAssignment(product({ _id: legacyId }));
    });
    await test('product group: new nonexistent or foreign private assignments reject; ownerless categories are shared', async () => {
        const privateRow = await group({}, otherStore);
        await rejectsAssignment(product(privateRow));
        await rejectsAssignment(product({ _id: new isolated.Types.ObjectId() }));
        const shared = await group(); await models.NhomHang.collection.updateOne({ _id: shared._id }, { $unset: { cua_hang_id: '' } });
        await product(shared); await product(shared, { trang_thai: 'inactive' }, otherStore);
        assert.equal((await inspect(shared)).usage.products, 2);
        assert.equal((await mutate(shared)).action, 'deactivate');
        assert.equal(await models.HangHoa.countDocuments({ nhom_hang_id: shared._id }), 2);
    });
    await test('product group: private management never uses request scope to mutate another store', async () => {
        const row = await group({}, otherStore); const before = await models.NhomHang.findById(row._id).lean();
        for (const operation of ['remove', 'reactivate', 'update']) {
            await assert.rejects(mutate(row, operation, { ten_nhom_hang: 'Giả mạo', cua_hang_id: store._id }), error => error.status === 404 || error.statusCode === 404);
        }
        assert.deepEqual(await models.NhomHang.findById(row._id).lean(), before);
    });
    await test('product group: all-state management includes inactive usage and active-only choices exclude it', async () => {
        const row = await group(); await product(row, { trang_thai: 'inactive' }); await mutate(row);
        assert.equal((await service.loadProductGroups({ storeId: store._id })).some(value => ref(value._id) === ref(row._id)), false);
        const all = await service.loadProductGroups({ storeId: store._id, includeInactive: true, withUsage: true });
        const dto = all.find(value => ref(value._id) === ref(row._id));
        assert.equal(dto.trang_thai, 'inactive'); assert.equal(dto.usage.products, 1); assert.equal(dto.action, 'deactivate');
        assert.equal(all.some(value => ref(value.cua_hang_id) === ref(otherStore._id)), false);
    });
    await test('product group: preview/list never mutate catalog or product data', async () => {
        const row = await group(); const item = await product(row);
        const before = await models.NhomHang.findById(row._id).lean(); const productBefore = await models.HangHoa.findById(item._id).lean();
        await inspect(row); await service.loadProductGroups({ storeId: store._id, includeInactive: true, withUsage: true });
        assert.deepEqual(await models.NhomHang.findById(row._id).lean(), before);
        assert.deepEqual(await models.HangHoa.findById(item._id).lean(), productBefore);
    });
    await test('product group: inactive names and codes stay reserved under existing duplicate policy', async () => {
        const row = await group(); await mutate(row, 'update', { trang_thai: 'inactive' });
        await assert.rejects(service.createProductGroup({ ma_nhom_hang: code('OTHER'), ten_nhom_hang: '  ' + row.ten_nhom_hang.toUpperCase() + '  ' }, { storeId: store._id }), error => error.status === 409 || error.statusCode === 409);
        await assert.rejects(service.createProductGroup({ ma_nhom_hang: row.ma_nhom_hang, ten_nhom_hang: code('Other name') }, { storeId: otherStore._id }), error => error.status === 409 || error.statusCode === 409);
        assert.equal((await models.NhomHang.findById(row._id)).trang_thai, 'inactive');
    });
    await test('product group: registered non-product and legacy string dependencies protect permanent deletion', async () => {
        const Schema = isolated.Schema;
        const History = isolated.models.GroupHistoryFixture || isolated.model('GroupHistoryFixture', new Schema({
            nhom_hang_id: { type: Schema.Types.ObjectId, ref: 'NhomHang' }, note: String
        }, { collection: 'group_history_fixture' }));
        const row = await group();
        // Native insertion represents historical values retained by an older
        // importer. Reference discovery must inspect BSON and legacy strings.
        await History.collection.insertOne({ nhom_hang_id: ref(row._id), note: 'Lịch sử nhóm phải giữ' });
        const usage = await inspect(row);
        assert.equal(usage.usage.products, 0); assert.equal(usage.usage.other, 1);
        assert.equal((await mutate(row)).action, 'deactivate');
        assert.equal(await History.countDocuments({}), 1);
        assert.ok(await models.NhomHang.exists({ _id: row._id }));
    });
    await test('product group: writer first forces shared lifecycle to recheck the new foreign-store reference', async () => {
        const row = await group(); await models.NhomHang.collection.updateOne({ _id: row._id }, { $set: { cua_hang_id: null } });
        const written = deferred(), release = deferred();
        const writer = isolated.connection.transaction(async session => {
            await models.HangHoa.create([productData(row, {}, otherStore)], { session }); written.resolve(); await release.promise;
        });
        try {
            await written.promise; const removal = mutate(row); await sleep(50); release.resolve(); await writer;
            assert.equal((await removal).action, 'deactivate');
            assert.equal(await models.HangHoa.countDocuments({ nhom_hang_id: row._id }), 1);
        } finally { release.resolve(); }
    });
    for (const used of [false, true]) {
        await test('product group: lifecycle first rejects late shared assignment after ' + (used ? 'deactivation' : 'deletion'), async () => {
            const row = await group(); await models.NhomHang.collection.updateOne({ _id: row._id }, { $set: { cua_hang_id: null } });
            if (used) await product(row);
            const locked = deferred(), release = deferred();
            const fence = require('../../services/productGroupWriteGuard.service').lockProductGroupForWrite;
            const racingService = factory(isolated.models, { lockProductGroupForWrite: async options => {
                const result = await fence(options); locked.resolve(); await release.promise; return result;
            } });
            try {
                const removal = racingService.mutateProductGroup({ groupId: row._id, storeId: store._id, operation: 'remove' }); await locked.promise;
                const data = productData(row, {}, otherStore);
                const writer = models.HangHoa.create(data).then(result => ({ result }), error => ({ error }));
                await sleep(50); release.resolve(); assert.equal((await removal).action, used ? 'deactivate' : 'delete');
                assert.ok((await writer).error); assert.equal(await models.HangHoa.countDocuments({ ma_hang: data.ma_hang }), 0);
            } finally { release.resolve(); }
        });
    }
};
