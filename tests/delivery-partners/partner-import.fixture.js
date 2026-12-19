const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ExcelJS = require('exceljs');
const mongoose = require('mongoose');

// Model code is deliberately never imported: it starts the real database.
const root = path.resolve(__dirname, '../..');
const ids = { store: '100000000000000000000001', otherStore: '100000000000000000000002' };
const headers = ['Mã đối tác', 'Tên đối tác', 'Điện thoại', 'Email', 'Địa chỉ chi tiết', 'Phường/xã', 'Tỉnh/thành', 'Ghi chú', 'Trạng thái'];
const idOf = value => String(value?._id || value || '');
const clone = value => value == null ? value : JSON.parse(JSON.stringify(value));

function matches(row, filter) {
    return Object.entries(filter || {}).every(([key, expected]) => {
        if (key === '$or') return expected.some(branch => matches(row, branch));
        if (key === '$and') return expected.every(branch => matches(row, branch));
        const value = row[key];
        if (typeof expected?.test === 'function') return expected.test(value || '');
        if (expected?.$in) return expected.$in.some(item => idOf(item) === idOf(value));
        if (expected?.$nin) return !expected.$nin.some(item => idOf(item) === idOf(value));
        if (expected && Object.hasOwn(expected, '$ne')) return idOf(value) !== idOf(expected.$ne);
        return expected == null ? value == null : idOf(value) === idOf(expected);
    });
}

function fixture(initialPartners = [], options = {}) {
    let partners = clone(initialPartners), counters = {}, transaction = false;
    let ended = 0, started = 0, mutations = 0, creates = 0;
    const reads = [], writes = [], cache = new Map();
    const session = {
        async withTransaction(task) {
            if (options.unsupportedTransaction) throw new Error('Transactions are unsupported');
            const before = clone({ partners, counters });
            transaction = true;
            try {
                let result = await task();
                if (options.retryTransaction) {
                    partners = clone(before.partners); counters = clone(before.counters);
                    result = await task();
                }
                return result;
            }
            catch (error) { partners = before.partners; counters = before.counters; throw error; }
            finally { transaction = false; }
        },
        async endSession() { ended++; }
    };
    function query(value) {
        return { select() { return this; }, sort() { return this; }, session(value) { assert.equal(value, session); return this; },
            async lean() { return clone(value); }, async exec() { return clone(value); },
            then(resolve, reject) { return Promise.resolve(clone(value)).then(resolve, reject); } };
    }
    function writing(opts) {
        assert(transaction, 'Every import write must run inside the transaction');
        assert.equal(opts?.session, session);
        mutations++;
    }
    const models = {
        DoiTacGiaoHang: {
            find(filter) { reads.push(clone(filter)); return query(partners.filter(row => matches(row, filter))); },
            findOne(filter) { reads.push(clone(filter)); return query(partners.find(row => matches(row, filter)) || null); },
            exists(filter) { reads.push(clone(filter)); return query(partners.find(row => matches(row, filter)) || null); },
            async create(rows, opts) {
                writing(opts); creates++;
                assert.equal(opts.ordered, true, 'Transaction writes must use an ordered batch');
                const result = [];
                for (const row of rows) {
                    if (options.failCreateAt && partners.length - initialPartners.length + 1 === options.failCreateAt) throw new Error('Simulated partner write failure');
                    if (partners.some(existing => existing.ma_doi_tac === row.ma_doi_tac)) throw Object.assign(new Error('Duplicate partner code'), { code: 11000 });
                    const saved = { _id: String(partners.length + 1).padStart(24, '0'), ...clone(row) };
                    partners.push(saved); result.push(saved); writes.push(clone(row));
                }
                return result;
            }
        },
        Counter: {
            async updateOne(filter, update, opts) {
                writing(opts);
                const key = filter._id || filter.name;
                const counter = counters[key] ||= { ...filter, seq: 0 };
                Object.assign(counter, clone(update.$setOnInsert || {}));
                for (const [field, value] of Object.entries(update.$max || {})) counter[field] = Math.max(counter[field] || 0, value);
                return { acknowledged: true };
            },
            findOneAndUpdate(filter, update, opts) {
                writing(opts);
                const key = filter._id || filter.name;
                const counter = counters[key] ||= { ...filter, seq: 0 };
                for (const [field, value] of Object.entries(update.$inc || {})) counter[field] = (counter[field] || 0) + value;
                return query(counter);
            }
        }
    };
    function load(relative) {
        const filename = path.resolve(root, relative);
        if (cache.has(filename)) return cache.get(filename).exports;
        const module = { exports: {} }; cache.set(filename, module);
        function safeRequire(name) {
            if (name === 'exceljs') return ExcelJS;
            if (name === 'mongoose') return { ...mongoose, startSession: async () => { started++; return session; } };
            if (/models[/\\]kiot\.model/.test(name)) return models;
            if (name.startsWith('.')) {
                let resolved = path.resolve(path.dirname(filename), name);
                if (!resolved.endsWith('.js')) resolved += '.js';
                assert(resolved.startsWith(path.join(root, 'controllers', 'dotacgiaohangcontroller')) || resolved === path.join(root, 'utils', 'address.js'), 'Unexpected local dependency: ' + resolved);
                return load(path.relative(root, resolved));
            }
            if (['path', 'node:path', 'buffer', 'node:buffer', 'fs', 'node:fs'].includes(name)) return require(name);
            throw new Error('Unexpected application dependency: ' + name);
        }
        vm.runInNewContext(fs.readFileSync(filename, 'utf8'), { module, exports: module.exports, require: safeRequire,
            Buffer, console, Set, Map, URLSearchParams, Date, __dirname: path.dirname(filename), __filename: filename }, { filename });
        return module.exports;
    }
    return { ids, load, reads, writes, get partners() { return partners; }, get counters() { return counters; },
        get ended() { return ended; }, get started() { return started; }, get mutations() { return mutations; }, get creates() { return creates; },
        service: () => load('controllers/dotacgiaohangcontroller/services/import.service.js') };
}

async function workbookBuffer(rows = [], columnHeaders = headers) {
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet('DoiTacGiaoHang');
    sheet.addRow(columnHeaders);
    rows.forEach(row => sheet.addRow(row));
    return Buffer.from(await workbook.xlsx.writeBuffer());
}

module.exports = { root, ids, headers, fixture, workbookBuffer, ExcelJS };
