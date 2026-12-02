const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const mongoose = require('mongoose');
const root = path.resolve(__dirname, '../..');
const permission = require('../../utils/supplierPermission');
const { validateAddressTypeAssignment } = require('../../services/addressTypeWriteGuard.service');
const id = n => String(n).padStart(24, '0');
const data = {
    NhaCungCap: [{ _id: id(1), cua_hang_id: id(10), trang_thai: 'active' },
        { _id: id(2), cua_hang_id: id(20), trang_thai: 'active' }, { _id: id(3), cua_hang_id: null, trang_thai: 'inactive' }],
    Kho: [{ _id: id(11), cua_hang_id: id(10), trang_thai: 'active' }, { _id: id(21), cua_hang_id: id(20), trang_thai: 'active' }],
    LoHang: [{ _id: id(30), kho_id: id(11), nha_cung_cap_id: id(1) }, { _id: id(31), kho_id: id(21), nha_cung_cap_id: id(2) }],
    DiaChiDoiTuong: [{ _id: id(40), nha_cung_cap_id: id(1), trang_thai: 'active' }, { _id: id(41), nha_cung_cap_id: id(2), trang_thai: 'active' },
        { _id: id(42), nha_cung_cap_id: id(3), trang_thai: 'active' }]
};
const clone = value => JSON.parse(JSON.stringify(value));
const ref = value => String(value && value._id || value || '');
const matches = (row, filter) => Object.entries(filter).every(([key, expected]) => {
    if (key === '$or') return expected.some(branch => matches(row, branch));
    if (expected && expected.$in) return expected.$in.some(value => ref(value) === ref(row[key]));
    return expected == null ? row[key] == null : ref(row[key]) === ref(expected);
});
function query(value) {
    const q = { select() { return q; }, populate() { return q; }, sort() { return q; }, session() { return q; },
        async lean() { return clone(value); }, then(ok, fail) { return Promise.resolve(clone(value)).then(ok, fail); } };
    return q;
}
const writes = [], models = {};
for (const name of Object.keys(data)) models[name] = {
    find: filter => query(data[name].filter(row => matches(row, filter))),
    findOne: filter => query(data[name].find(row => matches(row, filter)) || null),
    findById: value => query(data[name].find(row => ref(row._id) === ref(value)) || null),
    async create(payload) { writes.push({ name, payload: clone(payload) }); return payload; },
    async findOneAndUpdate(filter, update) {
        const row = data[name].find(row => matches(row, filter));
        if (!row) return null; writes.push({ name, payload: clone(update.$set) }); return { ...row, ...update.$set };
    },
    async findByIdAndUpdate(value, update) { return models[name].findOneAndUpdate({ _id: value }, update); }
};
models.DiaChiNcc = models.DiaChiDoiTuong;
models.DiaChiDoiTuong.db = { transaction: async work => work({ inTransaction: () => true }) };
models.LoaiDiaChiKhachHang = { findOne: filter => query(filter.ma_loai === 'khac'
    ? { ma_loai: 'khac', ten_loai: 'Khác', trang_thai: 'active' }
    : filter.ma_loai === 'legacy_type' ? { ma_loai: 'legacy_type', ten_loai: 'Loại cũ', trang_thai: 'inactive' } : null) };
