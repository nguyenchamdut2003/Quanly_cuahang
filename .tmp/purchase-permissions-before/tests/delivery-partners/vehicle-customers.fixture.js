const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const mongoose = require('mongoose');
const assert = require('node:assert/strict');
const ids = { store: '100000000000000000000001', otherStore: '100000000000000000000002', partner: '200000000000000000000001', otherPartner: '200000000000000000000002', vehicle: '300000000000000000000001', otherVehicle: '300000000000000000000002', customer: '400000000000000000000001', customer2: '400000000000000000000002', foreignCustomer: '400000000000000000000003' };
const idOf = value => String(value?._id || value || '');
function matches(row, filter) {
    return Object.entries(filter).every(([key, expected]) => {
        if (key === '$or') return expected.some(branch => matches(row, branch));
        if (expected?.$in) return expected.$in.some(value => idOf(value) === idOf(row[key]));
        if (expected?.$nin) return !expected.$nin.includes(row[key]);
        if (expected && Object.prototype.hasOwnProperty.call(expected, '$ne')) return idOf(row[key]) !== idOf(expected.$ne);
        if (expected === null) return row[key] == null;
        return idOf(row[key]) === idOf(expected);
    });
}
function fixture(initialLinks = []) {
    let links = structuredClone(initialLinks);
    let transaction = false, failCustomer = '', ended = 0;
    const customers = [
        { _id: ids.customer, cua_hang_id: ids.store, trang_thai: 'active', ma_khach_hang: 'KH0001', ten_khach_hang: 'Nguyễn An', sdt: '0901234567' },
        { _id: ids.customer2, cua_hang_id: ids.store, trang_thai: 'active', ma_khach_hang: 'KH0002', ten_khach_hang: 'Trần Bình', sdt: '0912345678' },
        { _id: ids.foreignCustomer, cua_hang_id: ids.otherStore, trang_thai: 'active', ma_khach_hang: 'KH0003', ten_khach_hang: 'Khách cửa hàng khác' }
    ];
    const partners = [{ _id: ids.partner, trang_thai: 'active', ten_doi_tac: 'Nhà xe Hiệp Phát' }, { _id: ids.otherPartner, trang_thai: 'active' }];
    const vehicles = [{ _id: ids.vehicle, doi_tac_giao_hang_id: ids.partner, trang_thai: 'active', ma_xe: 'XE00001', bien_so_xe: '51C-12345' }, { _id: ids.otherVehicle, doi_tac_giao_hang_id: ids.partner, trang_thai: 'active', ma_xe: 'XE00002', bien_so_xe: '51C-67890' }];
    const shipments = [
        { _id: 's1', don_hang_id: 'order1', cua_hang_id: ids.store, khach_hang_id: ids.customer, trang_thai: 'draft' },
        { _id: 's2', don_hang_id: 'order1', cua_hang_id: ids.store, khach_hang_id: ids.customer, trang_thai: 'draft' },
        { _id: 's3', don_hang_id: 'order2', cua_hang_id: ids.store, khach_hang_id: ids.customer, trang_thai: 'shipping' },
        { _id: 's4', don_hang_id: 'order3', cua_hang_id: ids.otherStore, khach_hang_id: ids.customer, trang_thai: 'draft' },
        { _id: 's5', don_hang_id: 'order4', cua_hang_id: ids.store, khach_hang_id: ids.customer, trang_thai: 'draft', loai_van_don: 'lay_hang_tra' }
    ];
    const session = {
        async withTransaction(task) {
            const before = structuredClone(links); transaction = true;
            try { await task(); } catch (error) { links = before; throw error; }
            finally { transaction = false; }
        },
        async endSession() { ended++; }
    };
    function query(value) {
        return { select() { return this; }, sort() { return this; }, session() { return this; },
            async lean() { return structuredClone(value); }, then(resolve, reject) { return Promise.resolve(value).then(resolve, reject); } };
    }
    function writing(options) { assert.equal(transaction, true); assert.equal(options.session, session); }
    const models = {
        DoiTacGiaoHang: { findOne(filter) { return query(partners.find(row => matches(row, filter))); } },
        XeVanChuyen: { findOne(filter) { return query(vehicles.find(row => matches(row, filter))); } },
        KhachHang: { find(filter) { return query(customers.filter(row => matches(row, filter))); } },
        KhachHangNhaXe: {
            find(filter) { return query(links.filter(row => matches(row, filter))); },
            findOne(filter) { return query(links.find(row => matches(row, filter))); },
            async updateMany(filter, update, options) { writing(options); links.filter(row => matches(row, filter)).forEach(row => Object.assign(row, update.$set)); },
            async updateOne(filter, update, options) {
                writing(options);
                if (filter.khach_hang_id === failCustomer) throw new Error('Simulated write failure');
                let row = links.find(row => matches(row, filter));
                if (!row) { row = { ...filter, mac_dinh: false, xe_mac_dinh_id: null }; links.push(row); }
                Object.assign(row, structuredClone(update.$set));
            }
        },
        VanDon: { async aggregate(pipeline) {
            assert.equal(pipeline[0].$match.trang_thai, 'draft');
            assert.equal(idOf(pipeline[0].$match.cua_hang_id), ids.store);
            assert.equal(pipeline[1].$group._id.order.$ifNull[0], '$don_hang_id');
            const groups = new Map();
            for (const row of shipments.filter(row => matches(row, pipeline[0].$match))) {
                if (!groups.has(row.khach_hang_id)) groups.set(row.khach_hang_id, new Set());
                groups.get(row.khach_hang_id).add(row.don_hang_id || row.hoa_don_id || row._id);
            }
            return [...groups].map(([_id, orders]) => ({ _id, count: orders.size }));
        } }
    };
    const filename = path.resolve(__dirname, '../../controllers/dotacgiaohangcontroller/vehicle-customers.controller.js');
    const controller = {};
    vm.runInNewContext(fs.readFileSync(filename, 'utf8'), { exports: controller, require(name) {
        if (name === 'mongoose') return { ...mongoose, startSession: async () => session };
        if (name === '../../models/kiot.model') return models;
        throw new Error('Unexpected dependency: ' + name);
    } }, { filename });
    function req(body = {}, extra = {}) { return { params: { id: ids.partner, vehicleId: ids.vehicle }, user: { cua_hang_id: ids.store }, body, ...extra }; }
    async function invoke(handler, body, extra) {
        const res = { statusCode: 200, status(code) { this.statusCode = code; return this; }, json(value) { this.body = value; return this; } };
        await handler(req(body, extra), res);
        return res;
    }
    return { ids, customers, partners, vehicles, shipments, controller, req,
        get links() { return links; }, get ended() { return ended; }, failOn(id) { failCustomer = id; },
        save(body, extra) { return invoke(controller.saveCustomers, { xe_id: ids.vehicle, ...body }, extra); },
        list(extra) { return invoke(controller.getCustomers, {}, extra); } };
}
module.exports = { fixture, ids };
