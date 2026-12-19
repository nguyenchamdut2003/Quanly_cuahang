const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const ejs = require('ejs');
const { customerVehicleFixture, ids } = require('./customer-vehicles.fixture');
const choose = (khach_hang_id, uu_tien = false) => ({ khach_hang_id, uu_tien });
const initial = () => [{ khach_hang_id: ids.customer, doi_tac_giao_hang_id: ids.partner, xe_ids: [ids.vehicle, ids.otherVehicle], xe_mac_dinh_id: ids.vehicle, mac_dinh: true, trang_thai: 'active' }];

test('customer tab lists assigned vehicles, driver/plate and the customer default', async () => {
    const f = customerVehicleFixture(initial());
    const ctx = await f.load();
    assert.equal(ctx.customerVehicles.length, 2);
    assert.equal(ctx.customerVehicles[0].ma_xe, 'XE00001');
    assert.equal(ctx.customerVehicles[0].ma_doi_tac, 'DTGH0001');
    assert.equal(ctx.customerVehicles[0].ten_doi_tac, 'Nhà xe Hiệp Phát');
    assert.equal(ctx.customerVehicles[0].tai_xe_ten, 'Nguyễn Văn A');
    assert.equal(ctx.customerVehicles[0].bien_so_xe, '51C-12345');
    assert.equal(ctx.customerVehicles[0].uu_tien, true);
    assert.equal(ctx.customerVehicles[1].uu_tien, false);
});

test('legacy defaults are included once and fleet defaults do not override customer preference', async () => {
    const f = customerVehicleFixture([{ ...initial()[0], xe_ids: [ids.vehicle] }]);
    f.base.vehicles[1].mac_dinh = true;
    assert.equal((await f.load()).customerVehicles.length, 1);
    f.base.links[0].mac_dinh = false;
    assert.equal((await f.load()).customerVehicles[0].uu_tien, false);
});

test('delivery counts are per customer/vehicle, deduplicate orders and exclude returns/other stores', async () => {
    const f = customerVehicleFixture(initial());
    const shipment = { khach_hang_id: ids.customer, cua_hang_id: ids.store, doi_tac_giao_hang_id: ids.partner, chuyen_xe_id: f.trips[0]._id, trang_thai: 'completed' };
    f.base.shipments.splice(0, f.base.shipments.length,
        { ...shipment, _id: 's1', don_hang_id: 'order1' },
        { ...shipment, _id: 's2', don_hang_id: 'order1' },
        { ...shipment, _id: 's3', hoa_don_id: 'invoice1' },
        { ...shipment, _id: 's4', don_hang_id: 'order2', trang_thai: 'shipping' },
        { ...shipment, _id: 's5', don_hang_id: 'order3', cua_hang_id: ids.otherStore },
        { ...shipment, _id: 's6', don_hang_id: 'order4', khach_hang_id: ids.customer2 },
        { ...shipment, _id: 's7', don_hang_id: 'order5', loai_van_don: 'lay_hang_tra' },
        { ...shipment, _id: 's8', don_hang_id: 'order6', chuyen_xe_id: f.trips[1]._id, trang_thai: 'shipping' });
    const rows = (await f.load()).customerVehicles;
    assert.equal(rows[0].da_giao, 2);
    assert.equal(rows[0].dang_giao, 1);
    assert.equal(rows[1].da_giao, 0);
    assert.equal(rows[1].dang_giao, 1);
    f.trips[0].trang_thai = 'huy';
    assert.equal((await f.load()).customerVehicles[0].da_giao, 0);
});

test('priority changes use the existing assignment data and keep every assigned vehicle', async () => {
    const f = customerVehicleFixture(initial());
    await f.base.save({ xe_id: ids.otherVehicle, action: 'priority', ...choose(ids.customer, true) });
    let rows = (await f.load()).customerVehicles;
    assert.equal(rows.length, 2);
    assert.equal(rows[0].uu_tien, false);
    assert.equal(rows[1].uu_tien, true);
    await f.base.save({ xe_id: ids.otherVehicle, action: 'priority', ...choose(ids.customer, false) });
    rows = (await f.load()).customerVehicles;
    assert.equal(rows.length, 2);
    assert.equal(rows.some(row => row.uu_tien), false);
});

test('inactive vehicles remain visible with disabled priority; inactive/foreign links stay scoped', async () => {
    const f = customerVehicleFixture(initial());
    f.base.vehicles[0].trang_thai = 'inactive';
    assert.equal((await f.load()).customerVehicles[0].can_set_priority, false);
    f.base.links[0].trang_thai = 'inactive';
    assert.equal((await f.load()).customerVehicles.length, 0);
    f.base.links[0].trang_thai = 'active'; f.base.partners[0].cua_hang_id = ids.otherStore;
    assert.equal((await f.load()).customerVehicles.length, 0);
});

test('a customer can change the preferred vehicle across carriers', async () => {
    const f = customerVehicleFixture(initial());
    const vehicleId = '300000000000000000000003';
    f.base.vehicles.push({ _id: vehicleId, doi_tac_giao_hang_id: ids.otherPartner, trang_thai: 'active', ma_xe: 'XE00003' });
    f.base.links.push({ khach_hang_id: ids.customer, doi_tac_giao_hang_id: ids.otherPartner, xe_ids: [vehicleId], trang_thai: 'active', mac_dinh: false });
    assert.equal((await f.base.save({ xe_id: vehicleId, action: 'priority', ...choose(ids.customer, true) }, { params: { id: ids.otherPartner } })).body.success, true);
    const rows = (await f.load()).customerVehicles;
    assert.equal(rows.length, 3);
    assert.equal(rows.filter(row => row.uu_tien).length, 1);
    assert.equal(rows.find(row => row.uu_tien).xe_id, vehicleId);
});

test('shared customers work; invalid/missing/foreign customers and missing store are handled', async () => {
    const f = customerVehicleFixture(initial());
    delete f.base.customers[0].cua_hang_id;
    assert.equal((await f.load()).customerVehicles.length, 2);
    assert.equal(await f.load({ customerId: 'invalid' }), null);
    assert.equal(await f.load({ customerId: '400000000000000000000099' }), null);
    f.base.customers[0].cua_hang_id = ids.otherStore;
    assert.equal(await f.load(), null);
    delete f.base.customers[0].cua_hang_id;
    await assert.rejects(f.load({ req: {} }), error => error.status === 400);
});

test('tab markup has all columns, correct checked state and a proper empty state', async () => {
    const filename = path.resolve(__dirname, '../../views/khach-hang/partials/_tab-vehicles.ejs');
    const template = fs.readFileSync(filename, 'utf8');
    const f = customerVehicleFixture(initial());
    const html = ejs.render(template, await f.load(), { filename });
    for (const title of ['Mã nhà xe', 'Tên nhà xe', 'Mã xe', 'Tài xế', 'Biển số', 'Đã giao', 'Đang giao', 'Ưu tiên']) assert.ok(html.includes(title));
    assert.equal([...html.matchAll(/<input[^>]+data-customer-vehicle-priority[^>]+\schecked(?:\s|>)/g)].length, 1);
    assert.ok(html.includes('partner=' + ids.partner));
    const empty = await customerVehicleFixture().load();
    assert.ok(ejs.render(template, empty, { filename }).includes('colspan="8"'));
});
