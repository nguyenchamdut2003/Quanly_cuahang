const test = require('node:test');
const assert = require('node:assert/strict');
const { Mongoose } = require('mongoose');
const mongoose = new Mongoose();
// Compile the actual production schemas without loading .env or connecting to
// MongoDB. All reads/writes below operate on this test's isolated fixture data.
const dbPath = require.resolve('../../models/db.model');
require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: { mongoose } };
const realModels = require('../../models/kiot.model');
const { createProductLifecycleService, schemaReferences } = require('../../services/productLifecycle.service');
const id = n => String(n).padStart(24, '0');
const P = id(1), A = id(2), B = id(3), W = id(4), X = id(5), D = id(6), L = id(7), E = id(8), Q = id(9);
const clone = value => structuredClone(value);
const ref = value => String(value && value._id || value || '');
function values(row, path) {
    function walk(value, parts) {
        if (Array.isArray(value)) return value.flatMap(item => walk(item, parts));
        if (!parts.length) return [value];
        return walk(value && value[parts[0]], parts.slice(1));
    }
    return walk(row, path.split('.')).flat();
}
function matches(row, filter) {
    return Object.entries(filter).every(([key, expected]) => {
        if (key === '$or') return expected.some(branch => matches(row, branch));
        if (key === '$and') return expected.every(branch => matches(row, branch));
        const actual = values(row, key);
        if (expected && typeof expected === 'object' && !expected._bsontype) {
            if (Object.hasOwn(expected, '$in')) return actual.some(value => expected.$in.some(item => ref(value) === ref(item)));
            if (Object.hasOwn(expected, '$ne')) return actual.every(value => ref(value) !== ref(expected.$ne));
        }
        return actual.some(value => expected === null ? value == null : ref(value) === ref(expected));
    });
}
const query = data => ({ session() { return this; }, lean: async () => clone(data) });
function fixture(extra = {}, adapters = {}) {
    const data = { HangHoa: [{ _id: P, cua_hang_id: A, ma_hang: 'HH01', ten_hang: 'Hàng fixture', trang_thai: 'active', quan_ly_theo_lo: false }],
        CuaHang: [{ _id: A, ten_cua_hang: 'Cửa hàng A', trang_thai: 'active' }, { _id: B, ten_cua_hang: 'Cửa hàng B', trang_thai: 'active' }],
        Kho: [{ _id: W, cua_hang_id: A, ten_kho: 'Kho A', trang_thai: 'active' }, { _id: X, cua_hang_id: B, ten_kho: 'Kho B', trang_thai: 'inactive' }], ...clone(extra) };
    const events = [], models = {};
    let active;
    const connection = { async transaction(work) {
        const previous = clone(data); active = { inTransaction: () => true }; events.push('begin');
        try { const result = await work(active); events.push('commit'); return result; }
        catch (error) { for (const key of Object.keys(data)) delete data[key]; Object.assign(data, previous); events.push('rollback'); throw error; }
        finally { active = null; }
    } };
    for (const [name, real] of Object.entries(realModels)) models[name] = {
        schema: real.schema, db: connection,
        find: filter => query((data[name] || []).filter(row => matches(row, filter))),
        findOne: filter => query((data[name] || []).find(row => matches(row, filter)) || null),
        async findOneAndUpdate(filter, update, options) {
            assert.equal(options.session, active); events.push('update:' + name);
            const row = (data[name] || []).find(row => matches(row, filter));
            if (!row) return null;
            if (update.$set) Object.assign(row, update.$set);
            return clone(row);
        },
        async deleteOne(filter, options) {
            assert.equal(options.session, active); events.push('delete:' + name);
            const index = (data[name] || []).findIndex(row => matches(row, filter));
            if (index < 0) return { deletedCount: 0 };
            data[name].splice(index, 1); return { deletedCount: 1 };
        }
    };
    const service = createProductLifecycleService(models, {
        async lockStoreForWrite(storeId, session) { assert.equal(session, active); events.push('store-fence'); },
        async lockSupplierForWrite(options) { assert.equal(options.session, active); events.push('supplier-fence'); },
        async lockProductForWrite(options) {
            assert.equal(options.session, active); assert.equal(options.requireActive, false); assert.equal(options.lockStore, false);
            events.push('product-fence');
            const row = data.HangHoa.find(row => ref(row._id) === ref(options.productId) && (!row.cua_hang_id || ref(row.cua_hang_id) === ref(options.storeId)));
            if (!row) throw Object.assign(new Error('Not found'), { status: 404 });
            return clone(row);
        }, ...adapters
    });
    return { data, events, models, ...service,
        inspect: options => service.inspectProductUsage({ productId: P, storeId: A, ...options }),
        remove: options => service.mutateProduct({ productId: P, storeId: A, ...options }),
        update: (payload, options) => service.mutateProduct({ productId: P, storeId: A, operation: 'update', payload, ...options }) };
}
const stock = (quantity, extra = {}) => ({ _id: D, hang_hoa_id: P, cua_hang_id: A, kho_id: W, so_luong: quantity, ...extra });
const line = (field, extra = {}) => ({ _id: E, hang_hoa_id: P, [field]: D, ...extra });
const header = (extra = {}) => ({ _id: D, cua_hang_id: A, kho_id: W, trang_thai: 'completed', trang_thai_du_lieu: 'active', ...extra });

