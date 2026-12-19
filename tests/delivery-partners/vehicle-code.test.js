const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');

// Load the real controller against memory-only models, without connecting to MongoDB.
function fixture(initialVehicles = [], initialSequence = 0) {
    let vehicles = structuredClone(initialVehicles);
    let sequence = initialSequence;
    let retryTransaction = false;
    let failCreate = false;
    let activeSession = false;
    const session = {
        async withTransaction(callback) {
            const before = structuredClone(vehicles);
            const beforeSequence = sequence;
            activeSession = true;
            try {
                await callback();
                if (retryTransaction) {
                    retryTransaction = false;
                    vehicles = structuredClone(before);
                    sequence = beforeSequence;
                    await callback();
                }
            } catch (error) {
                vehicles = before;
                sequence = beforeSequence;
                throw error;
            } finally { activeSession = false; }
        },
        async endSession() {}
    };
    function inTransaction(options) {
        assert.equal(options.session, session);
        assert.equal(activeSession, true);
    }
    function query(value) {
        return {
            select() { return this; },
            session(value) { inTransaction({ session: value }); return this; },
            async lean() { return structuredClone(value); }
        };
    }
    const models = {
        DoiTacGiaoHang: { async findOne(filter) { return filter._id === 'missing' ? null : { _id: filter._id }; } },
        Counter: {
            async updateOne(filter, update, options) {
                inTransaction(options);
                assert.equal(filter._id, 'xe_van_chuyen');
                sequence = Math.max(sequence, update.$max.seq);
            },
            findOneAndUpdate(filter, update, options) {
                inTransaction(options);
                assert.equal(filter._id, 'xe_van_chuyen');
                sequence += update.$inc.seq;
                return query({ seq: sequence });
            }
        },
        XeVanChuyen: {
            find(filter) { return query(vehicles.filter(v => filter.ma_xe.test(v.ma_xe))); },
            findOne(filter) { return query(vehicles.find(v => v._id === filter._id && v.doi_tac_giao_hang_id === filter.doi_tac_giao_hang_id)); },
            async startSession() { return session; },
            async create(rows, options) {
                inTransaction(options);
                if (failCreate) { failCreate = false; throw new Error('save failed'); }
                const row = { ...rows[0], _id: 'vehicle-' + (vehicles.length + 1) };
                if (vehicles.some(v => v.ma_xe === row.ma_xe && v.doi_tac_giao_hang_id === row.doi_tac_giao_hang_id)) {
                    throw Object.assign(new Error('duplicate'), { code: 11000 });
                }
                vehicles.push(row);
                return [row];
            },
            async findOneAndUpdate(filter, update, options) {
                inTransaction(options);
                const vehicle = vehicles.find(v => v._id === filter._id && v.doi_tac_giao_hang_id === filter.doi_tac_giao_hang_id);
                if (vehicle) Object.assign(vehicle, update.$set);
                return vehicle;
            }
        }
    };
    const filename = path.resolve(__dirname, '../../controllers/dotacgiaohangcontroller/page.controller.js');
    const controller = {};
    vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
        exports: controller,
        require(name) {
            if (name === '../../models/kiot.model') return models;
            if (name === '../../utils/address') return { normalizeAddress() {} };
            throw new Error('Unexpected dependency: ' + name);
        }
    }, { filename });
    return {
        get vehicles() { return vehicles; },
        get sequence() { return sequence; },
        retry() { retryTransaction = true; },
        fail() { failCreate = true; },
        async save(body = {}, partnerId = 'partner-a') {
            const res = { statusCode: 200, status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; return this; } };
            await controller.saveVehicle({ params: { id: partnerId }, body: { bien_so_xe: '51C-12345', ...body } }, res);
            return res;
        }
    };
}

test('new vehicles use XE00001, XE00002, XE00003 across partners', async () => {
    const f = fixture();
    for (const partner of ['partner-a', 'partner-a', 'partner-b']) assert.equal((await f.save({}, partner)).body.success, true);
    assert.deepEqual(f.vehicles.map(v => v.ma_xe), ['XE00001', 'XE00002', 'XE00003']);
});

test('continues from the highest numeric code, including inactive vehicles', async () => {
    const f = fixture([{ ma_xe: 'XE9' }, { ma_xe: 'XE00012', trang_thai: 'inactive' }, { ma_xe: 'XE6B1B7ECCCF7E8591C1053BAB' }]);
    await f.save();
    assert.equal(f.vehicles.at(-1).ma_xe, 'XE00013');
});

test('legacy ObjectId codes do not affect the new sequence', async () => {
    const f = fixture([{ ma_xe: 'XE6B1B7ECCCF7E8591C1053BAB' }]);
    await f.save();
    assert.equal(f.vehicles.at(-1).ma_xe, 'XE00001');
});

test('retains the counter after records are removed and handles numbers over five digits', async () => {
    const f = fixture([], 99999);
    await f.save();
    assert.equal(f.vehicles[0].ma_xe, 'XE100000');
});

test('manual codes are preserved and subsequent automatic codes continue after them', async () => {
    const f = fixture();
    await f.save({ ma_xe: ' XE00020 ' });
    assert.equal(f.sequence, 0);
    await f.save();
    assert.deepEqual(f.vehicles.map(v => v.ma_xe), ['XE00020', 'XE00021']);
});

test('editing with a blank code keeps the existing code without consuming a number', async () => {
    const f = fixture([{ _id: 'old', doi_tac_giao_hang_id: 'partner-a', ma_xe: 'XE00005' }], 5);
    assert.equal((await f.save({ xe_id: 'old', ma_xe: ' ', ten_xe: 'Updated' })).body.success, true);
    assert.equal(f.vehicles[0].ma_xe, 'XE00005');
    assert.equal(f.sequence, 5);
    await f.save();
    assert.equal(f.vehicles.at(-1).ma_xe, 'XE00006');
});

test('failed saves roll back the counter and transaction retries allocate again', async () => {
    const f = fixture();
    f.fail();
    assert.equal((await f.save()).statusCode, 500);
    assert.equal(f.sequence, 0);
    f.retry();
    assert.equal((await f.save()).body.success, true);
    await f.save();
    assert.deepEqual(f.vehicles.map(v => v.ma_xe), ['XE00001', 'XE00002']);
    assert.equal(f.sequence, 2);
});

test('invalid requests do not consume codes; duplicate manual codes return conflict', async () => {
    const f = fixture();
    assert.equal((await f.save({ bien_so_xe: ' ' })).statusCode, 400);
    assert.equal((await f.save({}, 'missing')).statusCode, 404);
    assert.equal((await f.save({ xe_id: 'missing' })).statusCode, 404);
    assert.equal(f.sequence, 0);
    await f.save({ ma_xe: 'XE00001' });
    assert.equal((await f.save({ ma_xe: 'XE00001' })).statusCode, 409);
    assert.equal(f.vehicles.length, 1);
});