const filename = path.join(root, 'controllers/apiKho.controller.js');
const dependencies = Object.fromEntries([...fs.readFileSync(filename, 'utf8').matchAll(/require\('([^']+)'\)/g)].map(match => [match[1], {}]));
Object.assign(dependencies, { mongoose, '../models/kiot.model': models,
    '../utils/supplierPermission': permission, '../utils/warehousePermission': require('../../utils/warehousePermission'),
    '../services/addressTypeWriteGuard.service': { validateAddressTypeAssignment } });
const moduleUnderTest = { exports: {} };
vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
    module: moduleUnderTest, exports: moduleUnderTest.exports, console,
    require(name) { assert(Object.hasOwn(dependencies, name)); return dependencies[name]; }
}, { filename });
const controller = moduleUnderTest.exports;
async function call(handler, body = {}, params = {}, query = {}) {
    const req = { body, params, query, user: { vai_tro: 'admin', trang_thai: 'active', cua_hang_id: id(10) },
        session: { cua_hang_id: id(10) }, headers: { accept: 'application/json' }, isAuthenticated: () => true };
    const res = { code: 200, status(value) { res.code = value; return res; }, json(value) { res.body = value; return res; } };
    await controller[handler](req, res, error => { throw error; }); return res;
}
async function main() {
    for (const body of [
        { kho_id: id(11), nha_cung_cap_id: id(2) },
        { kho_id: id(21), nha_cung_cap_id: id(2) },
        { kho_id: id(11), nha_cung_cap_id: id(1), cua_hang_id: id(20) }
    ]) assert([403, 404].includes((await call('postLoHang', body)).code));
    assert.equal(writes.length, 0);
    assert.equal((await call('putLoHangId', { ten_lo: 'forged' }, { id: id(31) })).code, 403);
    assert.equal((await call('putLoHangId', { nha_cung_cap_id: id(2) }, { id: id(30) })).code, 404);
    assert.equal((await call('putLoHangId', { kho_id: id(21) }, { id: id(30) })).code, 409);
    assert.equal((await call('postDiaChiDoiTuong', { nha_cung_cap_id: id(2) })).code, 404);
    assert.equal((await call('putDiaChiDoiTuongId', { ghi_chu: 'forged' }, { id: id(41) })).code, 404);
    assert.equal((await call('putDiaChiDoiTuongId', { nha_cung_cap_id: id(2) }, { id: id(40) })).code, 404);
    assert.equal((await call('getNhaCungCapIdDiaChi', {}, { id: id(2) })).code, 404);
    assert.equal(writes.length, 0, 'Unauthorized supplier references must never reach a write');
    let result = await call('postLoHang', { kho_id: id(11), nha_cung_cap_id: id(1) });
    assert.equal(result.code, 201); assert.equal(ref(result.body.data.cua_hang_id), id(10));
    assert.equal((await call('putLoHangId', { ten_lo: 'Hợp lệ' }, { id: id(30) })).code, 200);
    assert.equal((await call('postDiaChiDoiTuong', { nha_cung_cap_id: id(3), ghi_chu: 'Shared inactive history address' })).code, 201);
    assert.equal(writes.at(-1).payload.loai_dia_chi, 'khac', 'Only new addresses default a missing category');
    const beforeInactiveWrite = writes.length;
    assert.equal((await call('postDiaChiDoiTuong', { nha_cung_cap_id: id(1), loai_dia_chi: 'legacy_type' })).code, 409);
    assert.equal(writes.length, beforeInactiveWrite, 'New inactive assignment is rejected before any address write');
    data.DiaChiDoiTuong[0].loai_dia_chi = 'legacy_type';
    assert.equal((await call('putDiaChiDoiTuongId', { ghi_chu: 'Keep old classification' }, { id: id(40) })).code, 200);
    assert.equal(Object.hasOwn(writes.at(-1).payload, 'loai_dia_chi'), false, 'Generic metadata save does not replace legacy type with Khác');
    result = await call('getNhaCungCapIdDiaChi', {}, { id: id(3) }); assert.equal(result.code, 200);
    assert.equal(result.body.data[0]._id, id(42));
    result = await call('getDiaChiDoiTuong'); assert.equal(result.code, 200);
    assert.deepEqual(result.body.data.map(row => row._id).sort(), [id(40), id(42)], 'List must retain shared/inactive history and exclude another store private addresses');
    data.NhaCungCap.forEach((row, index) => { row.ma_ncc = 'NCC000' + (index + 1); });
    const importModule = { exports: {} };
    const importFilename = path.join(root, 'controllers/nhacungcapcontroller/import.controller.js');
    const importDeps = {
        '../../utils/supplierPermission': permission,
        './helpers/common.helper': { NhaCungCap: models.NhaCungCap, DiaChiNhaCungCap: models.DiaChiDoiTuong,
            normalizeSupplierAddressPayload: body => ({ ...body }), normalizeSupplierPayload: body => ({ ...body }),
            nhaCungCapImportService: { async parseSupplierImportBuffer() { return { supplierRows: [], addressRows: [{ rowNumber: 2, data: {
                ma_ncc: 'NCC0002', ten_nguoi_nhan: 'Foreign address', mac_dinh: true
            } }] }; }, validateImportRows() {}, buildAddressBodyFromImportRow: body => body } },
        './helpers/excel.helper': { isValidSupplierImportCode: () => true, isValidSupplierAddressImportCode: () => true,
            makeSupplierAddressCode: async () => 'DCNCC_TEST', buildSupplierImportAddressTypeState: async () => ({}),
            resolveSupplierImportAddressType: async () => 'khac' }
    };
    vm.runInNewContext(fs.readFileSync(importFilename, 'utf8'), { module: importModule, exports: importModule.exports,
        require: name => { assert(Object.hasOwn(importDeps, name)); return importDeps[name]; } }, { filename: importFilename });
    let redirected; const previousWrites = writes.length;
    await importModule.exports.importExcel({ file: { buffer: Buffer.from('fixture'), originalname: 'fixture.xlsx' },
        user: { vai_tro: 'admin', trang_thai: 'active', cua_hang_id: id(10) }, session: { cua_hang_id: id(10) }, isAuthenticated: () => true },
    { redirect: url => { redirected = url; } }, error => { throw error; });
    assert.match(decodeURIComponent(redirected), /phạm vi cửa hàng/);
    assert.equal(writes.length, previousWrites, 'Excel address imports must check private supplier access before resetting defaults or writing');
    console.log('PASS generic supplier APIs: lot warehouse/actor binding, omitted/forged store scope, private supplier/address parent checks, reparent denial and inactive/shared history; no DB.');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
