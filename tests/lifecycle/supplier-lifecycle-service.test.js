const test = require('node:test');
const assert = require('node:assert/strict');
const { Mongoose } = require('mongoose');
const mongoose = new Mongoose();

// Compile production schemas against a disconnected instance. No .env, app
// bootstrap, MongoDB connection or live data is read by these fixtures.
const dbPath = require.resolve('../../models/db.model');
require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: { mongoose } };
const realModels = { ...require('../../models/kiot.model'), ...require('../../models/tamung.model') };
const { createSupplierLifecycleService, schemaReferences } = require('../../services/supplierLifecycle.service');
const { createSupplierMetricsFixture } = require('./supplier-metrics-fixture');
const id = n => String(n).padStart(24, '0');
const S = id(1), A = id(2), B = id(3), D = id(4), P = id(5), C = id(6);
const clone = value => JSON.parse(JSON.stringify(value));
const ref = value => String(value && value._id || value || '');
function values(row, path) {
    let list = [row];
    for (const part of path.split('.')) list = list.flatMap(value => Array.isArray(value) ? value.map(item => item && item[part]) : [value && value[part]]);
    return list.flat();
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
function query(data) { return { session() { return this; }, lean: async () => clone(data) }; }
function fixture(extra = {}, options = {}) {
    const data = { NhaCungCap: [{ _id: S, ten_ncc: 'NCC fixture', cua_hang_id: A, tong_no: 0, trang_thai: 'active' }],
        CuaHang: [{ _id: A, ten_cua_hang: 'Cửa hàng A' }, { _id: B, ten_cua_hang: 'Cửa hàng B' }], ...clone(extra) };
    const events = [], models = {};
    let active = null;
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
        async findOneAndUpdate(filter, update, settings) {
            const row = (data[name] || []).find(row => matches(row, filter));
            if (!row) return null;
            if (settings && settings.session) assert.equal(settings.session, active);
            if (update.$set) Object.assign(row, update.$set);
            if (update.$inc) for (const [key, value] of Object.entries(update.$inc)) row[key] = Number(row[key] || 0) + value;
            return clone(row);
        },
        async deleteOne(filter, settings) {
            assert.equal(settings.session, active); events.push('delete:' + name);
            const index = (data[name] || []).findIndex(row => matches(row, filter));
            if (index < 0) return { deletedCount: 0 };
            data[name].splice(index, 1); return { deletedCount: 1 };
        }
    };
    const finance = {
        async lockSupplierForWrite(params) {
            assert.equal(params.session, active); assert.equal(params.requireActive, false); events.push('supplier-fence');
            const row = data.NhaCungCap.find(row => ref(row._id) === ref(params.supplierId) && (!row.cua_hang_id || ref(row.cua_hang_id) === ref(params.storeId)));
            if (!row) throw Object.assign(new Error('Not found'), { status: 404 }); return clone(row);
        },
        async loadPurchaseSourceBalances(ids, storeId, { session } = {}) {
            events.push('balances:' + storeId);
            if (session) assert.equal(session, active);
            return clone((data.PhieuNhap || []).filter(row => ids.some(value => ref(value) === ref(row._id)) && ref(row.cua_hang_id) === ref(storeId)));
        },
        remainingSupplierReturn: row => Number(row.ncc_con_phai_tra || 0),
        async loadContainerPaymentTotals(rows) { return new Map(rows.map(row => [ref(row._id), Number(row.fixture_paid || 0)])); },
        async loadContainerReturnTotals(rows) { return new Map(rows.map(row => [ref(row._id), Number(row.fixture_returned || 0)])); },
        aggregateSupplierPurchaseTotals: createSupplierMetricsFixture(data),
        ...options.finance
    };
    const service = createSupplierLifecycleService(models, finance);
    return { data, events, ...service, inspect: args => service.inspectSupplierUsage({ supplierId: S, storeId: A, ...args }),
        remove: () => service.mutateSupplier({ supplierId: S, storeId: A }),
        update: payload => service.mutateSupplier({ supplierId: S, storeId: A, operation: 'update', payload }) };
}

