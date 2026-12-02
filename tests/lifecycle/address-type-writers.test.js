const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const mongoose = require('mongoose');
const { normalizeAddress } = require('../../utils/address');
const { validateAddressTypeAssignment } = require('../../services/addressTypeWriteGuard.service');
const { createAddressTypeLifecycleService } = require('../../services/addressTypeLifecycle.service');

// Real writer/import orchestration and common validation, using memory models.
// No app, db.model, environment, Excel file, or live database is loaded.
const root = path.resolve(__dirname, '../..');
const id = value => String(value).padStart(24, '0');
const clone = value => value == null ? value : JSON.parse(JSON.stringify(value));
function load(relative, dependencies) {
    const module = { exports: {} };
    vm.runInNewContext(fs.readFileSync(path.join(root, relative), 'utf8'), {
        module, exports: module.exports, console, Buffer,
        require(name) { assert(Object.hasOwn(dependencies, name), 'Unexpected writer dependency ' + name); return dependencies[name]; }
    }, { filename: relative });
    return module.exports;
}
function matches(row, filter) {
    return Object.entries(filter || {}).every(([key, value]) => {
        if (key === '$or') return value.some(branch => matches(row, branch));
        if (value && typeof value === 'object') {
            if ('$ne' in value) return String(row[key]) !== String(value.$ne);
            if ('$in' in value) return value.$in.map(String).includes(String(row[key]));
        }
        return String(row[key]) === String(value);
    });
}
function query(value) { return { select() { return this; }, sort() { return this; }, session() { return this; }, lean: async () => clone(value) }; }
function fixture() {
    let state = {
        types: [
            { _id: id(1), ma_loai: 'khac', ten_loai: 'Khác', trang_thai: 'active' },
            { _id: id(2), ma_loai: 'nha_rieng', ten_loai: 'Nhà riêng', trang_thai: 'active' },
            { _id: id(3), ma_loai: 'kho_giao_hang', ten_loai: 'Kho giao hàng', trang_thai: 'inactive' }
        ],
        customers: [{ _id: id(11), ma_khach_hang: 'KH001', ten_khach_hang: 'Tên cũ', trang_thai: 'active' }],
        suppliers: [{ _id: id(12), ma_ncc: 'NCC001', ten_ncc: 'NCC' }],
        customerAddresses: [{ _id: id(21), khach_hang_id: id(11), ma_dia_chi: 'DCKH001', loai_dia_chi: 'kho_giao_hang', ten_nguoi_nhan: 'A', mac_dinh: true }],
        supplierAddresses: [{ _id: id(22), nha_cung_cap_id: id(12), ma_dia_chi: 'DCNCC001', loai_dia_chi: 'kho_giao_hang', ten_nguoi_nhan: 'B', mac_dinh: true }]
    };
    let sequence = 100, activeSession, failCreate = false;
    const events = [];
    const db = { async transaction(work) {
        assert.equal(activeSession, undefined, 'Writer joins one transaction');
        const before = clone(state); const session = { inTransaction: () => true };
        activeSession = session; events.push('begin');
        try { const result = await work(session); events.push('commit'); return result; }
        catch (error) { state = before; events.push('abort'); throw error; }
        finally { activeSession = undefined; }
    } };
    function writeOptions(options) {
        if (activeSession) assert.equal(options && options.session, activeSession, 'Every related mutation uses caller session');
    }
    function model(key) {
        function apply(row, update) {
            for (const [field, value] of Object.entries(update.$set || update)) if (!field.startsWith('$') && value !== undefined) row[field] = clone(value);
            for (const [field, amount] of Object.entries(update.$inc || {})) row[field] = Number(row[field] || 0) + amount;
        }
        return { db,
            find: filter => query(state[key].filter(row => matches(row, filter))),
            findOne: filter => query(state[key].find(row => matches(row, filter)) || null),
            findById: value => query(state[key].find(row => row._id === String(value)) || null),
            async create(payload, options) {
                writeOptions(options);
                if (failCreate && ['customerAddresses', 'supplierAddresses'].includes(key)) throw new Error('Fixture late write failure');
                const rows = (Array.isArray(payload) ? payload : [payload]).map(row => ({ _id: id(++sequence), ...clone(row) }));
                state[key].push(...rows); events.push('create:' + key); return Array.isArray(payload) ? rows : rows[0];
            },
            async updateMany(filter, update, options) {
                writeOptions(options); state[key].filter(row => matches(row, filter)).forEach(row => apply(row, update)); events.push('updateMany:' + key);
                return { modifiedCount: 1 };
            },
            async findOneAndUpdate(filter, update, options) {
                writeOptions(options);
                let row = state[key].find(item => matches(item, filter));
                if (!row && options && options.upsert) { row = { _id: id(++sequence), ...(update.$setOnInsert || {}) }; state[key].push(row); }
                if (row) apply(row, update);
                events.push('update:' + key); return clone(row || null);
            },
            async findByIdAndUpdate(value, update, options) { return this.findOneAndUpdate({ _id: value }, update, options); },
            countDocuments: filter => ({ session() { return this; }, then(resolve, reject) { return Promise.resolve(state[key].filter(row => matches(row, filter)).length).then(resolve, reject); } })
        };
    }
    const models = { LoaiDiaChiKhachHang: model('types'), KhachHang: model('customers'), NhaCungCap: model('suppliers'),
        DiaChiKhachHang: model('customerAddresses'), DiaChiNcc: model('supplierAddresses') };
    const lifecycle = createAddressTypeLifecycleService(models);
    const addressHelper = load('controllers/khachhangcontroller/helpers/address.helper.js', {
        '../../../models/kiot.model': models, '../../../utils/address': { normalizeAddress }, '../../../services/addressTypeLifecycle.service': lifecycle
    });
    const customerHelper = { normalizeCustomerPayload: body => ({ ten_khach_hang: body.ten_khach_hang || 'Tên mới', loai_khach_hang: 'ca_nhan', trang_thai: 'active' }),
        validateCustomerPayload: () => null, finalizeCustomerPayload: () => {} };
    const codes = { makeAddressCode: async () => 'DCKH' + (++sequence), makeCustomerCode: async () => 'KH' + (++sequence),
        getNextCustomerCodeSuggestion: async () => 'KH100', isValidCustomerImportCode: () => true, isValidAddressImportCode: () => true };
    const commonDeps = { '../../../models/kiot.model': models, '../helpers/address.helper': addressHelper,
        '../helpers/code.helper': codes, '../../../services/addressTypeWriteGuard.service': { validateAddressTypeAssignment } };
    const address = load('controllers/khachhangcontroller/services/address.service.js', commonDeps);
    const customer = load('controllers/khachhangcontroller/services/customer.service.js', { ...commonDeps, '../helpers/customer.helper': customerHelper });
    const supplierSource = fs.readFileSync(path.join(root, 'controllers/nhacungcapcontroller/helpers/common.helper.js'), 'utf8');
    const normalizeSupplierAddressPayload = vm.runInNewContext('(' + supplierSource.slice(supplierSource.indexOf('function normalizeSupplierAddressPayload'), supplierSource.indexOf('module.exports')) + ')', { normalizeAddress });
    const supplierCommon = { mongoose, DiaChiNhaCungCap: models.DiaChiNcc, NhaCungCap: models.NhaCungCap, LoaiDiaChiKhachHang: models.LoaiDiaChiKhachHang,
        normalizeIdParam: value => String(value || ''), normalizeSupplierAddressPayload, normalizeSupplierPayload: body => ({ ten_ncc: body.ten_ncc }),
        makeSupplierCode: async () => 'NCC' + (++sequence) };
    const supplierPermission = { assertSupplierAccess: async (_req, supplierId) => {
        if (!state.suppliers.some(row => row._id === String(supplierId))) throw Object.assign(new Error('Supplier not found'), { statusCode: 404 });
    } };
    const supplierAddress = load('controllers/nhacungcapcontroller/address.controller.js', {
        './helpers/common.helper': supplierCommon, './helpers/detail.helper': { buildSupplierReturnUrl: () => '/nha-cung-cap' },
        './helpers/excel.helper': { makeSupplierAddressCode: async () => 'DCNCC' + (++sequence) },
        '../../utils/supplierPermission': supplierPermission,
        '../../services/addressTypeWriteGuard.service': { validateAddressTypeAssignment }
    });
    const supplierExcel = load('controllers/nhacungcapcontroller/helpers/excel.helper.js', {
        './common.helper': supplierCommon, '../../../services/addressTypeLifecycle.service': lifecycle,
        './filter.helper': {}, './debt.helper': {}, './detail.helper': {}, './metrics.helper': {}
    });
    function parser(typeText, ownerField, ownerCode) {
        return { validateImportRows() {}, buildAddressBodyFromImportRow: row => row,
            buildCustomerBodyFromImportRow: row => row, buildSupplierBodyFromImportRow: row => row,
            parseCustomerImportBuffer: async () => ({ addressRows: [{ rowNumber: 2, data: { [ownerField]: ownerCode,
                ma_dia_chi: 'IMPORT' + (++sequence), ten_nguoi_nhan: 'Import', loai_dia_chi_text: typeText, mac_dinh: true } }] }),
            parseSupplierImportBuffer: async () => ({ addressRows: [{ rowNumber: 2, data: { [ownerField]: ownerCode,
                ma_dia_chi: 'IMPORT' + (++sequence), ten_nguoi_nhan: 'Import', loai_dia_chi_text: typeText, mac_dinh: true } }] }) };
    }
    async function importCustomer(typeText) {
        const service = load('controllers/khachhangcontroller/services/import.service.js', { ...commonDeps,
            '../helpers/customer.helper': customerHelper, '../../../services/khachHangImport.service': parser(typeText, 'ma_khach_hang', 'KH001') });
        return service.importExcelFile({ file: { originalname: 'fixture.xlsx', buffer: Buffer.from('fixture') } });
    }
    async function importSupplier(typeText) {
        const controller = load('controllers/nhacungcapcontroller/import.controller.js', {
            './helpers/common.helper': { ...supplierCommon, nhaCungCapImportService: parser(typeText, 'ma_ncc', 'NCC001') },
            './helpers/excel.helper': { ...supplierExcel, isValidSupplierImportCode: () => true, isValidSupplierAddressImportCode: () => true },
            '../../utils/supplierPermission': supplierPermission
        });
        return invoke(controller.importExcel, { file: { originalname: 'fixture.xlsx', buffer: Buffer.from('fixture') } });
    }
    return { state: () => state, events, address, customer, supplierAddress, addressHelper, supplierExcel,
        importCustomer, importSupplier, failCreate: () => { failCreate = true; } };
}
async function invoke(handler, req) {
    let location, failure;
    await handler(req, { redirect: value => { location = value; } }, error => { failure = error; });
    if (failure) throw failure;
    return location;
}

