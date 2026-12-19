const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const mongoose = require('mongoose');
const assert = require('node:assert/strict');
const { fixture, ids } = require('./vehicle-customers.fixture');
const idOf = value => String(value?._id || value || '');
const field = (row, key) => key.split('.').reduce((value, part) => value?.[part], row);
function matches(row, filter) {
    return Object.entries(filter).every(([key, expected]) => {
        if (key === '$expr') return idOf(field(row, expected.$eq[0].slice(1))) === idOf(field(row, expected.$eq[1].slice(1)));
        const value = field(row, key);
        if (expected?.$in) return expected.$in.some(item => idOf(item) === idOf(value));
        if (expected?.$nin) return !expected.$nin.includes(value);
        if (expected && Object.prototype.hasOwnProperty.call(expected, '$ne')) return idOf(value) !== idOf(expected.$ne);
        return idOf(value) === idOf(expected);
    });
}

function customerVehicleFixture(initialLinks = []) {
    const base = fixture(initialLinks);
    base.partners[0].ma_doi_tac = 'DTGH0001';
    base.partners[1].ma_doi_tac = 'DTGH0002';
    const trips = [
        { _id: '500000000000000000000001', xe_id: ids.vehicle, doi_tac_giao_hang_id: ids.partner, cua_hang_id: ids.store, trang_thai: 'hoan_thanh', trang_thai_du_lieu: 'active' },
        { _id: '500000000000000000000002', xe_id: ids.otherVehicle, doi_tac_giao_hang_id: ids.partner, cua_hang_id: ids.store, trang_thai: 'dang_giao', trang_thai_du_lieu: 'active' }
    ];
    base.vehicles[0].tai_xe_ten = 'Nguyễn Văn A';
    base.vehicles[1].tai_xe_ten = 'Trần Văn B';
    function query(value) {
        return { select() { return this; }, populate() {
            value = value.map(link => ({ ...link, doi_tac_giao_hang_id: base.partners.find(partner => idOf(partner._id) === idOf(link.doi_tac_giao_hang_id)) || null }));
            return this;
        }, async lean() { return structuredClone(value); } };
    }
    let aggregateCalls = 0;
    const models = {
        KhachHang: { findOne(filter) { return query(base.customers.find(row => matches(row, filter))); } },
        KhachHangNhaXe: { find(filter) { return query(base.links.filter(row => matches(row, filter))); } },
        XeVanChuyen: { find(filter) { return query(base.vehicles.filter(row => matches(row, filter))); } },
        VanDon: { async aggregate(pipeline) {
            aggregateCalls++;
            assert.equal(idOf(pipeline[0].$match.khach_hang_id), ids.customer);
            assert.equal(idOf(pipeline[0].$match.cua_hang_id), ids.store);
            assert.equal(pipeline[1].$lookup.from, 'chuyen_xe');
            assert.equal(pipeline[4].$group._id.order.$ifNull[0], '$don_hang_id');
            const distinct = new Map();
            for (const row of base.shipments.filter(row => matches(row, pipeline[0].$match))) {
                const trip = trips.find(trip => idOf(trip._id) === idOf(row.chuyen_xe_id));
                if (!trip || !matches({ ...row, trip }, pipeline[3].$match)) continue;
                const order = idOf(row.don_hang_id || row.hoa_don_id || row._id);
                distinct.set([idOf(trip.xe_id), row.trang_thai, order].join(':'), { vehicle: trip.xe_id, status: row.trang_thai });
            }
            const counts = new Map();
            for (const { vehicle, status } of distinct.values()) {
                if (!counts.has(idOf(vehicle))) counts.set(idOf(vehicle), { _id: vehicle, da_giao: 0, dang_giao: 0 });
                const row = counts.get(idOf(vehicle));
                if (status === 'completed') row.da_giao++;
                if (status === 'shipping') row.dang_giao++;
            }
            return [...counts.values()];
        } }
    };
    const module = { exports: {} };
    const filename = path.resolve(__dirname, '../../controllers/khachhangcontroller/services/vehicles.service.js');
    vm.runInNewContext(fs.readFileSync(filename, 'utf8'), { module, require(name) {
        if (name === 'mongoose') return mongoose;
        if (name === '../../../models/kiot.model') return models;
        throw new Error('Unexpected dependency: ' + name);
    } }, { filename });
    return { base, trips, get aggregateCalls() { return aggregateCalls; },
        load(extra = {}) { return module.exports.loadCustomerVehiclesTab({ customerId: ids.customer, req: { user: { cua_hang_id: ids.store } }, ...extra }); } };
}
module.exports = { customerVehicleFixture, ids };
