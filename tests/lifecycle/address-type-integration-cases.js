const assert = require('node:assert/strict');

// Called only by the harness that owns a fresh temporary MongoDB replica set.
module.exports = async function runAddressTypeCases({ models, isolated, store, otherStore, test, deferred, sleep }) {
    const service = require('../../services/addressTypeLifecycle.service').createAddressTypeLifecycleService(isolated.models);
    let sequence = 0;
    const code = prefix => 'addr_life_' + prefix + '_' + (++sequence);
    const type = async (extra = {}) => {
        const row = await service.createAddressType({ ma_loai: code('type'), ten_loai: code('Tên loại'), ...extra });
        return row;
    };
    const inspect = row => service.inspectAddressTypeUsage({ addressTypeId: row._id });
    const mutate = (row, operation = 'remove', payload = {}) => service.mutateAddressType({ addressTypeId: row._id, operation, payload });
    const customer = owner => models.KhachHang.create({ cua_hang_id: (owner || store)._id, ma_khach_hang: code('KH'), ten_khach_hang: 'KH kiểm thử loại địa chỉ' });
    const supplier = owner => models.NhaCungCap.create({ cua_hang_id: (owner || store)._id, ma_ncc: code('NCC'), ten_ncc: 'NCC kiểm thử loại địa chỉ' });
    async function address(kind, row, extra = {}, owner = store, session) {
        const parent = kind === 'customers' ? await customer(owner) : await supplier(owner);
        const Model = kind === 'customers' ? models.DiaChiKhachHang : models.DiaChiNcc;
        const parentField = kind === 'customers' ? 'khach_hang_id' : 'nha_cung_cap_id';
        return (await Model.create([{ [parentField]: parent._id, ma_dia_chi: code('DC'), loai_dia_chi: row.ma_loai,
            ten_nguoi_nhan: 'Người nhận', sdt_nguoi_nhan: '0901234567', ...extra }], { session }))[0];
    }
    const inactiveRejected = work => assert.rejects(work, error => error.code === 'address_type_inactive' || error.code === 'address_type_not_found');

    await test('address type: unused type hard-deletes only its catalog row', async () => {
        const row = await type(); const unrelated = await type();
        assert.equal((await inspect(row)).action, 'delete');
        assert.equal((await mutate(row)).action, 'delete');
        assert.equal(await models.LoaiDiaChiKhachHang.findById(row._id), null);
        assert.ok(await models.LoaiDiaChiKhachHang.exists({ _id: unrelated._id }));
    });
    for (const kind of ['customers', 'suppliers']) for (const status of ['active', 'inactive']) {
        await test('address type: ' + status + ' ' + kind + ' references force inactive without rewriting address', async () => {
            const row = await type(); const addressRow = await address(kind, row, { trang_thai: status });
            const Model = kind === 'customers' ? models.DiaChiKhachHang : models.DiaChiNcc;
            const before = await Model.findById(addressRow._id).lean();
            const result = await mutate(row);
            assert.equal(result.action, 'deactivate'); assert.equal(result.usage[kind], 1);
            assert.deepEqual(await Model.findById(addressRow._id).lean(), before);
            assert.equal((await models.LoaiDiaChiKhachHang.findById(row._id)).ma_loai, row.ma_loai);
        });
    }
    await test('address type: mixed KH/NCC usage spans all stores and includes inactive rows', async () => {
        const row = await type(); await address('customers', row); await address('suppliers', row, { trang_thai: 'inactive' }, otherStore);
        const usage = await inspect(row); assert.deepEqual(usage.usage, { customers: 1, suppliers: 1, total: 2 });
        assert.equal((await mutate(row)).action, 'deactivate');
        assert.equal(await models.DiaChiKhachHang.countDocuments({ loai_dia_chi: row.ma_loai }), 1);
        assert.equal(await models.DiaChiNcc.countDocuments({ loai_dia_chi: row.ma_loai }), 1);
    });
    await test('address type: generic supplier address alias shares the same rows, usage count and assignment fence', async () => {
        const row = await type(); const parent = await supplier();
        const saved = await models.DiaChiDoiTuong.create({ nha_cung_cap_id: parent._id, ma_dia_chi: code('GENERIC'), loai_dia_chi: row.ma_loai });
        assert.equal((await inspect(row)).usage.suppliers, 1);
        await mutate(row);
        await models.DiaChiDoiTuong.updateOne({ _id: saved._id }, { $set: { sdt_nguoi_nhan: '0912345678' } });
        assert.equal((await models.DiaChiNcc.findById(saved._id)).loai_dia_chi, row.ma_loai);
        await inactiveRejected(models.DiaChiDoiTuong.create({ nha_cung_cap_id: parent._id, ma_dia_chi: code('LATE_GENERIC'), loai_dia_chi: row.ma_loai }));
    });
    for (const [operation, payload] of [['remove', {}], ['update', { trang_thai: 'inactive' }], ['update', { ma_loai: 'forged_code' }], ['update', { ten_loai: 'Đổi mặc định' }]]) {
        await test('address type: default khac rejects ' + operation + ' ' + Object.keys(payload).join(','), async () => {
            const row = await models.LoaiDiaChiKhachHang.findOne({ ma_loai: 'khac' });
            await assert.rejects(mutate(row, operation, payload), error => ['default_address_type', 'address_type_code_immutable'].includes(error.code));
            const saved = await models.LoaiDiaChiKhachHang.findById(row._id);
            assert.equal(saved.ma_loai, 'khac'); assert.equal(saved.trang_thai, 'active'); assert.equal(saved.ten_loai, 'Khác');
        });
    }
    await test('address type: legacy inactive default is recovered only by explicit activation', async () => {
        const row = await models.LoaiDiaChiKhachHang.findOne({ ma_loai: 'khac' });
        await models.LoaiDiaChiKhachHang.collection.updateOne({ _id: row._id }, { $set: { trang_thai: 'inactive' } });
        try {
            await service.loadAddressTypes({ includeInactive: true });
            await inactiveRejected(service.resolveImportAddressType('Khác'));
            assert.equal((await models.LoaiDiaChiKhachHang.findById(row._id)).trang_thai, 'inactive');
            const result = await mutate(row, 'reactivate', { ten_loai: 'Tên giả không được ghi' });
            assert.equal(result.action, 'reactivate');
            const saved = await models.LoaiDiaChiKhachHang.findById(row._id);
            assert.equal(saved.ma_loai, 'khac'); assert.equal(saved.ten_loai, 'Khác'); assert.equal(saved.trang_thai, 'active');
        } finally {
            await models.LoaiDiaChiKhachHang.collection.updateOne({ _id: row._id }, { $set: { trang_thai: 'active' } });
        }
    });
    await test('address type: unused inactive type deletes; referenced inactive remains until explicit activation', async () => {
        const unused = await type(); await mutate(unused, 'update', { trang_thai: 'inactive' });
        assert.equal((await mutate(unused)).action, 'delete');
        const used = await type(); await address('customers', used); await mutate(used);
        assert.equal((await mutate(used)).action, 'deactivate');
        assert.ok(await models.LoaiDiaChiKhachHang.exists({ _id: used._id }));
        await mutate(used, 'reactivate'); assert.ok((await service.loadAddressTypes()).some(row => row.ma_loai === used.ma_loai));
    });
    await test('address type: rename preserves inactive and code; explicit active update requires reactivation action', async () => {
        const row = await type(); await mutate(row, 'update', { trang_thai: 'inactive' });
        await mutate(row, 'update', { ten_loai: 'Tên inactive đổi ' + code('name') });
        const saved = await models.LoaiDiaChiKhachHang.findById(row._id);
        assert.equal(saved.trang_thai, 'inactive'); assert.equal(saved.ma_loai, row.ma_loai);
        await assert.rejects(mutate(row, 'update', { trang_thai: 'active' }), { code: 'address_type_reactivation_required' });
        await assert.rejects(mutate(row, 'update', { ma_loai: code('newcode') }), { code: 'address_type_code_immutable' });
    });
    await test('address type: duplicate codes and names include inactive and normalized case/whitespace', async () => {
        const row = await type(); await mutate(row, 'update', { trang_thai: 'inactive' });
        await assert.rejects(service.createAddressType({ ma_loai: row.ma_loai.toUpperCase(), ten_loai: code('othername') }), { code: 'duplicate_address_type' });
        await assert.rejects(service.createAddressType({ ma_loai: code('othercode'), ten_loai: '  ' + row.ten_loai.toUpperCase() + '  ' }), { code: 'duplicate_address_type' });
        const second = await type(); await assert.rejects(mutate(second, 'update', { ten_loai: row.ten_loai }), { code: 'duplicate_address_type' });
    });
    await test('address type: management includes inactive counts while assignment list stays active', async () => {
        const row = await type(); await address('suppliers', row); await mutate(row);
        const active = await service.loadAddressTypes();
        const management = await service.loadAddressTypes({ includeInactive: true, withUsage: true });
        assert.equal(active.some(type => type.ma_loai === row.ma_loai), false);
        assert.equal(management.find(type => type.ma_loai === row.ma_loai).usage.suppliers, 1);
        assert.equal(management.find(type => type.ma_loai === row.ma_loai).ten_loai, row.ten_loai);
    });
    await test('address type: preview and list are read-only', async () => {
        const row = await type(); const before = await models.LoaiDiaChiKhachHang.findById(row._id).lean();
        await inspect(row); await service.loadAddressTypes({ includeInactive: true, withUsage: true });
        assert.deepEqual(await models.LoaiDiaChiKhachHang.findById(row._id).lean(), before);
    });
    for (const kind of ['customers', 'suppliers']) {
        await test('address type: existing ' + kind + ' keeps inactive type for omitted or unchanged fields; reassignment rejects', async () => {
            const row = await type(); const addressRow = await address(kind, row); const otherType = await type();
            const Model = kind === 'customers' ? models.DiaChiKhachHang : models.DiaChiNcc;
            const otherAddress = await address(kind, otherType);
            await mutate(row);
            await Model.updateOne({ _id: addressRow._id }, { $set: { sdt_nguoi_nhan: '0999999999' } });
            await Model.updateOne({ _id: addressRow._id }, { $set: { loai_dia_chi: row.ma_loai, ghi_chu: 'Giữ loại inactive' } });
            assert.equal((await Model.findById(addressRow._id)).loai_dia_chi, row.ma_loai);
            await inactiveRejected(Model.updateOne({ _id: otherAddress._id }, { $set: { loai_dia_chi: row.ma_loai } }));
            const parentField = kind === 'customers' ? 'khach_hang_id' : 'nha_cung_cap_id';
            await inactiveRejected(Model.create({ [parentField]: addressRow[parentField], ma_dia_chi: code('LATE'), loai_dia_chi: row.ma_loai }));
        });
    }
    await test('address type: new assignment, upsert, insertMany, bulkWrite and replacements cannot bypass inactive', async () => {
        const row = await type(); const addressRow = await address('customers', row); await mutate(row);
        const data = { khach_hang_id: addressRow.khach_hang_id, ma_dia_chi: code('BATCH'), loai_dia_chi: row.ma_loai };
        await inactiveRejected(models.DiaChiKhachHang.insertMany([data]));
        await inactiveRejected(models.DiaChiKhachHang.bulkWrite([{ insertOne: { document: data } }]));
        await inactiveRejected(models.DiaChiKhachHang.updateOne({ ma_dia_chi: code('UPSERT') }, { $set: data }, { upsert: true }));
        await assert.rejects(models.DiaChiKhachHang.replaceOne({ _id: addressRow._id }, { khach_hang_id: addressRow.khach_hang_id, ma_dia_chi: addressRow.ma_dia_chi }), error => /^address_type_/.test(error.code));
        assert.equal(await models.DiaChiKhachHang.countDocuments({ loai_dia_chi: row.ma_loai }), 1);
    });
    await test('address type: unknown legacy type stays unchanged on metadata edits; new unknown assignments reject', async () => {
        const parent = await customer(); const unknown = code('legacy');
        const inserted = await models.DiaChiKhachHang.collection.insertOne({ khach_hang_id: parent._id, ma_dia_chi: code('LEGACY'), loai_dia_chi: unknown });
        await models.DiaChiKhachHang.updateOne({ _id: inserted.insertedId }, { $set: { sdt_nguoi_nhan: '0901111111' } });
        assert.equal((await models.DiaChiKhachHang.findById(inserted.insertedId)).loai_dia_chi, unknown);
        await inactiveRejected(models.DiaChiKhachHang.create({ khach_hang_id: parent._id, ma_dia_chi: code('UNKNOWN'), loai_dia_chi: unknown }));
    });
    await test('address type: import shares duplicate policy and never reactivates retired matches', async () => {
        const row = await type(); await mutate(row, 'update', { trang_thai: 'inactive' });
        const before = await models.LoaiDiaChiKhachHang.countDocuments({});
        await inactiveRejected(service.resolveImportAddressType(row.ten_loai));
        await inactiveRejected(service.resolveImportAddressType(row.ma_loai));
        assert.equal(await service.resolveImportAddressType(row.ten_loai, { previousCode: row.ma_loai }), row.ma_loai);
        assert.equal(await models.LoaiDiaChiKhachHang.countDocuments({}), before);
        assert.equal((await models.LoaiDiaChiKhachHang.findById(row._id)).trang_thai, 'inactive');
    });
    await test('address type: concurrent normalized-name creation serializes on existing protected default', async () => {
        const name = code('Concurrent name');
        const outcomes = await Promise.allSettled([service.createAddressType({ ma_loai: code('C1'), ten_loai: name }), service.createAddressType({ ma_loai: code('C2'), ten_loai: name.toUpperCase() })]);
        assert.equal(outcomes.filter(result => result.status === 'fulfilled').length, 1);
        assert.equal(outcomes.find(result => result.status === 'rejected').reason.code, 'duplicate_address_type');
    });
    await test('address type: address writer first makes deletion retry and keep the referenced catalog row', async () => {
        const row = await type(); const parent = await customer(); const written = deferred(), release = deferred();
        const writer = isolated.connection.transaction(async session => {
            await models.DiaChiKhachHang.create([{ khach_hang_id: parent._id, ma_dia_chi: code('RACE'), loai_dia_chi: row.ma_loai }], { session });
            written.resolve(); await release.promise;
        });
        await written.promise; const removal = mutate(row); await sleep(50); release.resolve(); await writer;
        assert.equal((await removal).action, 'deactivate');
        assert.equal(await models.DiaChiKhachHang.countDocuments({ loai_dia_chi: row.ma_loai }), 1);
    });
    for (const used of [false, true]) {
        await test('address type: lifecycle first prevents late foreign-store NCC assignment after ' + (used ? 'inactive' : 'delete'), async () => {
            const row = await type(); if (used) await address('customers', row);
            const parent = await supplier(otherStore); const locked = deferred(), release = deferred();
            const method = used ? 'findOneAndUpdate' : 'deleteOne'; const original = models.LoaiDiaChiKhachHang[method];
            models.LoaiDiaChiKhachHang[method] = function(filter, update, options) {
                const target = String(filter._id) === String(row._id) && (!used || update.$set && update.$set.trang_thai === 'inactive');
                if (target) return (async () => { locked.resolve(); await release.promise; return original.call(this, filter, update, options); })();
                return original.call(this, filter, update, options);
            };
            try {
                const removal = mutate(row); await locked.promise;
                const writer = models.DiaChiNcc.create({ nha_cung_cap_id: parent._id, ma_dia_chi: code('LATE_NCC'), loai_dia_chi: row.ma_loai }).then(result => ({ result }), error => ({ error }));
                await sleep(50); release.resolve(); assert.equal((await removal).action, used ? 'deactivate' : 'delete');
                assert.ok((await writer).error); assert.equal(await models.DiaChiNcc.countDocuments({ nha_cung_cap_id: parent._id }), 0);
            } finally { release.resolve(); models.LoaiDiaChiKhachHang[method] = original; }
        });
    }
};
