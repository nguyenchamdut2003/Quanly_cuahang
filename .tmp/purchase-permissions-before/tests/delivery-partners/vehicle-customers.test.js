const assert = require('node:assert/strict');
const { test } = require('node:test');
const { fixture, ids } = require('./vehicle-customers.fixture');
const choose = (id, priority = false) => ({ khach_hang_id: id, uu_tien: priority });

test('bulk assignment retains customers even without priority', async () => {
    const f = fixture();
    const response = await f.save({ customers: [choose(ids.customer), choose(ids.customer2, true)] });
    assert.equal(response.body.success, true);
    const rows = (await f.list()).body.data.customers;
    assert.equal(rows.length, 2);
    assert.equal(rows[0].assigned, true);
    assert.equal(rows[0].uu_tien, false);
    assert.equal(rows[1].assigned, true);
    assert.equal(rows[1].uu_tien, true);
    assert.equal(f.ended, 1);
});

test('legacy assignments survive switching priority off', async () => {
    const f = fixture([{ khach_hang_id: ids.customer, doi_tac_giao_hang_id: ids.partner, xe_mac_dinh_id: ids.vehicle, mac_dinh: true, trang_thai: 'active' }]);
    assert.equal((await f.list()).body.data.customers[0].uu_tien, true);
    await f.save({ action: 'priority', ...choose(ids.customer) });
    const row = (await f.list()).body.data.customers[0];
    assert.equal(row.assigned, true);
    assert.equal(row.uu_tien, false);
    assert.equal(f.links[0].xe_mac_dinh_id, null);
    assert.ok(f.links[0].xe_ids.includes(ids.vehicle));
});

test('moving priority to another vehicle retains both assignments', async () => {
    const f = fixture();
    await f.save({ customers: [choose(ids.customer, true)] });
    await f.save({ xe_id: ids.otherVehicle, customers: [choose(ids.customer, true)] });
    const original = (await f.list()).body.data.customers[0];
    assert.equal(original.assigned, true);
    assert.equal(original.uu_tien, false);
    const other = (await f.list({ params: { id: ids.partner, vehicleId: ids.otherVehicle } })).body.data.customers[0];
    assert.equal(other.assigned, true);
    assert.equal(other.uu_tien, true);
});

test('priority replaces the previous preferred carrier for the same customer', async () => {
    const f = fixture([{ khach_hang_id: ids.customer, doi_tac_giao_hang_id: ids.otherPartner, xe_mac_dinh_id: 'legacy', mac_dinh: true, trang_thai: 'active' }]);
    await f.save({ customers: [choose(ids.customer, true)] });
    assert.equal(f.links.filter(row => row.mac_dinh).length, 1);
    assert.equal(f.links.find(row => row.doi_tac_giao_hang_id === ids.otherPartner).mac_dinh, false);
});

test('waiting counts exclude shipping, returns and other stores, and deduplicate orders', async () => {
    const rows = (await fixture().list()).body.data.customers;
    assert.equal(rows.length, 2);
    assert.equal(rows[0].so_don_cho_van_chuyen, 1);
    assert.equal(rows[1].so_don_cho_van_chuyen, 0);
});

test('invalid or foreign customers reject the entire batch', async () => {
    for (const customers of [[], [choose('invalid')], [choose(ids.customer), choose(ids.foreignCustomer)], [choose(ids.customer), choose(ids.customer)]]) {
        const f = fixture();
        assert.equal((await f.save({ customers })).statusCode, 400);
        assert.equal(f.links.length, 0);
    }
    const f = fixture();
    assert.equal((await f.save({ action: 'priority', ...choose(ids.customer, true) })).statusCode, 400);
    assert.equal((await f.save({ customers: [{ khach_hang_id: ids.customer, uu_tien: 'true' }] })).statusCode, 400);
});

test('a failed write rolls back all assignments and priority changes', async () => {
    const f = fixture(); f.failOn(ids.customer2);
    assert.equal((await f.save({ customers: [choose(ids.customer, true), choose(ids.customer2)] })).statusCode, 500);
    assert.equal(f.links.length, 0);
    assert.equal(f.ended, 1);
});

test('inactive vehicles and carriers from another store reject writes', async () => {
    const f = fixture(); f.vehicles[0].trang_thai = 'inactive';
    assert.equal((await f.save({ customers: [choose(ids.customer)] })).statusCode, 400);
    assert.equal((await f.list()).body.data.can_assign, false);
    f.vehicles[0].trang_thai = 'active'; f.partners[0].cua_hang_id = ids.otherStore;
    assert.equal((await f.list()).statusCode, 400);
    assert.equal(f.links.length, 0);
});

test('assignment picker excludes current and legacy assignments but includes customers of another vehicle', async () => {
    const f = fixture();
    const available = () => f.list({ query: { unassigned: '1' } });
    await f.save({ customers: [choose(ids.customer)] });
    await f.save({ xe_id: ids.otherVehicle, customers: [choose(ids.customer2)] });
    const rows = (await available()).body.data.customers;
    assert.equal(rows.length, 1);
    assert.equal(rows[0]._id, ids.customer2);
    const assigned = (await f.list()).body.data.customers.filter(row => row.assigned);
    assert.equal(assigned.length, 1);
    assert.equal(assigned[0]._id, ids.customer);
    await f.save({ customers: [choose(ids.customer2)] });
    assert.equal((await available()).body.data.customers.length, 0);

    const legacy = fixture([{ khach_hang_id: ids.customer, doi_tac_giao_hang_id: ids.partner, xe_mac_dinh_id: ids.vehicle, mac_dinh: true, trang_thai: 'active' }]);
    assert.equal((await legacy.list({ query: { unassigned: '1' } })).body.data.customers.some(row => row._id === ids.customer), false);
});

test('shared customers without a store or legacy status can be listed and assigned', async () => {
    const f = fixture();
    delete f.customers[0].cua_hang_id;
    delete f.customers[0].trang_thai;
    f.customers[1].cua_hang_id = null;
    const rows = (await f.list({ query: { unassigned: '1' } })).body.data.customers;
    assert.equal(rows.length, 2);
    assert.ok(rows.some(row => row._id === ids.customer));
    assert.equal((await f.save({ customers: [choose(ids.customer), choose(ids.customer2, true)] })).body.success, true);
    assert.equal((await f.list({ query: { unassigned: '1' } })).body.data.customers.length, 0);
    assert.equal((await f.list()).body.data.customers.filter(row => row.assigned).length, 2);
});

test('inactive shared customers stay unavailable for listing and assignment', async () => {
    const f = fixture();
    delete f.customers[0].cua_hang_id;
    f.customers[0].trang_thai = 'inactive';
    assert.equal((await f.list({ query: { unassigned: '1' } })).body.data.customers.some(row => row._id === ids.customer), false);
    assert.equal((await f.save({ customers: [choose(ids.customer)] })).statusCode, 400);
    assert.equal(f.links.length, 0);
});
