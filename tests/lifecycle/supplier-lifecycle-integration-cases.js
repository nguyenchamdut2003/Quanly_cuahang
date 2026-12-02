const assert = require('node:assert/strict');

// Called only by the existing harness, which owns a fresh random-port mongod.
// Never connect using the application's environment or URI.
module.exports = async function runSupplierCases({ models, isolated, advanceModels, store, otherStore, test, deferred, sleep }) {
    const service = require('../../services/supplierLifecycle.service').createSupplierLifecycleService(isolated.models);
    let sequence = 0;
    const code = prefix => 'NCC_LIFE_' + prefix + '_' + (++sequence);
    const supplier = (extra = {}) => models.NhaCungCap.create({ ma_ncc: code('NCC'), ten_ncc: code('Tên'), cua_hang_id: store._id, ...extra });
    const warehouse = owner => models.Kho.create({ cua_hang_id: owner._id, ma_kho: code('KHO'), ten_kho: 'Kho kiểm thử NCC' });
    const inspect = (row, owner = store) => service.inspectSupplierUsage({ supplierId: row._id, storeId: owner._id });
    const remove = (row, owner = store) => service.mutateSupplier({ supplierId: row._id, storeId: owner._id, operation: 'remove' });
    const update = (row, payload, owner = store) => service.mutateSupplier({ supplierId: row._id, storeId: owner._id, operation: 'update', payload });
    const blocked = work => assert.rejects(work, { code: 'supplier_blocked' });
    async function purchase(row, extra = {}, owner = store, session) {
        const kho = await warehouse(owner);
        return models.PhieuNhap.create([{ ma_phieu_nhap: code('PN'), cua_hang_id: owner._id, kho_id: kho._id,
            nha_cung_cap_id: row._id, trang_thai: 'completed', can_tra_ncc: 0, ...extra }], { session }).then(rows => rows[0]);
    }

    await test('supplier: unused private and shared NCC delete permanently', async () => {
        for (const extra of [{}, { cua_hang_id: null }]) {
            const row = await supplier(extra);
            assert.equal((await inspect(row)).action, 'delete');
            assert.equal((await remove(row)).action, 'delete');
            assert.equal(await models.NhaCungCap.findById(row._id), null);
        }
    });
    await test('supplier: address and product dependencies survive and force inactive', async () => {
        const row = await supplier();
        await models.DiaChiNcc.create({ nha_cung_cap_id: row._id, ma_dia_chi: code('DC'), loai_dia_chi: 'khac', trang_thai: 'inactive' });
        await models.HangHoa.create({ cua_hang_id: store._id, nha_cung_cap_id: row._id, ma_hang: code('HH'), ten_hang: 'Hàng của NCC' });
        assert.equal((await remove(row)).action, 'deactivate');
        assert.equal(await models.DiaChiNcc.countDocuments({ nha_cung_cap_id: row._id }), 1);
        assert.equal(await models.HangHoa.countDocuments({ nha_cung_cap_id: row._id }), 1);
        assert.equal((await remove(row)).action, 'deactivate', 'Inactive history must never become hard-delete eligible');
    });
    await test('supplier: fully paid purchases and positive goods stock allow inactive; sales stock still works', async () => {
        const row = await supplier(); const doc = await purchase(row, { can_tra_ncc: 1000, da_tra_ncc: 1000, con_no_ncc: 0 });
        const product = await models.HangHoa.create({ cua_hang_id: store._id, nha_cung_cap_id: row._id, ma_hang: code('HH'), ten_hang: 'Hàng còn tồn' });
        const lot = await models.LoHang.create({ cua_hang_id: store._id, kho_id: doc.kho_id, nha_cung_cap_id: row._id,
            hang_hoa_id: product._id, phieu_nhap_id: doc._id, ma_lo: code('LO'), so_luong_con_lai: 10 });
        await models.TonKho.create({ cua_hang_id: store._id, kho_id: doc.kho_id, hang_hoa_id: product._id, so_luong: 10 });
        assert.equal((await remove(row)).action, 'deactivate');
        await models.TonKho.updateOne({ kho_id: doc.kho_id, hang_hoa_id: product._id }, { $inc: { so_luong: -1 } });
        await models.LoHang.updateOne({ _id: lot._id }, { $inc: { so_luong_con_lai: -1 } });
        assert.equal((await models.LoHang.findById(lot._id)).so_luong_con_lai, 9);
        const history = await models.PhieuNhap.findById(doc._id).populate('nha_cung_cap_id');
        assert.equal(history.nha_cung_cap_id.trang_thai, 'inactive');
    });
    await test('supplier: net master debt zero does not offset unpaid PN against unused advances', async () => {
        const row = await supplier({ tong_no: 0 });
        await purchase(row, { can_tra_ncc: 2000000, da_tra_ncc: 0 });
        await advanceModels.PhieuTamUng.create({ cua_hang_id: store._id, loai_doi_tuong: 'nha_cung_cap', nha_cung_cap_id: row._id,
            ma_phieu: code('TU'), so_tien: 2000000 });
        const usage = await inspect(row);
        for (const type of ['purchase_payable', 'advance_pending']) assert.ok(usage.reasons.some(reason => reason.code === type), type);
        await blocked(remove(row)); await blocked(update(row, { trang_thai: 'inactive' }));
    });
    await test('supplier: unpaid return and temporary purchase/return sources block', async () => {
        const row = await supplier(); const doc = await purchase(row, { trang_thai: 'draft' });
        await models.PhieuTraHangNhap.create({ ma_phieu_tra_nhap: code('THN'), cua_hang_id: store._id, kho_id: doc.kho_id,
            nha_cung_cap_id: row._id, phieu_nhap_id: doc._id, trang_thai: 'completed', ncc_can_tra: 500, ncc_con_phai_tra: 500 });
        await models.PhieuTraHangNhap.create({ ma_phieu_tra_nhap: code('DRAFT_THN'), cua_hang_id: store._id, kho_id: doc.kho_id,
            nha_cung_cap_id: row._id, phieu_nhap_id: doc._id, trang_thai: 'draft' });
        const usage = await inspect(row);
        for (const type of ['purchase_pending', 'return_pending', 'supplier_refund']) assert.ok(usage.reasons.some(reason => reason.code === type), type);
        await blocked(remove(row));
    });
    await test('supplier: GPN/THG retain pending source obligations', async () => {
        const row = await supplier(); const first = await purchase(row, { trang_thai: 'draft' });
        const second = await models.PhieuNhap.create({ ma_phieu_nhap: code('PN2'), cua_hang_id: store._id, kho_id: first.kho_id,
            nha_cung_cap_id: row._id, trang_thai: 'completed' });
        const group = await models.PhieuNhapTongHop.create({ ma_phieu_tong_hop: code('GPN'), cua_hang_id: store._id,
            kho_id: first.kho_id, nha_cung_cap_id: row._id, phieu_nguon_ids: [first._id, second._id], nguoi_tao_id: new isolated.Types.ObjectId() });
        const returnGroup = await models.PhieuTraHangTongHop.create({ ma_phieu_tra_tong_hop: code('THG'), cua_hang_id: store._id,
            kho_id: first.kho_id, nha_cung_cap_id: row._id, phieu_nhap_tong_hop_id: group._id, nguoi_tao_id: new isolated.Types.ObjectId() });
        await models.PhieuTraHangNhap.create({ ma_phieu_tra_nhap: code('THN'), cua_hang_id: store._id,
            kho_id: first.kho_id, nha_cung_cap_id: row._id, phieu_tra_tong_hop_id: returnGroup._id, trang_thai: 'draft' });
        await blocked(remove(row));
        assert.ok(await models.PhieuNhapTongHop.exists({ _id: group._id }));
        assert.ok(await models.PhieuTraHangTongHop.exists({ _id: returnGroup._id }));
    });
    await test('supplier: shared supplier checks other stores; private supplier rejects foreign access', async () => {
        const shared = await supplier({ cua_hang_id: null });
        await purchase(shared, { can_tra_ncc: 750, da_tra_ncc: 0 }, otherStore);
        const usage = await inspect(shared);
        assert.ok(usage.relatedStoreIds.includes(String(otherStore._id)));
        assert.ok(usage.reasons.some(reason => (reason.storeIds || []).includes(String(otherStore._id))));
        await blocked(remove(shared));
        const privateRow = await supplier({ cua_hang_id: otherStore._id });
        await assert.rejects(remove(privateRow), error => [403, 404].includes(error.status || error.statusCode));
        assert.equal((await models.NhaCungCap.findById(privateRow._id)).trang_thai, 'active');
    });
    await test('supplier: manual container money and waiting refund receipts block separately', async () => {
        const row = await supplier();
        await models.NhapVatChua.create({ ma_nhap_vat_chua: code('NVC'), cua_hang_id: store._id, source_type: 'manual',
            doi_tuong_type: 'nha_cung_cap', doi_tuong_id: row._id, loai_nhap: 'mua_moi', tong_tien: 100,
            items: [{ vat_chua_id: new isolated.Types.ObjectId(), so_luong: 1 }] });
        await models.PhieuThuChi.create({ ma_phieu: code('WAIT_REFUND'), cua_hang_id: store._id, nha_cung_cap_id: row._id,
            loai_phieu: 'thu', trang_thai: 'pending', gia_tri: 200 });
        const usage = await inspect(row);
        assert.ok(usage.reasons.some(reason => reason.code === 'container_payable'));
        assert.ok(usage.reasons.some(reason => reason.code === 'receipt_pending'));
        await blocked(remove(row));
    });
    await test('supplier: inactive rejects new PN, THN, advances, money, batch and indirect references', async () => {
        const row = await supplier(); const doc = await purchase(row);
        await remove(row);
        const unavailable = work => assert.rejects(work, error => ['SUPPLIER_UNAVAILABLE', 'SUPPLIER_INACTIVE'].includes(error.code));
        const base = { cua_hang_id: store._id, kho_id: doc.kho_id, nha_cung_cap_id: row._id };
        await unavailable(models.PhieuNhap.create({ ...base, ma_phieu_nhap: code('LATE_PN') }));
        await unavailable(models.PhieuTraHangNhap.create({ ...base, ma_phieu_tra_nhap: code('LATE_THN') }));
        await unavailable(advanceModels.PhieuTamUng.create({ cua_hang_id: store._id, nha_cung_cap_id: row._id, ma_phieu: code('LATE_TU'),
            loai_doi_tuong: 'nha_cung_cap', so_tien: 1 }));
        await unavailable(models.PhieuThuChi.create({ cua_hang_id: store._id, nha_cung_cap_id: row._id, ma_phieu: code('LATE_MONEY') }));
        await unavailable(models.CTPhieuNhap.create({ phieu_nhap_id: doc._id, hang_hoa_id: new isolated.Types.ObjectId(), so_luong: 1 }));
        await unavailable(models.PhieuNhap.insertMany([{ ...base, ma_phieu_nhap: code('LATE_BATCH') }]));
        await unavailable(models.PhieuNhap.bulkWrite([{ insertOne: { document: { ...base, ma_phieu_nhap: code('LATE_BULK') } } }]));
        await update(row, { ten_ncc: 'Chỉnh tên inactive' });
        assert.equal((await models.NhaCungCap.findById(row._id)).trang_thai, 'inactive');
        await update(row, { trang_thai: 'active' });
        await models.PhieuNhap.create({ ...base, ma_phieu_nhap: code('REACTIVATED') });
    });
    await test('supplier: writer first forces lifecycle to recheck new shared-store obligation', async () => {
        const row = await supplier({ cua_hang_id: null }); const kho = await warehouse(otherStore);
        const written = deferred(), release = deferred();
        const writer = isolated.connection.transaction(async session => {
            await models.PhieuNhap.create([{ ma_phieu_nhap: code('RACE_DRAFT'), cua_hang_id: otherStore._id,
                kho_id: kho._id, nha_cung_cap_id: row._id, trang_thai: 'draft' }], { session });
            written.resolve(); await release.promise;
        });
        await written.promise;
        const deletion = remove(row).then(result => ({ result }), error => ({ error }));
        await sleep(50); release.resolve(); await writer;
        assert.equal((await deletion).error.code, 'supplier_blocked');
    });
    await test('supplier: legacy stored purchase total is history even without external records', async () => {
        const row = await supplier({ tong_mua: 100000, tong_no: 0 });
        assert.equal((await remove(row)).action, 'deactivate');
        assert.equal((await models.NhaCungCap.findById(row._id)).tong_mua, 100000);
    });
    await test('supplier: canonical standalone ledger obligations are checked per store without netting', async () => {
        const row = await supplier({ cua_hang_id: null, tong_no: 0 });
        await models.CongNoNhaCungCap.create({ nha_cung_cap_id: row._id, cua_hang_id: store._id, loai: 'tang_no', so_tien: 2000000 });
        await models.CongNoNhaCungCap.create({ nha_cung_cap_id: row._id, cua_hang_id: otherStore._id, loai: 'giam_no', so_tien: 2000000 });
        const usage = await inspect(row);
        assert.ok(usage.reasons.some(reason => reason.code === 'supplier_store_ledger_debt' && reason.storeIds.includes(String(store._id))));
        assert.ok(usage.reasons.some(reason => reason.code === 'supplier_store_ledger_credit' && reason.storeIds.includes(String(otherStore._id))));
        await blocked(remove(row));
    });
    await test('supplier: settled same-store standalone ledger history permits inactive', async () => {
        const row = await supplier({ tong_no: 0 });
        for (const loai of ['tang_no', 'giam_no']) await models.CongNoNhaCungCap.create({ nha_cung_cap_id: row._id,
            cua_hang_id: store._id, loai, so_tien: 2000000 });
        assert.equal((await remove(row)).action, 'deactivate');
    });
    await test('supplier: omitted lot store cannot link a different-store private supplier', async () => {
        const row = await supplier({ cua_hang_id: otherStore._id }); const kho = await warehouse(store);
        await assert.rejects(models.LoHang.create({ kho_id: kho._id, nha_cung_cap_id: row._id,
            ma_lo: code('CROSS_SCOPE'), hang_hoa_id: new isolated.Types.ObjectId() }), error => error.code === 'SUPPLIER_UNAVAILABLE' || error.name === 'ValidationError');
        // Model old data that predates the required store field, in this test's
        // temporary database only. Updating its supplier must derive the store
        // from its real warehouse rather than trust the omitted field.
        const legacyId = new isolated.Types.ObjectId();
        await models.LoHang.collection.insertOne({ _id: legacyId, kho_id: kho._id, ma_lo: code('LEGACY_SCOPE'), hang_hoa_id: new isolated.Types.ObjectId() });
        await assert.rejects(models.LoHang.updateOne({ _id: legacyId }, { $set: { nha_cung_cap_id: row._id } }), { code: 'SUPPLIER_UNAVAILABLE' });
    });
    await test('supplier: current internal-use recipient identity is fenced without rewriting history', async () => {
        const row = await supplier({ ten_cong_ty: code('Công ty') }); const kho = await warehouse(store);
        await models.PhieuXuatNoiBo.create({ ma_xuat_noi_bo: code('XNB'), cua_hang_id: store._id, kho_id: kho._id,
            trang_thai: 'completed', loai_nguoi_nhan: 'nha_cung_cap', nguoi_nhan: row.ten_cong_ty });
        assert.equal((await remove(row)).action, 'deactivate');
        await assert.rejects(models.PhieuXuatNoiBo.create({ ma_xuat_noi_bo: code('LATE_XNB'), cua_hang_id: store._id, kho_id: kho._id,
            trang_thai: 'draft', loai_nguoi_nhan: 'nha_cung_cap', nguoi_nhan: row.ten_cong_ty }), { code: 'SUPPLIER_UNAVAILABLE' });
    });

    for (const used of [false, true]) await test('supplier: lifecycle first prevents late dependency after ' + (used ? 'inactive' : 'delete'), async () => {
        const row = await supplier({ cua_hang_id: null }); const kho = await warehouse(otherStore);
        if (used) await models.DiaChiNcc.create({ nha_cung_cap_id: row._id, ma_dia_chi: code('HISTORY_DC'), loai_dia_chi: 'khac' });
        const locked = deferred(), release = deferred();
        const guard = require('../../services/supplierWriteGuard.service');
        const paused = require('../../services/supplierLifecycle.service').createSupplierLifecycleService(isolated.models, {
            lockSupplierForWrite: async options => { const value = await guard.lockSupplierForWrite(options); locked.resolve(); await release.promise; return value; }
        });
        const deletion = paused.mutateSupplier({ supplierId: row._id, storeId: store._id }); await locked.promise;
        const writer = models.PhieuNhap.create({ ma_phieu_nhap: code('LATE_RACE'), cua_hang_id: otherStore._id,
            kho_id: kho._id, nha_cung_cap_id: row._id, trang_thai: 'draft' }).then(result => ({ result }), error => ({ error }));
        await sleep(50); release.resolve(); assert.equal((await deletion).action, used ? 'deactivate' : 'delete');
        assert.ok((await writer).error);
        assert.equal(await models.PhieuNhap.countDocuments({ nha_cung_cap_id: row._id }), 0);
    });
};