for (const code of ['kho_giao_hang', 'legacy_unknown', undefined]) {
    test('customer address omitted type preserves existing ' + String(code), async () => {
        const f = fixture(); f.state().customerAddresses[0].loai_dia_chi = code;
        await f.address.updateAddress({ customerId: id(11), addressId: id(21), body: { ten_nguoi_nhan: 'Sửa điện thoại', sdt_nguoi_nhan: '0900000000' } });
        assert.equal(f.state().customerAddresses[0].loai_dia_chi, code);
    });
    test('supplier address omitted type preserves existing ' + String(code), async () => {
        const f = fixture(); f.state().supplierAddresses[0].loai_dia_chi = code;
        await invoke(f.supplierAddress.updateAddress, { params: { addressId: id(22) }, body: { ten_nguoi_nhan: 'Sửa điện thoại', sdt_nguoi_nhan: '0900000000' } });
        assert.equal(f.state().supplierAddresses[0].loai_dia_chi, code);
    });
}
test('customer main edit retains inactive classification and does not reactivate type', async () => {
    const f = fixture();
    await f.customer.updateCustomer({ customerId: id(11), body: { ma_dia_chi: 'DCKH001', ten_nguoi_nhan: 'Tên mới', sdt_nguoi_nhan: '0900' } });
    assert.equal(f.state().customerAddresses[0].loai_dia_chi, 'kho_giao_hang'); assert.equal(f.state().types[2].trang_thai, 'inactive');
    assert.deepEqual(f.events.filter(value => value === 'begin' || value === 'commit'), ['begin', 'commit']);
});
test('customer main edit rejects assigning inactive before changing customer/default data', async () => {
    const f = fixture(); f.state().customerAddresses[0].loai_dia_chi = 'nha_rieng'; const before = clone(f.state());
    await assert.rejects(f.customer.updateCustomer({ customerId: id(11), body: { ma_dia_chi: 'DCKH001', ten_nguoi_nhan: 'X', loai_dia_chi: 'kho_giao_hang', mac_dinh: true } }), { code: 'address_type_inactive' });
    assert.deepEqual(f.state(), before);
});
test('new main customer address rejects inactive before creating the customer', async () => {
    const f = fixture(); const before = clone(f.state());
    await assert.rejects(f.customer.createCustomer({ body: { ten_nguoi_nhan: 'X', loai_dia_chi: 'kho_giao_hang' } }), { code: 'address_type_inactive' });
    assert.deepEqual(f.state(), before);
});
test('new main customer and address roll back together on a late address failure', async () => {
    const f = fixture(); const before = clone(f.state()); f.failCreate();
    await assert.rejects(f.customer.createCustomer({ body: { ten_nguoi_nhan: 'X', loai_dia_chi: 'nha_rieng' } }), /Fixture late write failure/);
    assert.deepEqual(f.state(), before);
});
for (const kind of ['customer', 'supplier']) {
    test(kind + ' new address with no type explicitly defaults to active Khác', async () => {
        const f = fixture(); const body = { ten_nguoi_nhan: 'X' };
        if (kind === 'customer') await f.address.addAddress({ customerId: id(11), body });
        else await invoke(f.supplierAddress.addAddress, { params: { id: id(12) }, body });
        assert.equal(f.state()[kind + 'Addresses'].at(-1).loai_dia_chi, 'khac');
    });
    test(kind + ' existing inactive address can explicitly retain its inactive type', async () => {
        const f = fixture(); f.state()[kind + 'Addresses'][0].trang_thai = 'inactive';
        const body = { ten_nguoi_nhan: 'X', loai_dia_chi: 'kho_giao_hang' };
        if (kind === 'customer') await f.address.updateAddress({ customerId: id(11), addressId: id(21), body });
        else await invoke(f.supplierAddress.updateAddress, { params: { addressId: id(22) }, body });
        assert.equal(f.state()[kind + 'Addresses'][0].loai_dia_chi, 'kho_giao_hang');
        assert.equal(f.state()[kind + 'Addresses'][0].trang_thai, 'inactive');
        assert.equal(f.state().types[2].trang_thai, 'inactive');
    });
    test(kind + ' address add rejects direct inactive assignment without changing defaults', async () => {
        const f = fixture(); const before = clone(f.state());
        const body = { ten_nguoi_nhan: 'X', loai_dia_chi: 'kho_giao_hang', mac_dinh: true };
        await assert.rejects(kind === 'customer' ? f.address.addAddress({ customerId: id(11), body })
            : invoke(f.supplierAddress.addAddress, { params: { id: id(12) }, body }), { code: 'address_type_inactive' });
        assert.deepEqual(f.state(), before);
    });
    test(kind + ' address update can explicitly select an active type', async () => {
        const f = fixture(); const body = { ten_nguoi_nhan: 'X', loai_dia_chi: 'nha_rieng' };
        if (kind === 'customer') await f.address.updateAddress({ customerId: id(11), addressId: id(21), body });
        else await invoke(f.supplierAddress.updateAddress, { params: { addressId: id(22) }, body });
        assert.equal(f.state()[kind + 'Addresses'][0].loai_dia_chi, 'nha_rieng');
    });
    test(kind + ' default reset rolls back if target address write fails', async () => {
        const f = fixture(); const before = clone(f.state()); f.failCreate(); const body = { ten_nguoi_nhan: 'X', loai_dia_chi: 'nha_rieng', mac_dinh: true };
        await assert.rejects(kind === 'customer' ? f.address.addAddress({ customerId: id(11), body })
            : invoke(f.supplierAddress.addAddress, { params: { id: id(12) }, body }), /Fixture late write failure/);
        assert.deepEqual(f.state(), before); assert.ok(f.events.includes('abort'));
    });
    for (const text of ['kho_giao_hang', '  Kho giao hàng  ', 'KHO GIAO HÀNG']) {
        test(kind + ' import rejects inactive code/name ' + text, async () => {
            const f = fixture(); const before = clone(f.state());
            const result = await (kind === 'customer' ? f.importCustomer(text) : f.importSupplier(text));
            assert.match(decodeURIComponent(result), /Ngừng sử dụng/); assert.deepEqual(f.state(), before);
        });
    }
    test(kind + ' import creates one new active type without suffix and saves address atomically', async () => {
        const f = fixture(); const result = await (kind === 'customer' ? f.importCustomer('Kho mới') : f.importSupplier('Kho mới'));
        assert.match(result, /success=imported/); assert.equal(f.state().types.filter(row => row.ten_loai === 'Kho mới').length, 1);
        assert.equal(f.state()[kind + 'Addresses'].at(-1).loai_dia_chi, 'kho_moi');
        assert.equal(f.state().types[2].trang_thai, 'inactive');
    });
}
test('building either import lookup is read-only and includes inactive types', async () => {
    const f = fixture(); const before = clone(f.state());
    for (const state of [await f.addressHelper.buildImportAddressTypeState(), await f.supplierExcel.buildSupplierImportAddressTypeState()]) {
        assert.equal(state.lookup.kho_giao_hang.trang_thai, 'inactive');
    }
    assert.deepEqual(f.state(), before); assert.deepEqual(f.events, []);
});
