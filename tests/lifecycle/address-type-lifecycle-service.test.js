const test = require('node:test');
const assert = require('node:assert/strict');
const { createAddressTypeLifecycleService, normalizeAddressTypeCode } = require('../../services/addressTypeLifecycle.service');
const id = number => String(number).padStart(24, '0');
const A = id(1), DEFAULT = id(2);
const copy = value => structuredClone(value);
const ref = value => String(value && value._id || value || '');

// Disconnected model adapters: no application bootstrap, .env, or database.
function fixture(extra = {}) {
    const state = { types: [{ _id: A, ma_loai: 'kho', ten_loai: 'Kho hàng', trang_thai: 'active', __v: 0 },
        { _id: DEFAULT, ma_loai: 'khac', ten_loai: 'Khác', trang_thai: 'active', __v: 0 }], customers: [], suppliers: [], ...copy(extra) };
    const events = [];
    let currentSession, sequence = 10;
    const matches = (row, filter) => Object.entries(filter).every(([key, value]) => ref(row[key]) === ref(value));
    const query = value => ({ session() { return this; }, sort() { return this; }, lean: async () => copy(value), then(resolve, reject) { return Promise.resolve(copy(value)).then(resolve, reject); } });
    const connection = { async transaction(work) {
        const snapshot = copy(state); currentSession = { inTransaction: () => true }; events.push('begin');
        try { const result = await work(currentSession); events.push('commit'); return result; }
        catch (error) { Object.assign(state, snapshot); events.push('abort'); throw error; }
        finally { currentSession = null; }
    }, model: () => models.LoaiDiaChiKhachHang };
    const models = { LoaiDiaChiKhachHang: {
        db: connection,
        find: filter => query(state.types.filter(row => matches(row, filter))),
        findById: value => query(state.types.find(row => ref(row._id) === ref(value)) || null),
        findOne: filter => query(state.types.find(row => matches(row, filter)) || null),
        async findOneAndUpdate(filter, update, options) {
            assert.equal(options.session, currentSession, 'All category writes belong to the mutation transaction');
            let row = state.types.find(row => matches(row, filter));
            if (!row && options.upsert) { row = { _id: id(++sequence), ...update.$setOnInsert }; state.types.push(row); }
            if (!row) return null;
            if (update.$inc) { row.__v = Number(row.__v || 0) + Number(update.$inc.__v || 0); events.push('fence:' + row.ma_loai); }
            if (update.$set) { Object.assign(row, update.$set); events.push('update:' + row.ma_loai); }
            return copy(row);
        },
        async create(rows, options) { assert.equal(options.session, currentSession); events.push('create');
            const created = rows.map(row => ({ _id: id(++sequence), ...row })); state.types.push(...created); return copy(created); },
        async deleteOne(filter, options) { assert.equal(options.session, currentSession); const position = state.types.findIndex(row => matches(row, filter));
            if (position < 0) return { deletedCount: 0 }; state.types.splice(position, 1); events.push('delete:type'); return { deletedCount: 1 }; }
    }, DiaChiKhachHang: { countDocuments(filter) { events.push('count:customers'); return query(state.customers.filter(row => matches(row, filter)).length); } },
    DiaChiNcc: { countDocuments(filter) { events.push('count:suppliers'); return query(state.suppliers.filter(row => matches(row, filter)).length); } } };
    return { state, models, events, ...createAddressTypeLifecycleService(models) };
}
const inspect = fixture => fixture.inspectAddressTypeUsage({ addressTypeId: A });
const remove = fixture => fixture.mutateAddressType({ addressTypeId: A });
const update = (fixture, payload) => fixture.mutateAddressType({ addressTypeId: A, operation: 'update', payload });
const address = (extra = {}) => ({ _id: id(4), loai_dia_chi: 'kho', trang_thai: 'active', ...extra });

