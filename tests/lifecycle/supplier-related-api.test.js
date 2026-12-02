const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const express = require('express');
const mongoose = require('mongoose');
const { once } = require('node:events');
const auth = require('../../middlewares/auth.middleware');
const permission = require('../../utils/supplierPermission');
const { validateAddressTypeAssignment } = require('../../services/addressTypeWriteGuard.service');

// Actual address/export controllers and supplier access policy, isolated from
// app/environment/database initialization by memory-only model collaborators.
const root = path.resolve(__dirname, '../..');
const id = number => String(number).padStart(24, '0');
const storeA = id(1), storeB = id(2), own = id(11), foreign = id(12), shared = id(13), inactive = id(14);
const suppliers = [
    { _id: own, cua_hang_id: storeA, trang_thai: 'active', ten_ncc: 'Cửa hàng A' },
    { _id: foreign, cua_hang_id: storeB, trang_thai: 'active', ten_ncc: 'Cửa hàng B' },
    { _id: shared, cua_hang_id: null, trang_thai: 'inactive', ten_ncc: 'Dùng chung' },
    { _id: inactive, cua_hang_id: storeA, trang_thai: 'inactive', ten_ncc: 'Ngừng hoạt động' }
];
const addresses = suppliers.map((supplier, index) => ({ _id: id(21 + index), nha_cung_cap_id: supplier._id,
    ten_nguoi_nhan: supplier.ten_ncc, trang_thai: 'active', mac_dinh: false }));
const calls = { supplierReads: [], addressReads: [], writes: [], exports: [] };
const ref = value => String(value && value._id || value || '');
function matches(row, filter) {
    return Object.entries(filter).every(([key, value]) => {
        if (key === '$or') return value.some(branch => matches(row, branch));
        if (value && value.$ne != null) return ref(row[key]) !== ref(value.$ne);
        return value === null ? row[key] == null : ref(row[key]) === ref(value);
    });
}
function query(value) { return { sort() { return this; }, session() { return this; }, lean: async () => value }; }
const NhaCungCap = {
    findOne(filter) { calls.supplierReads.push(filter); return query(suppliers.find(row => matches(row, filter)) || null); },
    findById() { throw new Error('Unscoped supplier read must not be used by related APIs'); }
};
const DiaChiNhaCungCap = {
    db: { transaction: async work => work({ inTransaction: () => true }) },
    find(filter) { calls.addressReads.push(filter); return query(addresses.filter(row => matches(row, filter))); },
    findOne(filter) { return query(addresses.find(row => matches(row, filter)) || null); },
    findById(addressId) { return query(addresses.find(row => row._id === ref(addressId)) || null); },
    async create(payload) {
        const row = Array.isArray(payload) ? payload[0] : payload;
        calls.writes.push({ operation: 'create', payload: row });
        const result = { _id: id(99), ...row }; return Array.isArray(payload) ? [result] : result;
    },
    async updateMany(filter, update) { calls.writes.push({ operation: 'updateMany', filter, update }); return { modifiedCount: 1 }; },
    async findByIdAndUpdate(addressId, update) {
        calls.writes.push({ operation: 'update', addressId, update }); return addresses.find(row => row._id === ref(addressId)) || null;
    },
    async findOneAndUpdate(filter, update) {
        calls.writes.push({ operation: 'update', filter, update }); return addresses.find(row => matches(row, filter)) || null;
    }
};
const commonSource = fs.readFileSync(path.join(root, 'controllers/nhacungcapcontroller/helpers/common.helper.js'), 'utf8');
const addressNormalizer = vm.runInNewContext('(' + commonSource.slice(commonSource.indexOf('function normalizeSupplierAddressPayload'), commonSource.indexOf('module.exports')) + ')', {
    normalizeAddress: require('../../utils/address').normalizeAddress
});
const common = { mongoose, NhaCungCap, DiaChiNhaCungCap, normalizeIdParam: value => String(value || '').trim(),
    LoaiDiaChiKhachHang: { findOne: filter => query(filter.ma_loai === 'khac' ? { ma_loai: 'khac', ten_loai: 'Khác', trang_thai: 'active' } : null) },
    normalizeSupplierAddressPayload: addressNormalizer,
    resolveStoreId: async req => ref(req.session.cua_hang_id),
    async handleSupplierDebtExport(res, supplier, storeId) { calls.exports.push({ supplier: supplier._id, storeId, section: 'debt' }); res.json({ supplier: supplier._id, section: 'debt' }); }
};
function load(relative, dependencies) {
    const module = { exports: {} };
    vm.runInNewContext(fs.readFileSync(path.join(root, relative), 'utf8'), {
        module, exports: module.exports, console,
        require(name) { assert(Object.hasOwn(dependencies, name), 'Unexpected related API dependency ' + name); return dependencies[name]; }
    }, { filename: relative });
    return module.exports;
}
const addressController = load('controllers/nhacungcapcontroller/address.controller.js', {
    './helpers/common.helper': common,
    './helpers/detail.helper': { buildSupplierReturnUrl: supplierId => '/nha-cung-cap#s-' + supplierId },
    './helpers/excel.helper': { makeSupplierAddressCode: async () => 'DC-FIXTURE' },
    '../../utils/supplierPermission': permission,
    '../../services/addressTypeWriteGuard.service': { validateAddressTypeAssignment }
});
const exportController = load('controllers/nhacungcapcontroller/export.controller.js', {
    './helpers/common.helper': common, './helpers/filter.helper': {}, './helpers/metrics.helper': {},
    './helpers/excel.helper': { async exportSupplierDetailWorkbook(section, supplier, storeId) {
        calls.exports.push({ section, supplier: supplier._id, storeId });
        return { filename: 'supplier.xlsx', workbook: { xlsx: { write: async res => res.write('XLSX:' + supplier._id + ':' + section) } } };
    } },
    '../../utils/supplierPermission': permission
});

