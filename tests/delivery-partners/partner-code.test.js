const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

test('manual creation follows the highest imported partner code despite gaps in legacy codes', async () => {
    // Run the actual page handler and its lazy code helper with memory-only models.
    // Never load application startup, environment configuration, or database models.
    const root = path.resolve(__dirname, '../..');
    const partners = [{ ma_doi_tac: 'DTGH0001' }, { ma_doi_tac: 'DTGH0003' }];
    let sequence = 0;
    const query = value => ({ select() { return this; }, session(session) { assert.equal(session, null); return this; }, async lean() { return value; } });
    const models = {
        DoiTacGiaoHang: {
            find(filter) { return query(partners.filter(partner => filter.ma_doi_tac.test(partner.ma_doi_tac))); },
            async create(partner) {
                assert(!partners.some(existing => existing.ma_doi_tac === partner.ma_doi_tac));
                partners.push(partner);
                return partner;
            }
        },
        Counter: {
            async updateOne(filter, update, options) {
                assert.equal(filter._id, 'doi_tac_giao_hang');
                assert.equal(options.session, null);
                sequence = Math.max(sequence, update.$max.seq);
            },
            findOneAndUpdate(filter, update, options) {
                assert.equal(filter._id, 'doi_tac_giao_hang');
                assert.equal(options.session, null);
                sequence += update.$inc.seq;
                return query({ seq: sequence });
            }
        }
    };
    const cache = new Map();
    function load(relative) {
        const filename = path.resolve(root, relative);
        if (cache.has(filename)) return cache.get(filename).exports;
        const module = { exports: {} }; cache.set(filename, module);
        vm.runInNewContext(fs.readFileSync(filename, 'utf8'), { module, exports: module.exports, Set,
            require(name) {
                if (name.endsWith('/models/kiot.model')) return models;
                if (name === '../../utils/address') return load('utils/address.js');
                if (name === './helpers/code.helper') return load('controllers/dotacgiaohangcontroller/helpers/code.helper.js');
                throw new Error('Unexpected application dependency: ' + name);
            }
        }, { filename });
        return module.exports;
    }
    const page = load('controllers/dotacgiaohangcontroller/page.controller.js');
    for (const name of ['Nhà xe sau nhập file', 'Nhà xe tiếp theo']) {
        const res = { json(body) { this.body = body; }, status(code) { this.statusCode = code; return this; } };
        await page.postDoiTacGiaoHangAdd({ body: { ten_doi_tac: name } }, res, error => { throw error; });
        assert.equal(res.body.success, true);
    }
    assert.deepEqual(partners.map(partner => partner.ma_doi_tac), ['DTGH0001', 'DTGH0003', 'DTGH0004', 'DTGH0005']);
    assert.equal(sequence, 5);
});