test('unused active type deletes only its own row after the shared catalog and type fences', async () => {
    const f = fixture(); const before = copy(f.state);
    assert.equal((await inspect(f)).action, 'delete'); f.events.length = 0;
    const result = await remove(f);
    assert.equal(result.action, 'delete'); assert.equal(result.data, null); assert.deepEqual(result.usage, { customers: 0, suppliers: 0, total: 0 });
    assert.deepEqual(f.events, ['begin', 'fence:khac', 'fence:kho', 'count:customers', 'count:suppliers', 'delete:type', 'commit']);
    assert.deepEqual(f.state.customers, before.customers); assert.deepEqual(f.state.suppliers, before.suppliers);
    assert.equal(f.state.types.length, 1); assert.equal(f.state.types[0].ma_loai, 'khac');
});
for (const [customerCount, supplierCount] of [[1, 0], [0, 1], [5, 3]]) {
    test(`references in both catalogs are counted globally (${customerCount} KH/${supplierCount} NCC), including inactive historical addresses`, async () => {
        const f = fixture({ customers: Array.from({ length: customerCount }, (_, index) => address({ _id: id(50 + index), trang_thai: 'inactive', cua_hang_id: id(99) })),
            suppliers: Array.from({ length: supplierCount }, (_, index) => address({ _id: id(70 + index), trang_thai: 'inactive' })) });
        const before = copy({ customers: f.state.customers, suppliers: f.state.suppliers });
        const preview = await inspect(f); assert.equal(preview.action, 'deactivate'); assert.equal(preview.usage.total, customerCount + supplierCount);
        const result = await remove(f); assert.equal(result.action, 'deactivate'); assert.equal(result.data.trang_thai, 'inactive');
        assert.equal(result.data.ma_loai, 'kho'); assert.equal(result.data.ten_loai, 'Kho hàng');
        assert.deepEqual({ customers: f.state.customers, suppliers: f.state.suppliers }, before);
        assert.equal(f.events.includes('delete:type'), false);
    });
}
test('default khac is blocked in preview, delete, inactive update, rename and code change', async () => {
    const f = fixture(); const value = await f.inspectAddressTypeUsage({ addressTypeId: DEFAULT }); assert.equal(value.action, 'blocked');
    for (const [operation, payload] of [['remove', {}], ['update', { trang_thai: 'inactive' }], ['update', { ten_loai: 'Khác mới' }], ['update', { ma_loai: 'other' }]]) {
        await assert.rejects(f.mutateAddressType({ addressTypeId: DEFAULT, operation, payload }), error => error.status === 409);
        assert.equal(f.state.types.find(row => row._id === DEFAULT).trang_thai, 'active');
        assert.equal(f.state.types.find(row => row._id === DEFAULT).ten_loai, 'Khác');
    }
});
test('legacy inactive khac can be explicitly reactivated while its code/name and all addresses remain unchanged', async () => {
    const f = fixture({ customers: [address({ loai_dia_chi: 'khac' })], suppliers: [address({ loai_dia_chi: 'khac', trang_thai: 'inactive' })] });
    const current = f.state.types.find(row => row._id === DEFAULT); current.trang_thai = 'inactive';
    const before = copy({ customers: f.state.customers, suppliers: f.state.suppliers });
    await f.loadAddressTypes({ includeInactive: true });
    await assert.rejects(f.resolveImportAddressType('Khác'), { code: 'address_type_inactive' });
    assert.equal(f.state.types.find(row => row._id === DEFAULT).trang_thai, 'inactive', 'Neither reads nor import reactivate the default');
    await assert.rejects(f.mutateAddressType({ addressTypeId: DEFAULT, operation: 'reactivate', payload: { ma_loai: 'other' } }), { code: 'address_type_code_immutable' });
    const result = await f.mutateAddressType({ addressTypeId: DEFAULT, operation: 'reactivate', payload: { ten_loai: 'Tên không được áp dụng' } });
    assert.equal(result.action, 'reactivate'); assert.equal(result.data.trang_thai, 'active');
    assert.equal(result.data.ma_loai, 'khac'); assert.equal(result.data.ten_loai, 'Khác');
    assert.deepEqual({ customers: f.state.customers, suppliers: f.state.suppliers }, before);
});
test('inactive with references remains inactive; inactive with no references can permanently delete', async () => {
    const f = fixture({ customers: [address()] }); await remove(f); const before = copy(f.state.customers);
    assert.equal((await remove(f)).action, 'deactivate'); assert.deepEqual(f.state.customers, before);
    f.state.customers.length = 0; assert.equal((await remove(f)).action, 'delete');
});
test('explicit activation preserves code/name and restores selection; ordinary inactive rename does not activate', async () => {
    const f = fixture({ customers: [address()] }); await remove(f); await update(f, { ten_loai: 'Kho đã đổi tên' });
    assert.equal(f.state.types[0].trang_thai, 'inactive'); assert.equal((await f.loadAddressTypes()).some(row => row.ma_loai === 'kho'), false);
    await assert.rejects(update(f, { trang_thai: 'active' }), { code: 'address_type_reactivation_required' });
    const result = await f.mutateAddressType({ addressTypeId: A, operation: 'reactivate' });
    assert.equal(result.action, 'reactivate'); assert.equal(result.data.ma_loai, 'kho'); assert.equal(result.data.ten_loai, 'Kho đã đổi tên');
    assert.equal((await f.loadAddressTypes()).some(row => row.ma_loai === 'kho'), true);
});
test('active-only selection and all-status management use distinct readonly lists with KH/NCC counts', async () => {
    const f = fixture({ customers: [address()] }); await remove(f); f.events.length = 0;
    const selectable = await f.loadAddressTypes(); assert.deepEqual(selectable.map(row => row.ma_loai), ['khac']);
    const all = await f.loadAddressTypes({ includeInactive: true, withUsage: true });
    assert.equal(all.length, 2); assert.equal(all[0].usage.customers, 1); assert.equal(all[0].action, 'deactivate'); assert.equal(all[1].isDefault, true);
    assert.equal(f.events.some(event => /begin|fence|update|delete|create/.test(event)), false);
});
test('create detects inactive names/codes across case/spacing instead of inventing suffixed duplicates', async () => {
    const f = fixture({ customers: [address()] }); await remove(f);
    for (const body of [{ ten_loai: ' KHO   HÀNG ', ma_loai: 'unique' }, { ten_loai: 'Tên khác', ma_loai: ' KHO ' }]) {
        await assert.rejects(f.createAddressType(body), { code: 'duplicate_address_type' });
        assert.equal(f.state.types.length, 2); assert.equal(f.state.types[0].trang_thai, 'inactive');
    }
    await assert.rejects(update(f, { ten_loai: 'KHÁC' }), { code: 'duplicate_address_type' });
});
test('update rejects changed code and ignores untrusted address/ownership fields', async () => {
    const f = fixture({ customers: [address()] }); const before = copy(f.state.customers);
    await assert.rejects(update(f, { ma_loai: 'kho_2' }), { code: 'address_type_code_immutable' });
    await update(f, { ten_loai: 'Tên mới', cua_hang_id: id(99), loai_dia_chi: 'khac', customers: [] });
    assert.equal(f.state.types[0].ma_loai, 'kho'); assert.equal(f.state.types[0].cua_hang_id, undefined); assert.deepEqual(f.state.customers, before);
});
test('explicit inactive edit never deletes even an unused type', async () => {
    const f = fixture(); const result = await update(f, { trang_thai: 'inactive' }); assert.equal(result.action, 'deactivate'); assert.equal(f.state.types.length, 2);
});
test('invalid ID, missing row/name, invalid state and missing type code fail safely', async () => {
    const f = fixture();
    await assert.rejects(f.inspectAddressTypeUsage({ addressTypeId: 'bad' }), { code: 'address_type_invalid' });
    await assert.rejects(f.mutateAddressType({ addressTypeId: id(999) }), { code: 'address_type_not_found' });
    await assert.rejects(f.createAddressType({ ten_loai: ' ' }), { code: 'missing_address_type' });
    await assert.rejects(update(f, { trang_thai: 'deleted' }), { code: 'address_type_invalid' });
    f.state.types[0].ma_loai = ''; await assert.rejects(inspect(f), { code: 'address_type_code_invalid' });
});
test('catalog mutation initializes only a missing default inside the transaction; reads never create it', async () => {
    const f = fixture({ types: [] }); assert.deepEqual(await f.loadAddressTypes(), []);
    const created = await f.createAddressType({ ten_loai: 'Địa chỉ kho phụ' }); assert.equal(created.ma_loai, 'dia_chi_kho_phu');
    assert.equal(f.state.types.find(row => row.ma_loai === 'khac').ten_loai, 'Khác'); assert.equal(f.state.types.length, 2);
});
test('import reuses active codes/names, preserves existing inactive code, rejects new inactive assignment', async () => {
    const f = fixture({ customers: [address()] }); assert.equal(await f.resolveImportAddressType('KHO HÀNG'), 'kho'); await remove(f);
    assert.equal(await f.resolveImportAddressType('Kho hàng', { previousCode: 'kho' }), 'kho');
    await assert.rejects(f.resolveImportAddressType('Kho hàng'), { code: 'address_type_inactive' });
    assert.equal(f.state.types[0].trang_thai, 'inactive'); assert.equal(f.state.types.length, 2);
});
test('unknown import name uses common creation rules; generated-code collision never suffixes', async () => {
    const f = fixture(); assert.equal(await f.resolveImportAddressType('Nhà riêng'), 'nha_rieng');
    assert.equal(await f.resolveImportAddressType('NHÀ RIÊNG'), 'nha_rieng');
    assert.equal(await f.resolveImportAddressType('KHO'), 'kho');
    await assert.rejects(f.createAddressType({ ten_loai: 'Tên độc lập', ma_loai: 'nha rieng' }), { code: 'duplicate_address_type' });
    assert.equal(f.state.types.length, 3);
});
test('import of default creates its missing reserved row without reactivating existing inactive default', async () => {
    const f = fixture({ types: [] }); assert.equal(await f.resolveImportAddressType('Khác'), 'khac');
    f.state.types[0].trang_thai = 'inactive'; await assert.rejects(f.resolveImportAddressType('Khác'), { code: 'address_type_inactive' });
    assert.equal(f.state.types[0].trang_thai, 'inactive');
});
test('unsupported transaction and inactive caller session fail closed with no category/address deletion', async () => {
    const f = fixture(); f.models.LoaiDiaChiKhachHang.db.transaction = async () => { throw Object.assign(new Error('Transaction numbers are only allowed'), { code: 20 }); };
    await assert.rejects(remove(f), { code: 'address_type_transaction_required' }); assert.equal(f.state.types.length, 2);
    await assert.rejects(f.mutateAddressType({ addressTypeId: A, session: { inTransaction: () => false } }), { code: 'address_type_transaction_required' });
});
test('new code normalization is shared and never renames an existing legacy code', async () => {
    assert.equal(normalizeAddressTypeCode(' Địa chỉ / Kho phụ '), 'dia_chi_kho_phu');
    const f = fixture(); f.state.types[0].ma_loai = 'Legacy-Kho'; await update(f, { ten_loai: 'Kho cũ' }); assert.equal(f.state.types[0].ma_loai, 'Legacy-Kho');
});