async function main() {
    const app = express(); app.use(express.json()); app.use(express.urlencoded({ extended: false }));
    app.use((req, _res, next) => {
        const role = req.get('x-test-role') || 'admin';
        req.isAuthenticated = () => role !== 'logged-out';
        req.user = role === 'logged-out' ? null : { vai_tro: role, trang_thai: 'active', cua_hang_id: storeA };
        req.session = { cua_hang_id: req.get('x-test-store') || storeA }; next();
    });
    app.use(auth.isAuthenticated);
    app.get('/nha-cung-cap/:id/dia-chi', addressController.listAddresses);
    app.post('/nha-cung-cap/:id/dia-chi', addressController.addAddress);
    app.post('/nha-cung-cap/dia-chi/:addressId/update', addressController.updateAddress);
    app.post('/nha-cung-cap/dia-chi/:addressId/deactivate', addressController.removeAddress);
    app.get('/nha-cung-cap/:id/export/:section', exportController.exportSupplierDetail);
    app.use((error, _req, res, _next) => res.status(error.status || error.statusCode || 500).json({ message: error.message }));
    const server = app.listen(0, '127.0.0.1');
    try {
        await once(server, 'listening');
        const baseUrl = 'http://127.0.0.1:' + server.address().port;
        async function request(url, { method = 'GET', body, store, role } = {}) {
            return fetch(baseUrl + url, { method, redirect: 'manual', headers: { accept: 'application/json',
                ...(body ? { 'content-type': 'application/json' } : {}), ...(store ? { 'x-test-store': store } : {}), ...(role ? { 'x-test-role': role } : {})
            }, body: body ? JSON.stringify(body) : undefined });
        }
        for (const options of [{ role: 'logged-out' }, { role: 'nhan_vien' }, { store: 'invalid' }]) {
            const response = await request('/nha-cung-cap/' + own + '/dia-chi', options);
            assert([401, 403].includes(response.status));
        }
        const beforeReads = calls.addressReads.length;
        assert.equal((await request('/nha-cung-cap/' + foreign + '/dia-chi')).status, 404);
        assert.equal(calls.addressReads.length, beforeReads, 'Private supplier denial precedes address listing');
        assert.equal((await request('/nha-cung-cap/' + foreign + '/dia-chi', { method: 'POST', body: { ten_nguoi_nhan: 'Forged', mac_dinh: true } })).status, 404);
        for (const action of ['update', 'deactivate']) {
            assert.equal((await request('/nha-cung-cap/dia-chi/' + id(22) + '/' + action, { method: 'POST', body: { ten_nguoi_nhan: 'Forged', mac_dinh: true } })).status, 404);
        }
        assert.equal(calls.writes.length, 0, 'Denied private supplier writes cannot reset default addresses, insert or update');
        for (const section of ['info', 'address', 'history', 'debt', 'xnb', 'hang-hoa', 'hoa-don-gop']) {
            assert.equal((await request('/nha-cung-cap/' + foreign + '/export/' + section)).status, 404, section);
        }
        assert.equal(calls.exports.length, 0);
        let response = await request('/nha-cung-cap/' + own + '/dia-chi');
        assert.equal(response.status, 200); assert.equal((await response.json()).data[0].nha_cung_cap_id, own);
        for (const supplierId of [shared, inactive]) {
            response = await request('/nha-cung-cap/' + supplierId + '/dia-chi'); assert.equal(response.status, 200);
            response = await request('/nha-cung-cap/' + supplierId + '/export/info'); assert.equal(response.status, 200);
            assert.match(await response.text(), new RegExp('XLSX:' + supplierId + ':info'));
            response = await request('/nha-cung-cap/' + supplierId + '/export/debt'); assert.equal(response.status, 200);
            assert.equal((await response.json()).supplier, supplierId);
        }
        assert.ok(calls.supplierReads.every(filter => !Object.hasOwn(filter, 'trang_thai')), 'History access must not require active supplier');
        response = await request('/nha-cung-cap/' + own + '/dia-chi', { method: 'POST', body: { ten_nguoi_nhan: 'Own update', nha_cung_cap_id: foreign, mac_dinh: true } });
        assert.equal(response.status, 302);
        assert.equal(calls.writes.at(-1).payload.nha_cung_cap_id, own, 'Address parent comes from authorized route, not forged body');
        assert.equal(calls.writes.at(-2).filter.nha_cung_cap_id, own);
        response = await request('/nha-cung-cap/dia-chi/' + id(21) + '/update', { method: 'POST', body: { ten_nguoi_nhan: 'Own edited', nha_cung_cap_id: foreign, mac_dinh: true } });
        assert.equal(response.status, 302);
        assert.equal(Object.hasOwn(calls.writes.at(-1).update, 'nha_cung_cap_id'), false, 'Editing an address cannot reassign its supplier');
        response = await request('/nha-cung-cap/dia-chi/' + id(23) + '/deactivate', { method: 'POST', body: {} });
        assert.equal(response.status, 302); assert.equal(calls.writes.at(-1).update.$set.trang_thai, 'inactive');
        response = await request('/nha-cung-cap/' + foreign + '/export/info', { store: storeB }); assert.equal(response.status, 200);
        response = await request('/nha-cung-cap/' + own + '/export/info', { store: storeB }); assert.equal(response.status, 404);
        response = await request('/nha-cung-cap/' + shared + '/dia-chi', { store: storeB }); assert.equal(response.status, 200);
        console.log('PASS supplier related address/export APIs: private-store reads/writes blocked before side effects, authorized/shared access, inactive history export, parent/field scoping, roles and invalid working store; no DB.');
    } finally { await new Promise(resolve => server.close(resolve)); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
