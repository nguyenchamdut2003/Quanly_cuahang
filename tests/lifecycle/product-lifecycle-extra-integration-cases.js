const assert = require('node:assert/strict');

// Additional review cases; invoked only by the disposable replica-set harness.
module.exports = async function runProductExtraCases({ models, isolated, store, otherStore, test, deferred, sleep }) {
    const createService = () => require('../../services/productLifecycle.service').createProductLifecycleService(isolated.models);
    const service = createService();
    let sequence = 0;
    const code = prefix => 'HH_EXTRA_' + prefix + '_' + (++sequence);
    const product = extra => models.HangHoa.create({ ma_hang: code('P'), ten_hang: 'Hàng giữ lịch sử', cua_hang_id: store._id, ...extra });
    const warehouse = (owner = store) => models.Kho.create({ cua_hang_id: owner._id, ma_kho: code('K'), ten_kho: 'Kho kiểm tra bổ sung' });
    const inspect = row => service.inspectProductUsage({ productId: row._id, storeId: store._id });
    const remove = row => service.mutateProduct({ productId: row._id, storeId: store._id });
    const unavailable = work => assert.rejects(work, error => /^PRODUCT_/.test(error.code || ''));
    async function invoice(row, kho, lineExtra = {}) {
        const doc = await models.HoaDonBanHang.create({ ma_hoa_don: code('HD'), cua_hang_id: kho.cua_hang_id, kho_id: kho._id,
            trang_thai: 'completed', da_tru_ton_kho: true });
        const line = await models.CTHoaDonBanHang.create({ hoa_don_id: doc._id, hang_hoa_id: row._id, so_luong: 5, ...lineExtra });
        return { doc, line };
    }
    async function returnSlip(source, kho) {
        return models.PhieuTraHang.create({ ma_phieu_tra: code('TH'), cua_hang_id: kho.cua_hang_id, kho_id: kho._id,
            hoa_don_id: source.doc._id, trang_thai: 'completed' });
    }
    const returnData = (row, source, slip, extra = {}) => ({ phieu_tra_hang_id: slip._id, ct_hoa_don_id: source.line._id,
        hang_hoa_id: row._id, so_luong: 1, loai_dong: 'hang_tra', ...extra });

    await test('product extra: price rows, exact audit payloads and image metadata survive deactivation unchanged', async () => {
        const row = await product({ anh_san_pham: '/uploads/keep-product.png', gia_von: 12500 }); const kho = await warehouse();
        const list = await models.BangGia.create({ cua_hang_id: store._id, ma_bang_gia: code('BG'), ten_bang_gia: 'Giá cần giữ' });
        const price = await models.CTBangGia.create({ bang_gia_id: list._id, hang_hoa_id: row._id, gia_goc: 12500, gia_ban: 18000 });
        const salePrice = await models.GiaBanHangHoa.create({ cua_hang_id: store._id, bang_gia_id: list._id,
            hang_hoa_id: row._id, ten_quy_cach: 'Lớn', gia_co_dinh: 18000, trang_thai: 'active' });
        const history = await models.LichSuKho.create({ cua_hang_id: store._id, kho_id: kho._id, hang_hoa_id: row._id,
            loai_phieu: 'dieu_chinh', ma_phieu: code('LS'), so_luong_thay_doi: -2, ton_kho_truoc: 2, ton_kho_sau: 0,
            gia_tri_thay_doi: -25000, ghi_chu: 'Dòng lịch sử giữ nguyên' });
        const classification = await models.LichSuPhanLoai.create({ cua_hang_id: store._id, kho_id: kho._id, hang_hoa_id: row._id,
            nguon_thao_tac: 'ton_kho', nguoi_thuc_hien_id: new isolated.Types.ObjectId(), request_key: code('REQ'), request_digest: code('DIGEST'),
            tong_so_luong_chuyen: 2, chi_tiet: [
                { ten_quy_cach: 'Chưa phân loại', so_luong_truoc: 2, so_luong_thay_doi: -2, so_luong_sau: 0, gia_von: 12500, loai_dong: 'nguon' },
                { ten_quy_cach: 'Lớn', so_luong_truoc: 0, so_luong_thay_doi: 2, so_luong_sau: 2, gia_von: 12500, loai_dong: 'dich' }
            ] });
        const sources = [[models.CTBangGia, price._id], [models.GiaBanHangHoa, salePrice._id], [models.LichSuKho, history._id], [models.LichSuPhanLoai, classification._id]];
        const snapshot = async () => Promise.all(sources.map(([Model, id]) => Model.findById(id).lean()));
        const before = await snapshot(); const usage = await inspect(row);
        assert.equal(usage.action, 'deactivate');
        for (const name of ['CTBangGia', 'GiaBanHangHoa', 'LichSuKho', 'LichSuPhanLoai']) assert.equal(usage.dependencies[name], 1);
        assert.equal((await remove(row)).action, 'deactivate'); assert.deepEqual(await snapshot(), before);
        const retained = await models.HangHoa.findById(row._id);
        assert.equal(retained.anh_san_pham, '/uploads/keep-product.png'); assert.equal(retained.gia_von, 12500);
        assert.equal((await models.CTBangGia.findById(price._id).populate('hang_hoa_id')).hang_hoa_id.trang_thai, 'inactive');
    });

    await test('product extra: nested array refs protect hard delete and nested writes fence inactive products', async () => {
        const schema = new isolated.Schema({ cua_hang_id: { type: isolated.Schema.Types.ObjectId, ref: 'CuaHang' },
            items: [{ product: { type: isolated.Schema.Types.ObjectId, ref: 'HangHoa' }, label: String }] },
        { collection: 'product_lifecycle_nested_review_fixture' });
        const Nested = isolated.model('ProductLifecycleNestedReviewFixture', schema); await Nested.init();
        const nestedService = createService(); const row = await product();
        const doc = await Nested.create({ cua_hang_id: store._id, items: [{ product: row._id, label: 'Retained link' }] });
        const usage = await nestedService.inspectProductUsage({ productId: row._id, storeId: store._id });
        assert.equal(usage.action, 'deactivate'); assert.equal(usage.dependencies.ProductLifecycleNestedReviewFixture, 1);
        await nestedService.mutateProduct({ productId: row._id, storeId: store._id });
        assert.equal((await Nested.findById(doc._id).lean()).items[0].label, 'Retained link');
        await unavailable(Nested.create({ cua_hang_id: store._id, items: [{ product: row._id }] }));
        await unavailable(Nested.updateOne({ _id: doc._id }, { $push: { items: { product: row._id, label: 'New inactive link' } } }));
        assert.equal((await Nested.findById(doc._id).lean()).items.length, 1);
    });

    for (const badSource of [{ deleted_at: new Date() }, { trang_thai_du_lieu: 'inactive' }, { trang_thai: 'merged' }, { trang_thai: 'failed' }]) {
        await test('product extra: inactive historical return rejects invalid original source ' + Object.keys(badSource)[0] + ':' + String(Object.values(badSource)[0]), async () => {
            const row = await product(); const kho = await warehouse(); const source = await invoice(row, kho); await remove(row);
            await models.HoaDonBanHang.collection.updateOne({ _id: source.doc._id }, { $set: badSource });
            const slip = await returnSlip(source, kho);
            await unavailable(models.CTPhieuTraHang.create(returnData(row, source, slip)));
            assert.equal(await models.CTPhieuTraHang.countDocuments({ hang_hoa_id: row._id }), 0);
        });
    }
    await test('product extra: historical return preserves source specification and refuses a transplanted name', async () => {
        const row = await product(); const kho = await warehouse(); const source = await invoice(row, kho, { ten_quy_cach: 'Lớn', ten_thuoc_tinh: 'Lớn' });
        await remove(row); const slip = await returnSlip(source, kho);
        await unavailable(models.CTPhieuTraHang.create(returnData(row, source, slip, { ten_quy_cach: 'Nhỏ' })));
        await models.CTPhieuTraHang.create(returnData(row, source, slip, { ten_quy_cach: 'Lớn' }));
        assert.equal(await models.CTPhieuTraHang.countDocuments({ hang_hoa_id: row._id }), 1);
    });

    await test('product extra: cross-store shipment started after lifecycle fence cannot commit a new inactive obligation', async () => {
        const row = await product({ cua_hang_id: null }); const kho = await warehouse(otherStore); const source = await invoice(row, kho);
        const locked = deferred(), release = deferred(), original = models.HangHoa.findOneAndUpdate;
        models.HangHoa.findOneAndUpdate = function(filter, update, options) {
            if (String(filter._id) === String(row._id) && update.$set && update.$set.trang_thai === 'inactive') {
                return (async () => { locked.resolve(); await release.promise; return original.call(this, filter, update, options); })();
            }
            return original.call(this, filter, update, options);
        };
        try {
            const removal = remove(row); await locked.promise;
            const shipment = models.VanDon.create({ ma_van_don: code('VD'), cua_hang_id: otherStore._id,
                hoa_don_id: source.doc._id, trang_thai: 'shipping' }).then(result => ({ result }), error => ({ error }));
            await sleep(50); release.resolve(); assert.equal((await removal).action, 'deactivate');
            assert.ok((await shipment).error, 'Shipment must recheck/fence its existing invoice products');
            assert.equal(await models.VanDon.countDocuments({ hoa_don_id: source.doc._id }), 0);
        } finally { release.resolve(); models.HangHoa.findOneAndUpdate = original; }
    });
    await test('product extra: valid inactive return pickup can use another same-store warehouse and return only a subset', async () => {
        const returned = await product(), unreturned = await product();
        const originalWarehouse = await warehouse(), destination = await warehouse();
        const source = await invoice(returned, originalWarehouse);
        await models.CTHoaDonBanHang.create({ hoa_don_id: source.doc._id, hang_hoa_id: unreturned._id, so_luong: 3 });
        await remove(returned); await remove(unreturned);
        const slip = await returnSlip(source, destination);
        const returnLine = await models.CTPhieuTraHang.create(returnData(returned, source, slip));
        // Legacy return lines omit loai_dong and still mean returned goods.
        await models.CTPhieuTraHang.collection.updateOne({ _id: returnLine._id }, { $unset: { loai_dong: 1 } });
        const shipment = await models.VanDon.create({ ma_van_don: code('PICKUP'), cua_hang_id: store._id,
            hoa_don_id: source.doc._id, phieu_tra_hang_id: slip._id, loai_van_don: 'lay_hang_tra', trang_thai: 'shipping' });
        assert.ok(shipment._id);
        assert.equal((await models.HangHoa.findById(returned._id)).trang_thai, 'inactive');
        assert.equal((await models.HangHoa.findById(unreturned._id)).trang_thai, 'inactive');
        assert.equal(await models.CTPhieuTraHang.countDocuments({ phieu_tra_hang_id: slip._id }), 1);
        assert.ok((await inspect(returned)).reasons.some(row => row.code === 'delivery_pending'));
        assert.equal((await inspect(unreturned)).action, 'deactivate', 'Other invoice products are not in this return pickup');
    });
};
