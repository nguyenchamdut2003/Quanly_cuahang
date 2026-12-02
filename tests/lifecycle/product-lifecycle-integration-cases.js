const assert = require('node:assert/strict');

// Runs exclusively inside the disposable replica set owned by the harness.
module.exports = async function runProductCases({ models, isolated, store, otherStore, test, deferred, sleep }) {
    const service = require('../../services/productLifecycle.service').createProductLifecycleService(isolated.models);
    const khoService = require('../../services/kho.service');
    let sequence = 0;
    const code = prefix => 'HH_LIFE_' + prefix + '_' + (++sequence);
    const product = (extra = {}) => models.HangHoa.create({ ma_hang: code('HH'), ten_hang: 'Hàng kiểm thử vòng đời', cua_hang_id: store._id, ...extra });
    const warehouse = (owner = store) => models.Kho.create({ cua_hang_id: owner._id, ma_kho: code('KHO'), ten_kho: 'Kho kiểm thử hàng hóa' });
    const inspect = (row, owner = store) => service.inspectProductUsage({ productId: row._id, storeId: owner._id });
    const remove = (row, owner = store) => service.mutateProduct({ productId: row._id, storeId: owner._id, operation: 'remove' });
    const update = (row, payload, owner = store, extras = {}) => service.mutateProduct({ productId: row._id, storeId: owner._id, operation: 'update', payload, ...extras });
    const stockData = (row, kho, qty = 0, extra = {}) => ({ cua_hang_id: kho.cua_hang_id, kho_id: kho._id, hang_hoa_id: row._id, so_luong: qty, ...extra });
    const blocked = work => assert.rejects(work, { code: 'product_blocked' });
    const unavailable = work => assert.rejects(work, error => /^PRODUCT_/.test(error.code || ''));
    const addStock = params => isolated.connection.transaction(session => khoService.congTonKho({ ...params, session }));
    async function receipt(row, kho, extra = {}) {
        const doc = await models.PhieuNhap.create({ ma_phieu_nhap: code('PN'), cua_hang_id: kho.cua_hang_id, kho_id: kho._id, trang_thai: 'completed', ...extra });
        const line = await models.CTPhieuNhap.create({ phieu_nhap_id: doc._id, hang_hoa_id: row._id, so_luong: 5 });
        return { doc, line };
    }
    async function invoice(row, kho) {
        const doc = await models.HoaDonBanHang.create({ ma_hoa_don: code('HD'), cua_hang_id: kho.cua_hang_id, kho_id: kho._id, trang_thai: 'completed', da_tru_ton_kho: true });
        const line = await models.CTHoaDonBanHang.create({ hoa_don_id: doc._id, hang_hoa_id: row._id, so_luong: 5 });
        return { doc, line };
    }

    await test('product: truly unused private/shared/legacy products delete only themselves', async () => {
        const unrelated = await product();
        for (const extra of [{}, { cua_hang_id: null }, { cua_hang_id: undefined }]) {
            const row = await product(extra);
            assert.equal((await inspect(row)).action, 'delete');
            assert.equal((await remove(row)).action, 'delete');
            assert.equal(await models.HangHoa.findById(row._id), null);
        }
        assert.ok(await models.HangHoa.exists({ _id: unrelated._id }));
    });
    await test('product: completed purchase/sale history deactivates with populated sources intact', async () => {
        const row = await product(); const kho = await warehouse();
        const pn = await receipt(row, kho); const hd = await invoice(row, kho);
        const before = await Promise.all([models.CTPhieuNhap.countDocuments({ hang_hoa_id: row._id }), models.CTHoaDonBanHang.countDocuments({ hang_hoa_id: row._id })]);
        assert.equal((await remove(row)).action, 'deactivate');
        assert.ok((await models.HangHoa.findById(row._id)).ngung_kinh_doanh_at);
        assert.equal((await models.CTPhieuNhap.findById(pn.line._id).populate('hang_hoa_id')).hang_hoa_id.trang_thai, 'inactive');
        assert.equal((await models.CTHoaDonBanHang.findById(hd.line._id).populate('hang_hoa_id')).hang_hoa_id.trang_thai, 'inactive');
        assert.deepEqual(await Promise.all([models.CTPhieuNhap.countDocuments({ hang_hoa_id: row._id }), models.CTHoaDonBanHang.countDocuments({ hang_hoa_id: row._id })]), before);
        assert.equal((await remove(row)).action, 'deactivate');
    });
    await test('product: positive total in multiple warehouses cannot cancel or deactivate', async () => {
        const row = await product(); const first = await warehouse(), second = await warehouse();
        await models.TonKho.create(stockData(row, first, 5)); await models.TonKho.create(stockData(row, second, 2));
        assert.equal((await inspect(row)).inventory.positiveQuantity, 7);
        await blocked(remove(row)); await blocked(update(row, { trang_thai: 'inactive' }));
        assert.equal((await models.TonKho.findOne({ hang_hoa_id: row._id, kho_id: first._id })).so_luong, 5);
    });
    await test('product: shared product inspects inactive foreign store and warehouse', async () => {
        const row = await product({ cua_hang_id: null }); const kho = await warehouse(otherStore);
        await models.TonKho.create(stockData(row, kho, 4));
        await models.Kho.collection.updateOne({ _id: kho._id }, { $set: { trang_thai: 'inactive' } });
        const usage = await inspect(row);
        assert.ok(usage.relatedStoreIds.includes(String(otherStore._id)));
        assert.equal(usage.inventory.positiveQuantity, 4); await blocked(remove(row));
    });
    for (const [name, extra] of [['TonKhoLo', {}], ['TonKhoLoQuyCach', { ten_quy_cach: 'Chưa phân loại' }]]) {
        await test('product: independent positive ' + name + ' blocks even without total row', async () => {
            const row = await product(); const kho = await warehouse();
            const lot = await models.LoHang.create({ cua_hang_id: store._id, kho_id: kho._id, hang_hoa_id: row._id, ma_lo: code('LO'), so_luong_con_lai: 0 });
            await models[name].create(stockData(row, kho, 0.000000000001, { lo_hang_id: lot._id, ...extra }));
            assert.ok((await inspect(row)).inventory.positiveQuantity > 0); await blocked(remove(row));
        });
    }
    await test('product: nonlot specification and legacy remaining lot balances block', async () => {
        const row = await product({ quan_ly_theo_lo: false }); const kho = await warehouse();
        await models.TonKhoLoQuyCach.create(stockData(row, kho, 2, { lo_hang_id: null, ten_quy_cach: 'Lớn' }));
        await blocked(remove(row));
        const other = await product();
        await models.LoHang.create({ cua_hang_id: store._id, kho_id: kho._id, hang_hoa_id: other._id, ma_lo: code('LEGACY_LO'), so_luong_con_lai: 3, trang_thai: 'huy' });
        await blocked(remove(other));
    });
    await test('product: negative, nonfinite and mismatched balances fail closed without repair', async () => {
        for (const qty of [-2, NaN, Infinity]) {
            const row = await product(); const kho = await warehouse();
            await models.TonKho.collection.insertOne(stockData(row, kho, qty));
            const usage = await inspect(row); assert.ok(usage.inventory.anomalies.length); await blocked(remove(row));
            assert.ok(await models.TonKho.exists({ hang_hoa_id: row._id }));
        }
        const row = await product(); const kho = await warehouse();
        await models.TonKho.create(stockData(row, kho, 0));
        await models.TonKhoLoQuyCach.create(stockData(row, kho, -1, { ten_quy_cach: 'Chưa phân loại' }));
        await blocked(remove(row));
    });
    await test('product: equal zero stock layers preserve lot/spec rows and classification history', async () => {
        const row = await product({ quan_ly_theo_lo: true }); const kho = await warehouse();
        const lot = await models.LoHang.create({ cua_hang_id: store._id, kho_id: kho._id, hang_hoa_id: row._id, ma_lo: code('ZERO_LO'), so_luong_con_lai: 0 });
        await models.TonKho.create(stockData(row, kho));
        await models.TonKhoLo.create(stockData(row, kho, 0, { lo_hang_id: lot._id }));
        await models.TonKhoLoQuyCach.create(stockData(row, kho, 0, { lo_hang_id: lot._id, ten_quy_cach: 'Lớn' }));
        if (models.LichSuPhanLoai) await models.LichSuPhanLoai.collection.insertOne({ hang_hoa_id: row._id, kho_id: kho._id, cua_hang_id: store._id, lo_hang_id: lot._id });
        assert.equal((await inspect(row)).inventory.positiveQuantity, 0);
        assert.equal((await remove(row)).action, 'deactivate');
        for (const name of ['TonKho', 'TonKhoLo', 'TonKhoLoQuyCach', 'LoHang']) assert.equal(await models[name].countDocuments({ hang_hoa_id: row._id }), 1);
    });
    const pendingCases = [
        ['PhieuNhap', 'CTPhieuNhap', 'phieu_nhap_id', 'ma_phieu_nhap', 'draft', 'purchase_pending', {}],
        ['PhieuTraHangNhap', 'CTPhieuTraHangNhap', 'phieu_tra_nhap_id', 'ma_phieu_tra_nhap', 'draft', 'purchase_return_pending', {}],
        ['DonHang', 'CTDonHang', 'don_hang_id', 'ma_don_hang', 'confirmed', 'order_pending', {}],
        ['HoaDonBanHang', 'CTHoaDonBanHang', 'hoa_don_id', 'ma_hoa_don', 'paid', 'invoice_pending', {}],
        ['PhieuTraHang', 'CTPhieuTraHang', 'phieu_tra_hang_id', 'ma_phieu_tra', 'draft', 'sale_return_pending', {}],
        ['PhieuKiemKho', 'CTPhieuKiemKho', 'phieu_kiem_kho_id', 'ma_kiem_kho', 'pending', 'stocktake_pending', {}],
        ['PhieuXuatNoiBo', 'CTXuatNoiBo', 'phieu_xuat_id', 'ma_xuat_noi_bo', 'draft', 'internal_issue_pending', {}],
        ['PhieuXuatHuy', 'CTXuatHuy', 'phieu_xuat_huy_id', 'ma_xuat_huy', 'draft', 'disposal_pending', { ly_do_huy: 'Kiểm thử' }],
        ['PhanBoHang', 'CTPhanBoHang', 'phan_bo_hang_id', 'ma_phan_bo', 'draft', 'allocation_pending', {}]
    ];
    for (const [headerName, lineName, parentField, codeField, status, reason, extra] of pendingCases) {
        await test('product: unfinished ' + headerName + ' blocks both lifecycle paths', async () => {
            const row = await product(); const kho = await warehouse();
            const header = await models[headerName].create({ cua_hang_id: store._id, kho_id: kho._id, [codeField]: code(headerName), trang_thai: status, ...extra });
            await models[lineName].create({ [parentField]: header._id, hang_hoa_id: row._id, so_luong: 1, so_luong_dat: 1, so_luong_xac_nhan: 1, so_luong_con_thieu: 1 });
            assert.ok((await inspect(row)).reasons.some(item => item.code === reason), reason);
            await blocked(remove(row)); await blocked(update(row, { trang_thai: 'inactive' }));
            assert.equal(await models[lineName].countDocuments({ hang_hoa_id: row._id }), 1);
        });
    }
    await test('product: cancelled vouchers protect permanent deletion without blocking inactive', async () => {
        const row = await product(); const kho = await warehouse(); await receipt(row, kho, { trang_thai: 'cancelled' });
        assert.equal((await remove(row)).action, 'deactivate');
    });
    await test('product: new document rows, insertMany, bulkWrite and direct stock reject inactive', async () => {
        const row = await product(); const kho = await warehouse(); const pn = await receipt(row, kho);
        await remove(row);
        await unavailable(models.CTPhieuNhap.create({ phieu_nhap_id: pn.doc._id, hang_hoa_id: row._id, so_luong: 1 }));
        await unavailable(models.CTPhieuNhap.insertMany([{ phieu_nhap_id: pn.doc._id, hang_hoa_id: row._id, so_luong: 1 }]));
        await unavailable(models.CTPhieuNhap.bulkWrite([{ insertOne: { document: { phieu_nhap_id: pn.doc._id, hang_hoa_id: row._id, so_luong: 1 } } }]));
        await unavailable(models.TonKho.create(stockData(row, kho, 1)));
        await unavailable(addStock({ kho_id: kho._id, hang_hoa_id: row._id, so_luong: 1, loai_phieu: 'nhap_hang', ma_phieu: pn.doc.ma_phieu_nhap }));
        assert.equal(await models.TonKho.countDocuments({ hang_hoa_id: row._id }), 0);
    });
    await test('product: metadata missing status preserves inactive; explicit activation restores new use', async () => {
        const row = await product(); const kho = await warehouse(); await receipt(row, kho); await remove(row);
        await update(row, { ten_hang: 'Tên mới' }); assert.equal((await models.HangHoa.findById(row._id)).trang_thai, 'inactive');
        await update(row, { trang_thai: 'active' });
        assert.equal((await models.HangHoa.findById(row._id)).ngung_kinh_doanh_at, null);
        await addStock({ kho_id: kho._id, hang_hoa_id: row._id, so_luong: 2, loai_phieu: 'dieu_chinh', ma_phieu: code('RESTORE') });
        assert.equal((await models.TonKho.findOne({ hang_hoa_id: row._id })).so_luong, 2);
    });
    await test('product: foreign private ID rejected and unused status update never deletes', async () => {
        const row = await product({ cua_hang_id: otherStore._id });
        await assert.rejects(inspect(row), error => [403, 404].includes(error.status));
        await assert.rejects(remove(row), error => [403, 404].includes(error.status));
        await assert.rejects(update(row, { trang_thai: 'inactive' }), error => [403, 404].includes(error.status));
        const unused = await product(); assert.equal((await update(unused, { trang_thai: 'inactive' })).action, 'deactivate');
        assert.equal((await models.HangHoa.findById(unused._id)).trang_thai, 'inactive');
    });
    await test('product: historical customer return verifies original invoice and posts stock', async () => {
        const row = await product(); const kho = await warehouse(); const source = await invoice(row, kho); await remove(row);
        const slip = await models.PhieuTraHang.create({ ma_phieu_tra: code('TH'), cua_hang_id: store._id, kho_id: kho._id, hoa_don_id: source.doc._id, trang_thai: 'completed' });
        await models.CTPhieuTraHang.create({ phieu_tra_hang_id: slip._id, ct_hoa_don_id: source.line._id, hang_hoa_id: row._id, so_luong: 1, loai_dong: 'hang_tra' });
        await addStock({ kho_id: kho._id, hang_hoa_id: row._id, so_luong: 1, loai_phieu: 'tra_hang', ma_phieu: slip.ma_phieu_tra });
        assert.equal((await models.TonKho.findOne({ hang_hoa_id: row._id })).so_luong, 1);
        assert.equal((await models.HangHoa.findById(row._id)).trang_thai, 'inactive');
        await unavailable(addStock({ kho_id: kho._id, hang_hoa_id: row._id, so_luong: 1, loai_phieu: 'tra_hang', ma_phieu: code('FAKE') }));
    });
    await test('product: historical supplier return validates exact receipt product and rejects transplanted source', async () => {
        const row = await product(); const other = await product(); const kho = await warehouse(); const source = await receipt(row, kho); const foreignLine = await receipt(other, kho); await remove(row);
        const slip = await models.PhieuTraHangNhap.create({ ma_phieu_tra_nhap: code('THN'), cua_hang_id: store._id, kho_id: kho._id, phieu_nhap_id: source.doc._id, trang_thai: 'completed' });
        await models.CTPhieuTraHangNhap.create({ phieu_tra_nhap_id: slip._id, phieu_nhap_id: source.doc._id, ct_phieu_nhap_id: source.line._id, hang_hoa_id: row._id, so_luong: 1 });
        await unavailable(models.CTPhieuTraHangNhap.create({ phieu_tra_nhap_id: slip._id, phieu_nhap_id: source.doc._id, ct_phieu_nhap_id: foreignLine.line._id, hang_hoa_id: row._id, so_luong: 1 }));
        assert.equal(await models.CTPhieuTraHangNhap.countDocuments({ hang_hoa_id: row._id }), 1);
    });
    await test('product: historical invoice cancellation can cancel a completed shipment and restore stock atomically', async () => {
        const row = await product(); const kho = await warehouse(); const source = await invoice(row, kho);
        const shipment = await models.VanDon.create({ ma_van_don: code('DONE_VD'), cua_hang_id: store._id,
            hoa_don_id: source.doc._id, trang_thai: 'completed' });
        await remove(row);
        await isolated.connection.transaction(async session => {
            const savedShipment = await models.VanDon.findById(shipment._id).session(session);
            savedShipment.trang_thai = 'cancelled'; await savedShipment.save({ session });
            await khoService.congTonKho({ kho_id: kho._id, hang_hoa_id: row._id, so_luong: 5,
                loai_phieu: 'huy_hoa_don', ma_phieu: source.doc.ma_hoa_don, session });
            const savedInvoice = await models.HoaDonBanHang.findById(source.doc._id).session(session);
            savedInvoice.trang_thai = 'cancelled'; savedInvoice.da_tru_ton_kho = false; await savedInvoice.save({ session });
        });
        assert.equal((await models.TonKho.findOne({ hang_hoa_id: row._id })).so_luong, 5);
        assert.equal((await models.HangHoa.findById(row._id)).trang_thai, 'inactive');
        assert.equal((await models.VanDon.findById(shipment._id)).trang_thai, 'cancelled');
        assert.equal((await models.HoaDonBanHang.findById(source.doc._id)).trang_thai, 'cancelled');
    });
    await test('product: enabling lot tracking retains existing quantity and creates default lot in the same transaction', async () => {
        const row = await product(); const kho = await warehouse();
        await models.TonKho.create(stockData(row, kho, 5));
        const { createDefaultLotFromInventory } = require('../../controllers/hanghoacontroller/helpers/common.helper');
        const req = { user: { cua_hang_id: store._id }, session: { cua_hang_id: String(store._id) } };
        await update(row, { ten_hang: 'Bật quản lý lô', quan_ly_theo_lo: true }, store, {
            afterUpdate: async ({ previousProduct, updatedProduct, session }) => {
                assert.equal(previousProduct.quan_ly_theo_lo, false);
                const rows = await models.TonKho.find({ hang_hoa_id: row._id, so_luong: { $gt: 0 } }).session(session).lean();
                await createDefaultLotFromInventory(updatedProduct, rows, req, { session });
            }
        });
        assert.equal((await models.TonKho.findOne({ hang_hoa_id: row._id })).so_luong, 5);
        assert.equal((await models.TonKhoLo.findOne({ hang_hoa_id: row._id })).so_luong, 5);
        assert.equal((await models.LoHang.findOne({ hang_hoa_id: row._id })).so_luong_con_lai, 5);
        assert.equal((await inspect(row)).inventory.positiveQuantity, 5);
        await blocked(remove(row));
    });
    await test('product: writer first retries lifecycle and retains newly pending document', async () => {
        const row = await product(); const kho = await warehouse(); const written = deferred(), release = deferred();
        const doc = await models.DonHang.create({ ma_don_hang: code('RACE_DH'), cua_hang_id: store._id, kho_id: kho._id, trang_thai: 'draft' });
        const writer = isolated.connection.transaction(async session => {
            await models.CTDonHang.create([{ don_hang_id: doc._id, hang_hoa_id: row._id, so_luong: 1, so_luong_dat: 1 }], { session });
            written.resolve(); await release.promise;
        });
        await written.promise; const removal = remove(row).then(result => ({ result }), error => ({ error }));
        await sleep(50); release.resolve(); await writer;
        assert.equal((await removal).error.code, 'product_blocked');
        assert.equal(await models.CTDonHang.countDocuments({ hang_hoa_id: row._id }), 1);
    });
    await test('product: lifecycle first rejects late cross-store dependency on deleted shared product', async () => {
        const row = await product({ cua_hang_id: null }); const kho = await warehouse(otherStore);
        const doc = await models.DonHang.create({ ma_don_hang: code('LATE_DH'), cua_hang_id: otherStore._id, kho_id: kho._id, trang_thai: 'draft' });
        const locked = deferred(), release = deferred(); const original = models.HangHoa.deleteOne;
        models.HangHoa.deleteOne = async function(filter, options) {
            if (String(filter._id) === String(row._id)) { locked.resolve(); await release.promise; }
            return original.call(this, filter, options);
        };
        try {
            const removal = remove(row); await locked.promise;
            const writer = models.CTDonHang.create({ don_hang_id: doc._id, hang_hoa_id: row._id, so_luong: 1 }).then(result => ({ result }), error => ({ error }));
            await sleep(50); release.resolve(); assert.equal((await removal).action, 'delete');
            assert.ok((await writer).error); assert.equal(await models.CTDonHang.countDocuments({ hang_hoa_id: row._id }), 0);
        } finally { release.resolve(); models.HangHoa.deleteOne = original; }
    });
};