test('unused supplier can be hard deleted, including an actually unused shared supplier', async () => {
    for (const owner of [A, null]) {
        const f = fixture({ NhaCungCap: [{ _id: S, ten_ncc: 'New supplier', cua_hang_id: owner, trang_thai: 'active' }] });
        assert.equal((await f.inspect()).canDelete, true);
        assert.equal((await f.remove()).action, 'delete'); assert.equal(f.data.NhaCungCap.length, 0);
        assert.deepEqual(f.events.slice(0, 2), ['begin', 'supplier-fence']);
    }
});
test('addresses, products, lots and even cancelled references preserve hard-delete protection', async () => {
    for (const name of ['DiaChiNcc', 'HangHoa', 'LoHang', 'CongNoNhaCungCap']) {
        const f = fixture({ [name]: [{ _id: D, nha_cung_cap_id: S, cua_hang_id: A, trang_thai: 'cancelled' }] });
        const usage = await f.inspect(); assert.equal(usage.canDelete, false, name); assert.equal(usage.action, 'deactivate', name);
        assert.equal((await f.remove()).action, 'deactivate'); assert.equal(f.data[name].length, 1);
    }
});
test('completed paid purchase permits inactive and retains all old links', async () => {
    const f = fixture({ PhieuNhap: [{ _id: D, nha_cung_cap_id: S, cua_hang_id: A, trang_thai: 'completed', con_no_ncc: 0 }] });
    assert.equal((await f.remove()).action, 'deactivate'); assert.equal(f.data.NhaCungCap[0].trang_thai, 'inactive');
    assert.equal(f.data.PhieuNhap[0].nha_cung_cap_id, S);
});
test('stored historical purchase total prevents hard delete even when legacy source rows are absent', async () => {
    const f = fixture({ NhaCungCap: [{ _id: S, cua_hang_id: A, ten_ncc: 'Legacy supplier', trang_thai: 'active', tong_no: 0, tong_mua: 100000 }] });
    const usage = await f.inspect();
    assert.equal(usage.action, 'deactivate'); assert.equal(usage.canDelete, false);
    assert.equal(usage.canDeactivate, true); assert.equal(usage.dependencies.stored_purchase_history, 1);
    assert.equal(usage.reasons.length, 0, 'Historical purchase total is usage evidence, not outstanding debt');
    assert.equal((await f.remove()).action, 'deactivate');
    assert.equal(f.data.NhaCungCap.length, 1); assert.equal(f.data.NhaCungCap[0].tong_mua, 100000);
});
test('supplier goods and containers remaining in stock do not block inactive', async () => {
    const f = fixture({ HangHoa: [{ _id: P, nha_cung_cap_id: S }], LoHang: [{ _id: D, nha_cung_cap_id: S, so_luong_con_lai: 500 }],
        TonKho: [{ _id: C, hang_hoa_id: P, so_luong: 500 }], VatChua: [{ _id: id(7), cua_hang_id: A, so_luong_ton: 20 }] });
    assert.equal((await f.inspect()).action, 'deactivate'); assert.equal((await f.remove()).action, 'deactivate');
    assert.equal(f.data.TonKho[0].so_luong, 500);
});
test('master debt and payable source balances block independently', async () => {
    const f = fixture({ NhaCungCap: [{ _id: S, cua_hang_id: A, tong_no: 2000000 }],
        PhieuNhap: [{ _id: D, nha_cung_cap_id: S, cua_hang_id: A, trang_thai: 'completed', con_no_ncc: 2000000 }] });
    const usage = await f.inspect();
    assert.ok(usage.reasons.some(row => row.code === 'supplier_debt')); assert.ok(usage.reasons.some(row => row.code === 'purchase_payable'));
    await assert.rejects(f.remove(), { code: 'supplier_blocked' }); assert.equal(f.data.NhaCungCap[0].trang_thai, undefined);
});
test('advance cannot net against an unpaid source to make supplier eligible', async () => {
    const f = fixture({ PhieuNhap: [{ _id: D, nha_cung_cap_id: S, cua_hang_id: A, trang_thai: 'completed', con_no_ncc: 2000000 }],
        PhieuTamUng: [{ _id: P, nha_cung_cap_id: S, cua_hang_id: A, trang_thai: 'active', con_lai: 2000000 }] });
    const usage = await f.inspect(); assert.equal(usage.action, 'blocked');
    assert.ok(usage.reasons.some(row => row.code === 'advance_pending')); assert.ok(usage.reasons.some(row => row.code === 'purchase_payable'));
});
test('completed return with remaining supplier refund blocks', async () => {
    const f = fixture({ PhieuTraHangNhap: [{ _id: D, nha_cung_cap_id: S, cua_hang_id: A, trang_thai: 'completed', ncc_con_phai_tra: 50 }] });
    assert.ok((await f.inspect()).reasons.some(row => row.code === 'supplier_refund'));
});
for (const name of ['PhieuNhap', 'PhieuTraHangNhap']) test(name + ' draft blocks but trashed/cancelled history alone does not', async () => {
    for (const status of ['draft', 'pending']) assert.equal((await fixture({ [name]: [{ _id: D, nha_cung_cap_id: S, trang_thai: status }] }).inspect()).action, 'blocked');
    for (const extra of [{ trang_thai: 'cancelled' }, { trang_thai: 'draft', trang_thai_du_lieu: 'inactive' }]) {
        assert.equal((await fixture({ [name]: [{ _id: D, nha_cung_cap_id: S, ...extra }] }).inspect()).action, 'deactivate');
    }
});
test('purchase group follows source IDs even when source lacks direct supplier link', async () => {
    const f = fixture({ PhieuNhapTongHop: [{ _id: C, nha_cung_cap_id: S, cua_hang_id: A, trang_thai: 'active', phieu_nguon_ids: [D, P] }],
        PhieuNhap: [{ _id: D, cua_hang_id: A, trang_thai: 'draft' }, { _id: P, cua_hang_id: A, trang_thai: 'completed', con_no_ncc: 0 }] });
    assert.ok((await f.inspect()).reasons.some(row => row.code === 'purchase_pending'));
});
test('missing group sources fail closed and return-group draft child blocks', async () => {
    assert.equal((await fixture({ PhieuNhapTongHop: [{ _id: C, nha_cung_cap_id: S, trang_thai: 'active', phieu_nguon_ids: [D, P] }] }).inspect()).action, 'blocked');
    const f = fixture({ PhieuTraHangTongHop: [{ _id: C, nha_cung_cap_id: S, cua_hang_id: A, trang_thai: 'active' }],
        PhieuTraHangNhap: [{ _id: D, phieu_tra_tong_hop_id: C, cua_hang_id: A, trang_thai: 'draft' }] });
    assert.ok((await f.inspect()).reasons.some(row => row.code === 'return_pending'));
});
test('polymorphic supplier container draft blocks', async () => {
    const f = fixture({ NhapVatChua: [{ _id: D, doi_tuong_type: 'nha_cung_cap', doi_tuong_id: S, cua_hang_id: A, trang_thai: 'draft' }] });
    assert.ok((await f.inspect()).reasons.some(row => row.code === 'container_document_pending'));
});
test('manual container payable uses actual paid and return totals independently', async () => {
    const f = fixture({ NhapVatChua: [{ _id: D, doi_tuong_type: 'nha_cung_cap', doi_tuong_id: S, cua_hang_id: A,
        source_type: 'manual', trang_thai: 'active', tong_tien: 100, fixture_paid: 50, fixture_returned: 25 }] });
    const usage = await f.inspect(); assert.ok(usage.reasons.some(row => row.code === 'container_payable')); assert.match(usage.message, /25đ/);
});
test('manual container refund stays blocked until actual completed incoming money exists', async () => {
    const base = { _id: D, doi_tuong_type: 'nha_cung_cap', doi_tuong_id: S, cua_hang_id: A, source_type: 'manual', loai_xuat: 'tra_hang_nhap', trang_thai: 'active', tong_tien: 100, ma_xuat_vat_chua: 'XVC' };
    assert.ok((await fixture({ XuatVatChua: [base] }).inspect()).reasons.some(row => row.code === 'container_refund'));
    const f = fixture({ XuatVatChua: [base], PhieuThuChi: [{ _id: P, cua_hang_id: A, ma_chung_tu_goc: 'XVC', loai_phieu: 'thu', trang_thai: 'paid', gia_tri: 100 }] });
    assert.equal((await f.inspect()).action, 'deactivate');
});
test('waiting refund/payment is blocked without counting it as completed cash', async () => {
    const f = fixture({ PhieuThuChi: [{ _id: D, nha_cung_cap_id: S, cua_hang_id: A, loai_phieu: 'thu', trang_thai: 'pending', gia_tri: 100 }] });
    assert.ok((await f.inspect()).reasons.some(row => row.code === 'receipt_pending'));
});
test('shared supplier scans each actual store and reports the foreign-store obligation', async () => {
    const f = fixture({ NhaCungCap: [{ _id: S, cua_hang_id: null, tong_no: 0 }], PhieuNhap: [
        { _id: D, nha_cung_cap_id: S, cua_hang_id: A, trang_thai: 'completed', con_no_ncc: 0 },
        { _id: P, nha_cung_cap_id: S, cua_hang_id: B, trang_thai: 'completed', con_no_ncc: 100 }
    ] });
    const usage = await f.inspect(); assert.equal(usage.shared, true); assert.match(usage.message, /Cửa hàng B/);
    assert.ok(f.events.includes('balances:' + A)); assert.ok(f.events.includes('balances:' + B));
    await assert.rejects(f.remove(), { code: 'supplier_blocked' });
});
test('standalone legacy ledger debt blocks when the stored supplier counter is zero', async () => {
    const f = fixture({ CongNoNhaCungCap: [{ _id: D, nha_cung_cap_id: S, cua_hang_id: A, loai: 'tang_no', so_tien: 2000000 }] });
    const usage = await f.inspect();
    assert.equal(usage.action, 'blocked');
    assert.ok(usage.reasons.some(row => row.code === 'supplier_store_ledger_debt' && row.amount === 2000000));
    await assert.rejects(f.remove(), { code: 'supplier_blocked' });
});
test('shared standalone adjustments in opposite stores cannot net to zero', async () => {
    const f = fixture({ NhaCungCap: [{ _id: S, cua_hang_id: null, tong_no: 0 }], GiaoDichCongNoNhaCungCap: [
        { _id: D, nha_cung_cap_id: S, cua_hang_id: A, trang_thai: 'active', loai_giao_dich: 'dieu_chinh_tang', huong_cong_no: 'tang_no', gia_tri: 2000000 },
        { _id: P, nha_cung_cap_id: S, cua_hang_id: B, trang_thai: 'active', loai_giao_dich: 'dieu_chinh_giam', huong_cong_no: 'giam_no', gia_tri: 2000000 }
    ] });
    const usage = await f.inspect();
    assert.ok(usage.reasons.some(row => row.code === 'supplier_store_ledger_debt' && row.storeIds.includes(A)));
    assert.ok(usage.reasons.some(row => row.code === 'supplier_store_ledger_credit' && row.storeIds.includes(B)));
    assert.match(usage.message, /Cửa hàng A/); assert.match(usage.message, /Cửa hàng B/);
});
test('standalone negative credit requires reconciliation despite the existing UI zero clamp', async () => {
    const f = fixture({ CongNoNhaCungCap: [{ _id: D, nha_cung_cap_id: S, cua_hang_id: A, loai: 'giam_no', so_tien: 100 }] });
    const usage = await f.inspect();
    assert.ok(usage.reasons.some(row => row.code === 'supplier_store_ledger_credit' && row.amount === -100));
    assert.ok(usage.limitations.some(message => message.includes('Số dư âm')));
});
test('settled standalone adjustments within the same store retain history without blocking', async () => {
    const f = fixture({ CongNoNhaCungCap: [
        { _id: D, nha_cung_cap_id: S, cua_hang_id: A, loai: 'tang_no', so_tien: 100 },
        { _id: P, nha_cung_cap_id: S, cua_hang_id: A, loai: 'giam_no', so_tien: 100 }
    ] });
    assert.equal((await f.inspect()).action, 'deactivate');
});
test('canonical metrics avoid double-counting source-linked ledgers and payment paths', async () => {
    const f = fixture({ PhieuNhap: [{ _id: D, nha_cung_cap_id: S, cua_hang_id: A, trang_thai: 'completed', con_no_ncc: 0 }],
        CongNoNhaCungCap: [
            { _id: P, nha_cung_cap_id: S, cua_hang_id: A, phieu_nhap_id: D, loai: 'tang_no', so_tien: 1000000 },
            { _id: id(7), nha_cung_cap_id: S, cua_hang_id: A, loai: 'thanh_toan', so_tien: 1000000 }
        ], GiaoDichCongNoNhaCungCap: [
            { _id: C, nha_cung_cap_id: S, cua_hang_id: A, trang_thai: 'active', phieu_nhap_id: D, loai_giao_dich: 'nhap_hang', huong_cong_no: 'tang_no', gia_tri: 1000000 },
            { _id: id(8), nha_cung_cap_id: S, cua_hang_id: A, trang_thai: 'active', loai_giao_dich: 'thanh_toan', huong_cong_no: 'giam_no', gia_tri: 1000000 }
        ] });
    assert.equal((await f.inspect()).action, 'deactivate');
});
test('standalone ledger without an owner store fails closed instead of treating zero counter as settled', async () => {
    const f = fixture({ CongNoNhaCungCap: [{ _id: D, nha_cung_cap_id: S, loai: 'tang_no', so_tien: 100 }] });
    assert.ok((await f.inspect()).reasons.some(row => row.code === 'supplier_ledger_scope_unresolved'));
});
test('canonical metrics session covers queries, aggregates, source lookups and container payments', async () => {
    const session = { inTransaction: () => true }, reads = [];
    const data = { NhapVatChua: [{ _id: D, doi_tuong_type: 'nha_cung_cap', doi_tuong_id: S, cua_hang_id: A,
        source_type: 'manual', trang_thai: 'active', tong_tien: 100, fixture_paid: 100 }],
        XuatVatChua: [{ _id: P, doi_tuong_type: 'nha_cung_cap', doi_tuong_id: S, cua_hang_id: A,
            source_type: 'manual', source_id: D, trang_thai: 'active', tong_tien: 10 }] };
    const canonical = createSupplierMetricsFixture(data, reads, value => assert.equal(value, session));
    const totals = await canonical(A, [S], { session, includeSignedBalance: true });
    assert.equal(totals[S].tong_no, 0); assert.equal(totals[S].signed_tong_no, -10);
    assert.equal(totals[S].signed_standalone_debt, 0, 'Completed source-return credits have their own refund checks');
    for (const model of ['PhieuNhap', 'PhieuTraHangNhap', 'CongNoNhaCungCap', 'GiaoDichCongNoNhaCungCap', 'NhapVatChua', 'XuatVatChua', 'container-payment-totals']) assert.ok(reads.some(row => row.model === model), model);
    const legacy = await createSupplierMetricsFixture(data)(A, [S]);
    assert.equal(Object.hasOwn(legacy[S], 'signed_tong_no'), false);
    assert.equal(Object.hasOwn(legacy[S], 'signed_standalone_debt'), false);
});
test('private foreign supplier, malformed IDs and missing working store cannot be inspected/mutated', async () => {
    const f = fixture();
    await assert.rejects(f.inspect({ storeId: B }), { code: 'supplier_not_found' });
    await assert.rejects(f.inspect({ supplierId: 'bad' }), { code: 'supplier_invalid' });
    await assert.rejects(f.inspect({ storeId: '' }), { code: 'supplier_forbidden' });
});
test('stock/data ownership of another supplier never affects the selected unused supplier', async () => {
    const f = fixture({ PhieuNhap: [{ _id: D, nha_cung_cap_id: P, cua_hang_id: A, trang_thai: 'draft' }] });
    assert.equal((await f.inspect()).action, 'delete');
});
test('active to inactive update shares the same blocker checks and rolls back', async () => {
    const f = fixture({ PhieuNhap: [{ _id: D, nha_cung_cap_id: S, trang_thai: 'draft' }] });
    await assert.rejects(f.update({ ten_ncc: 'Edited', trang_thai: 'inactive' }), { code: 'supplier_blocked' });
    assert.equal(f.data.NhaCungCap[0].ten_ncc, 'NCC fixture'); assert.equal(f.data.NhaCungCap[0].trang_thai, 'active');
    assert.ok(f.events.includes('rollback'));
});
test('name-only edit, inactive metadata and reactivation preserve normal behavior and protect balances/scope', async () => {
    const f = fixture({ NhaCungCap: [{ _id: S, cua_hang_id: A, trang_thai: 'inactive', tong_no: 10 }] });
    await f.update({ ten_ncc: 'Edited', tong_no: 0, cua_hang_id: B });
    assert.equal(f.data.NhaCungCap[0].trang_thai, 'inactive'); assert.equal(f.data.NhaCungCap[0].tong_no, 10); assert.equal(f.data.NhaCungCap[0].cua_hang_id, A);
    await f.update({ trang_thai: 'inactive', ten_ncc: 'Edited again' });
    await f.update({ trang_thai: 'active' }); assert.equal(f.data.NhaCungCap[0].trang_thai, 'active'); assert.equal(f.events.length, 0);
});
test('inactive supplier with historical references cannot later be hard deleted', async () => {
    const f = fixture({ NhaCungCap: [{ _id: S, cua_hang_id: null, trang_thai: 'inactive' }], DiaChiNcc: [{ _id: D, nha_cung_cap_id: S }] });
    assert.equal((await f.remove()).action, 'deactivate'); assert.equal(f.data.NhaCungCap.length, 1);
});
test('new financial pending statuses and textual internal recipient are included', async () => {
    const f = fixture({ PhieuTamUng: [{ _id: D, nha_cung_cap_id: S, trang_thai: 'pending', con_lai: 0 }],
        PhieuXuatNoiBo: [{ _id: P, cua_hang_id: A, loai_nguoi_nhan: 'nha_cung_cap', nguoi_nhan: 'NCC fixture', trang_thai: 'draft' }] });
    const usage = await f.inspect(); assert.ok(usage.reasons.some(row => row.code === 'financial_document_pending'));
    assert.ok(usage.reasons.some(row => row.code === 'internal_issue_pending')); assert.ok(usage.limitations.length);
});
test('renamed supplier keeps completed/cancelled orphan recipient history without assigning a supplier ID', async () => {
    for (const status of ['completed', 'cancelled']) {
        const f = fixture({ NhaCungCap: [{ _id: S, cua_hang_id: A, ten_ncc: 'Tên NCC mới', created_at: '2025-01-01T00:00:00Z' }],
            PhieuXuatNoiBo: [{ _id: D, cua_hang_id: A, loai_nguoi_nhan: 'nha_cung_cap', nguoi_nhan: 'Tên NCC cũ', trang_thai: status, created_at: '2025-06-01T00:00:00Z' }] });
        const usage = await f.inspect();
        assert.equal(usage.action, 'deactivate'); assert.equal(usage.canDelete, false);
        assert.equal(usage.dependencies.unresolved_supplier_recipients, 1);
        assert.equal(usage.reasons.length, 0); assert.ok(usage.limitations.some(message => message.includes('chưa khớp danh tính')));
        assert.equal((await f.remove()).action, 'deactivate');
        assert.equal(f.data.PhieuXuatNoiBo[0].nguoi_nhan, 'Tên NCC cũ');
        assert.equal(Object.hasOwn(f.data.PhieuXuatNoiBo[0], 'nha_cung_cap_id'), false);
    }
});
test('a new mistaken supplier after an older text-only voucher stays deletable, including a reused label', async () => {
    for (const label of ['Tên NCC cũ không rõ', 'NCC fixture']) {
        const f = fixture({ NhaCungCap: [{ _id: S, cua_hang_id: A, ten_ncc: 'NCC fixture', created_at: '2026-11-30T01:00:00Z' }],
            PhieuXuatNoiBo: [{ _id: D, cua_hang_id: A, loai_nguoi_nhan: 'nha_cung_cap', nguoi_nhan: label, trang_thai: 'completed', created_at: '2025-01-01T00:00:00Z' }] });
        assert.equal((await f.inspect()).action, 'delete'); assert.equal((await f.remove()).action, 'delete');
        assert.equal(f.data.PhieuXuatNoiBo.length, 1, 'The old voucher is preserved independently');
    }
});
test('unfinished orphan recipient after supplier creation blocks both delete and inactive update', async () => {
    const f = fixture({ NhaCungCap: [{ _id: S, cua_hang_id: A, ten_ncc: 'Tên mới', trang_thai: 'active', created_at: '2025-01-01T00:00:00Z' }],
        PhieuXuatNoiBo: [{ _id: D, cua_hang_id: A, loai_nguoi_nhan: 'nha_cung_cap', nguoi_nhan: 'Tên không xác minh', trang_thai: 'draft', created_at: '2025-06-01T00:00:00Z' }] });
    const usage = await f.inspect();
    assert.ok(usage.reasons.some(row => row.code === 'supplier_recipient_unresolved'));
    await assert.rejects(f.remove(), { code: 'supplier_blocked' });
    await assert.rejects(f.update({ trang_thai: 'inactive' }), { code: 'supplier_blocked' });
    assert.equal(f.data.NhaCungCap[0].trang_thai, 'active');
});
test('missing supplier/voucher timestamps cannot prove an orphan label predates the supplier', async () => {
    for (const missing of ['supplier', 'voucher']) {
        const f = fixture({ NhaCungCap: [{ _id: S, cua_hang_id: A, ten_ncc: 'Tên mới', ...(missing === 'supplier' ? {} : { created_at: '2025-01-01T00:00:00Z' }) }],
            PhieuXuatNoiBo: [{ _id: D, cua_hang_id: A, loai_nguoi_nhan: 'nha_cung_cap', nguoi_nhan: 'Tên cũ', trang_thai: 'completed', ...(missing === 'voucher' ? {} : { created_at: '2025-06-01T00:00:00Z' }) }] });
        assert.equal((await f.inspect()).action, 'deactivate');
    }
});
test('a label resolved to another accessible supplier is not treated as an orphan of this supplier', async () => {
    const f = fixture({ NhaCungCap: [
        { _id: S, cua_hang_id: A, ten_ncc: 'NCC mới', created_at: '2025-01-01T00:00:00Z' },
        { _id: P, cua_hang_id: A, ten_cong_ty: 'Công ty có danh tính' }
    ], PhieuXuatNoiBo: [{ _id: D, cua_hang_id: A, loai_nguoi_nhan: 'nha_cung_cap', nguoi_nhan: 'Công ty có danh tính', trang_thai: 'draft', created_at: '2025-06-01T00:00:00Z' }] });
    assert.equal((await f.inspect()).action, 'delete');
});
test('private supplier orphan-label checks stay inside its owner store', async () => {
    const f = fixture({ NhaCungCap: [{ _id: S, cua_hang_id: A, ten_ncc: 'NCC fixture', created_at: '2025-01-01T00:00:00Z' }],
        PhieuXuatNoiBo: [{ _id: D, cua_hang_id: B, loai_nguoi_nhan: 'nha_cung_cap', nguoi_nhan: 'Tên không rõ', trang_thai: 'draft', created_at: '2025-06-01T00:00:00Z' }] });
    assert.equal((await f.inspect()).action, 'delete');
});
test('shared supplier orphan-label checks include another store and respect that store supplier access', async () => {
    const base = { NhaCungCap: [
        { _id: S, cua_hang_id: null, ten_ncc: 'NCC dùng chung', created_at: '2025-01-01T00:00:00Z' },
        { _id: P, cua_hang_id: A, ten_ncc: 'Tên nhận chỉ thuộc A' }
    ], PhieuXuatNoiBo: [{ _id: D, cua_hang_id: B, loai_nguoi_nhan: 'nha_cung_cap', nguoi_nhan: 'Tên nhận chỉ thuộc A', trang_thai: 'draft', created_at: '2025-06-01T00:00:00Z' }] };
    const usage = await fixture(base).inspect();
    assert.ok(usage.reasons.some(row => row.code === 'supplier_recipient_unresolved' && row.storeIds.includes(B)));
    assert.match(usage.message, /Cửa hàng B/);
    base.NhaCungCap[1].cua_hang_id = B;
    assert.equal((await fixture(base).inspect()).action, 'delete', 'A current accessible identity resolves the recipient label');
});
test('real supplier reference discovery includes master data, receipts, purchase groups and nested allocations', () => {
    const refs = Object.entries(realModels).filter(([, Model]) => schemaReferences(Model.schema).some(path => path.target === 'NhaCungCap')).map(([name]) => name);
    for (const name of ['HangHoa', 'LoHang', 'DiaChiNcc', 'PhieuNhap', 'PhieuNhapTongHop', 'PhieuTraHangTongHop', 'PhieuThuChi', 'PhieuTamUng']) assert.ok(refs.includes(name), name);
    assert.equal(mongoose.connection.readyState, 0);
});