test('unused private/shared product is permanently deleted with a product fence and no cascade', async () => {
    for (const owner of [A, null, undefined]) {
        const f = fixture({ HangHoa: [{ _id: P, ten_hang: 'Unused', cua_hang_id: owner, trang_thai: 'active' }] });
        assert.equal((await f.inspect()).action, 'delete');
        assert.equal((await f.remove()).action, 'delete');
        assert.equal(f.data.HangHoa.length, 0);
        assert.deepEqual(f.events, ['begin', 'store-fence', 'product-fence', 'delete:HangHoa', 'commit']);
    }
});
test('completed document lines, zero rows, lots, prices and classification history all protect permanent deletion', async () => {
    for (const [model, rows] of [
        ['LichSuKho', [stock(0)]], ['LichSuPhanLoai', [stock(0)]], ['CTBangGia', [stock(0)]],
        ['GiaBanHangHoa', [stock(0, { trang_thai: 'inactive' })]], ['TonKho', [stock(0)]],
        ['LoHang', [stock(0, { so_luong_con_lai: 0 })]]
    ]) {
        const f = fixture({ [model]: rows });
        assert.equal((await f.inspect()).action, 'deactivate', model);
        const before = clone(f.data[model]);
        assert.equal((await f.remove()).action, 'deactivate', model);
        assert.deepEqual(f.data[model], before); assert.equal(f.data.HangHoa[0].trang_thai, 'inactive');
    }
    const f = fixture({ CTPhieuNhap: [line('phieu_nhap_id')], PhieuNhap: [header()] });
    assert.equal((await f.inspect()).action, 'deactivate');
    assert.equal((await f.remove()).action, 'deactivate');
    assert.equal(f.data.CTPhieuNhap.length, 1); assert.equal(f.data.PhieuNhap.length, 1);
});
test('all warehouses including inactive foreign-store warehouses block and inventory layers are not counted twice', async () => {
    const f = fixture({ HangHoa: [{ _id: P, cua_hang_id: null, quan_ly_theo_lo: true }],
        TonKho: [stock(10), stock(5, { _id: Q, kho_id: X, cua_hang_id: B })],
        TonKhoLo: [stock(10, { _id: E, lo_hang_id: L })],
        TonKhoLoQuyCach: [stock(10, { _id: id(10), lo_hang_id: L, ten_quy_cach: 'Chưa phân loại' })],
        LoHang: [stock(0, { _id: L, so_luong_con_lai: 10 })] });
    const usage = await f.inspect();
    assert.equal(usage.action, 'blocked'); assert.equal(usage.inventory.positiveQuantity, 15);
    assert.equal(usage.inventory.warehouseCount, 2); assert.ok(usage.relatedStoreIds.includes(B));
    assert.match(usage.message, /Kho B/);
    await assert.rejects(f.remove(), { code: 'product_blocked' });
    assert.equal(f.data.HangHoa.length, 1); assert.equal(f.data.TonKho.length, 2);
});
for (const [model, field] of [['TonKho', 'so_luong'], ['TonKhoLo', 'so_luong'], ['TonKhoLoQuyCach', 'so_luong'], ['LoHang', 'so_luong_con_lai']]) {
    test(model + ' exact tiny positive, negative and nonfinite amounts all block', async () => {
        for (const amount of [1e-12, -1, Infinity, NaN, null]) {
            const row = stock(0, { [field]: amount, lo_hang_id: L, ten_quy_cach: 'Chưa phân loại' });
            const f = fixture({ [model]: [row] });
            const usage = await f.inspect(); assert.equal(usage.action, 'blocked', String(amount));
            assert.ok(usage.reasons.some(reason => reason.code === (amount > 0 && Number.isFinite(amount) ? 'inventory_remaining' : 'inventory_inconsistent')));
        }
    });
}
test('non-lot unclassified stock and inconsistent lot/specification balances block without repairs', async () => {
    for (const rows of [
        { TonKho: [stock(0)], TonKhoLoQuyCach: [stock(2, { ten_quy_cach: 'Chưa phân loại', lo_hang_id: null })] },
        { TonKho: [stock(2)], TonKhoLo: [stock(1, { lo_hang_id: L })] },
        { TonKhoLo: [stock(1, { lo_hang_id: L })], LoHang: [stock(0, { _id: L, so_luong_con_lai: 2 })] },
        { TonKho: [stock(0)], TonKhoLoQuyCach: [stock(0, { ten_quy_cach: 'A' }), stock(0, { _id: Q, ten_quy_cach: 'A' })] }
    ]) {
        const f = fixture(rows), before = clone(f.data);
        assert.ok((await f.inspect()).reasons.some(reason => reason.code === 'inventory_inconsistent'));
        await assert.rejects(f.remove(), { code: 'product_blocked' }); assert.deepEqual(f.data, before);
    }
});
for (const [detail, parent, field, code] of [
    ['CTPhieuNhap', 'PhieuNhap', 'phieu_nhap_id', 'purchase_pending'],
    ['CTPhieuTraHangNhap', 'PhieuTraHangNhap', 'phieu_tra_nhap_id', 'purchase_return_pending'],
    ['CTPhieuTraHang', 'PhieuTraHang', 'phieu_tra_hang_id', 'sale_return_pending'],
    ['CTPhieuKiemKho', 'PhieuKiemKho', 'phieu_kiem_kho_id', 'stocktake_pending'],
    ['CTXuatNoiBo', 'PhieuXuatNoiBo', 'phieu_xuat_id', 'internal_issue_pending'],
    ['CTXuatHuy', 'PhieuXuatHuy', 'phieu_xuat_huy_id', 'disposal_pending']
]) test(detail + ' resolves its actual source field; pending blocks and completed/cancelled history is kept', async () => {
    for (const status of ['draft', 'pending', 'completed', 'cancelled']) {
        const f = fixture({ [detail]: [line(field)], [parent]: [header({ trang_thai: status })] });
        const usage = await f.inspect();
        assert.equal(usage.action, ['draft', 'pending'].includes(status) ? 'blocked' : 'deactivate', status);
        assert.equal(usage.reasons.some(row => row.code === code), ['draft', 'pending'].includes(status));
    }
    assert.equal((await fixture({ [detail]: [line(field)] }).inspect()).action, 'blocked');
});
test('pending documents for an unrelated sibling product do not block this product', async () => {
    const f = fixture({ CTPhieuNhap: [line('phieu_nhap_id', { hang_hoa_id: Q })], PhieuNhap: [header({ trang_thai: 'draft' })] });
    assert.equal((await f.inspect()).action, 'delete');
});
test('order reservations and incomplete delivery block; delivered or cancelled orders preserve history', async () => {
    for (const options of [
        { so_luong_dat: 4, so_luong_con_thieu: 4 },
        { so_luong_dat: 4, so_luong_con_thieu: 0, so_luong_xac_nhan: 4 },
        { so_luong: 4 }
    ]) {
        const f = fixture({ CTDonHang: [line('don_hang_id', options)], DonHang: [header({ trang_thai: 'draft', trang_thai_giao_hang: 'chua_giao' })] });
        assert.ok((await f.inspect()).reasons.some(row => row.code === 'order_pending'));
    }
    for (const options of [{ trang_thai: 'cancelled' }, { trang_thai: 'completed', trang_thai_giao_hang: 'giao_du' }]) {
        assert.equal((await fixture({ CTDonHang: [line('don_hang_id', { so_luong_dat: 4, so_luong_da_giao: 4, trang_thai_giao: 'giao_du' })], DonHang: [header(options)] }).inspect()).action, 'deactivate');
    }
});
test('paid direct invoice remains a reservation until stock deduction; fully issued history is safe', async () => {
    for (const deducted of [false, true]) {
        const f = fixture({ CTHoaDonBanHang: [line('hoa_don_id', { so_luong: 2 })], HoaDonBanHang: [header({ trang_thai: 'paid', da_tru_ton_kho: deducted })] });
        assert.equal((await f.inspect()).action, deducted ? 'deactivate' : 'blocked');
    }
});
test('allocation drafts or residual quantities block but fully issued confirmed history does not', async () => {
    for (const [status, issued, action] of [['draft', 2, 'blocked'], ['confirmed', 0, 'blocked'], ['confirmed', 2, 'deactivate'], ['cancelled', 0, 'deactivate']]) {
        const f = fixture({ CTPhanBoHang: [line('phan_bo_hang_id', { so_luong: 2, so_luong_xuat_thuc_te: issued })], PhanBoHang: [header({ trang_thai: status })] });
        assert.equal((await f.inspect()).action, action);
    }
});
test('active return pickup still blocks after the return header is completed', async () => {
    const f = fixture({ CTPhieuTraHang: [line('phieu_tra_hang_id')], PhieuTraHang: [header()],
        VanDon: [{ _id: Q, phieu_tra_hang_id: D, trang_thai: 'shipping' }] });
    assert.ok((await f.inspect()).reasons.some(row => row.code === 'delivery_pending'));
});
test('pickup for another product on the same historical invoice is not this product\'s goods obligation', async () => {
    for (const returnedProduct of [P, Q]) for (const kind of ['hang_tra', 'hang_doi']) {
        const f = fixture({ CTHoaDonBanHang: [line('hoa_don_id')], HoaDonBanHang: [header({ da_tru_ton_kho: true })],
            CTPhieuTraHang: [{ _id: id(20), phieu_tra_hang_id: L, ct_hoa_don_id: returnedProduct === P ? E : id(21), hang_hoa_id: returnedProduct, loai_dong: kind }],
            PhieuTraHang: [header({ _id: L, hoa_don_id: D })],
            VanDon: [{ _id: id(22), hoa_don_id: D, phieu_tra_hang_id: L, loai_van_don: 'lay_hang_tra', trang_thai: 'shipping' }] });
        assert.equal((await f.inspect()).action, returnedProduct === P && kind === 'hang_tra' ? 'blocked' : 'deactivate');
    }
});
test('source groups retain dependencies and their product source draft still blocks', async () => {
    const f = fixture({ CTPhieuNhap: [line('phieu_nhap_id')], PhieuNhap: [header({ trang_thai: 'draft' })],
        PhieuNhapTongHop: [{ _id: Q, phieu_nguon_ids: [D, L], trang_thai: 'active' }] });
    const usage = await f.inspect(); assert.equal(usage.action, 'blocked'); assert.equal(usage.dependencies.PhieuNhapTongHop, 1);
});
test('private owner scope and invalid IDs fail before mutation; shared references in another store block globally', async () => {
    await assert.rejects(fixture().inspect({ storeId: B }), { status: 404 });
    await assert.rejects(fixture().inspect({ productId: 'invalid' }), { status: 400 });
    await assert.rejects(fixture().inspect({ storeId: '' }), { status: 403 });
    const f = fixture({ HangHoa: [{ _id: P, cua_hang_id: null }], CTPhieuNhap: [line('phieu_nhap_id')],
        PhieuNhap: [header({ cua_hang_id: B, kho_id: X, trang_thai: 'draft' })] });
    assert.match((await f.inspect()).message, /Cửa hàng B/);
});
test('direct inactive update uses same blockers, explicit inactive never deletes, omitted status stays inactive', async () => {
    const blocked = fixture({ TonKho: [stock(2)] });
    await assert.rejects(blocked.update({ trang_thai: 'inactive', ten_hang: 'Attempt' }), { code: 'product_blocked' });
    assert.equal(blocked.data.HangHoa[0].ten_hang, 'Hàng fixture');
    const f = fixture();
    assert.equal((await f.update({ trang_thai: 'inactive' })).action, 'deactivate'); assert.equal(f.data.HangHoa.length, 1);
    const cutoff = f.data.HangHoa[0].ngung_kinh_doanh_at;
    await f.update({ ten_hang: 'Renamed', cua_hang_id: B });
    assert.equal(f.data.HangHoa[0].trang_thai, 'inactive'); assert.equal(f.data.HangHoa[0].cua_hang_id, A);
    assert.deepEqual(f.data.HangHoa[0].ngung_kinh_doanh_at, cutoff);
    await f.update({ trang_thai: 'active' }); assert.equal(f.data.HangHoa[0].trang_thai, 'active'); assert.equal(f.data.HangHoa[0].ngung_kinh_doanh_at, null);
});
test('supplier fence precedes product fence and update callback runs atomically with both product versions', async () => {
    const f = fixture();
    let called = false;
    await f.update({ nha_cung_cap_id: Q, quan_ly_theo_lo: true }, { afterUpdate: async ({ previousProduct, updatedProduct, session }) => {
        assert.equal(previousProduct.quan_ly_theo_lo, false); assert.equal(updatedProduct.quan_ly_theo_lo, true);
        assert.equal(session.inTransaction(), true); called = true;
    } });
    assert.equal(called, true); assert.deepEqual(f.events.slice(0, 4), ['begin', 'store-fence', 'supplier-fence', 'product-fence']);
    await assert.rejects(f.update({ ten_hang: 'Rollback' }, { afterUpdate: () => { throw new Error('Lot failure'); } }), /Lot failure/);
    assert.equal(f.data.HangHoa[0].ten_hang, 'Hàng fixture');
});
test('transaction unsupported fails closed and never falls back to an unfenced delete', async () => {
    const f = fixture(); f.models.HangHoa.db.transaction = async () => { throw Object.assign(new Error('Transactions unsupported'), { code: 20 }); };
    await assert.rejects(f.remove(), { code: 'product_transaction_required', status: 503 });
    assert.equal(f.data.HangHoa.length, 1); assert.equal(f.events.length, 0);
});
test('schema discovery includes actual product refs and refs nested in arrays', async () => {
    assert.ok(schemaReferences(realModels.CTPhieuNhap.schema).some(row => row.target === 'HangHoa'));
    const schema = new mongoose.Schema({ items: [{ product: { type: mongoose.Schema.Types.ObjectId, ref: 'HangHoa' } }],
        legacy: [{ hang_hoa_id: mongoose.Schema.Types.ObjectId }] });
    assert.ok(schemaReferences(schema).some(row => row.path === 'items.product' && row.target === 'HangHoa'));
    assert.ok(schemaReferences(schema).some(row => row.path === 'legacy.hang_hoa_id' && row.target === 'HangHoa'));
    const f = fixture();
    f.models.NestedFixture = { schema, find: filter => query([{ _id: Q, items: [{ product: P }] }].filter(row => matches(row, filter))) };
    assert.equal((await createProductLifecycleService(f.models).inspectProductUsage({ productId: P, storeId: A })).action, 'deactivate');
});
test('read-only legacy attribute collections protect links stored with either BSON or legacy string IDs', async () => {
    const f = fixture();
    const probes = [];
    f.models.HangHoa.db.db = { collection(name) { return { find(filter) {
        probes.push({ name, filter });
        return { async toArray() { return name === 'hanghoathuoctinhs' ? [{ _id: Q, hang_hoa_id: P }] : []; } };
    } }; } };
    const usage = await f.inspect();
    assert.equal(usage.action, 'deactivate'); assert.equal(usage.dependencies.hanghoathuoctinhs, 1);
    assert.deepEqual(probes.map(row => row.name), ['hang_hoa_thuoc_tinh', 'hanghoathuoctinhs']);
    assert.equal(probes[0].filter.hang_hoa_id.$in[0]._bsontype, 'ObjectId'); assert.equal(probes[0].filter.hang_hoa_id.$in[1], P);
    assert.equal(f.events.length, 0, 'preview does not write or create a model');
});
test('confirmed allocation can follow a completed linked order without inventing an outstanding reservation', async () => {
    const f = fixture({ CTPhanBoHang: [line('phan_bo_hang_id', { so_luong: 2, so_luong_xuat_thuc_te: 0 })],
        PhanBoHang: [header({ trang_thai: 'confirmed', don_hang_id: Q })], DonHang: [{ _id: Q, trang_thai: 'completed', trang_thai_giao_hang: 'giao_du' }] });
    assert.equal((await f.inspect()).action, 'deactivate');
});
