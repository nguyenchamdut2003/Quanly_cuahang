const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const mongoose = require('mongoose');
const ref = value => String(value && value._id || value || '');

// Execute the real metrics helper over small in-memory aggregate/query
// adapters. Financial arithmetic and source/payment exclusions come from the
// production helper, not from a second lifecycle implementation.
function createSupplierMetricsFixture(data, events = [], expectedSession) {
    function values(row, key) {
        let values = [row];
        for (const part of key.split('.')) values = values.flatMap(value => Array.isArray(value) ? value.map(item => item && item[part]) : [value && value[part]]);
        return values.flat();
    }
    function matches(row, filter) {
        return Object.entries(filter).every(([key, expected]) => {
            if (key === '$or') return expected.some(branch => matches(row, branch));
            if (key === '$and') return expected.every(branch => matches(row, branch));
            const actual = values(row, key);
            if (expected && typeof expected === 'object' && !expected._bsontype) return Object.entries(expected).every(([op, value]) => {
                if (op === '$exists') return actual.some(item => item !== undefined) === value;
                if (op === '$ne') return actual.every(item => ref(item) !== ref(value));
                if (op === '$in') return actual.some(item => value.some(candidate => ref(item) === ref(candidate)));
                if (op === '$nin') return actual.every(item => value.every(candidate => ref(item) !== ref(candidate)));
                if (op === '$gt') return actual.some(item => Number(item) > value);
                throw new Error('Unexpected fixture operator ' + op);
            });
            return actual.some(value => expected === null ? value == null : ref(value) === ref(expected));
        });
    }
    function expression(value, row) {
        if (typeof value === 'string' && value.startsWith('$')) return values(row, value.slice(1))[0];
        if (Array.isArray(value)) return value.map(item => expression(item, row));
        if (!value || typeof value !== 'object') return value;
        if (value.$ifNull) {
            const pair = expression(value.$ifNull, row); return pair[0] == null ? pair[1] : pair[0];
        }
        if (value.$eq) { const pair = expression(value.$eq, row); return pair[0] === pair[1]; }
        if (value.$cond) { const condition = value.$cond; return expression(condition[0], row) ? expression(condition[1], row) : expression(condition[2], row); }
        return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, expression(item, row)]));
    }
    function aggregate(rows, pipeline) {
        let current = rows;
        for (const stage of pipeline) {
            if (stage.$match) current = current.filter(row => matches(row, stage.$match));
            else if (stage.$group) {
                const groups = new Map();
                for (const row of current) {
                    const id = expression(stage.$group._id, row), key = ref(id);
                    const group = groups.get(key) || { _id: id };
                    for (const [field, accumulator] of Object.entries(stage.$group)) {
                        if (field === '_id') continue;
                        if (accumulator.$sum != null) group[field] = Number(group[field] || 0) + Number(expression(accumulator.$sum, row) || 0);
                        else if (accumulator.$push != null) (group[field] ||= []).push(expression(accumulator.$push, row));
                        else throw new Error('Unexpected aggregate accumulator');
                    }
                    groups.set(key, group);
                }
                current = [...groups.values()];
            } else throw new Error('Unexpected fixture aggregate stage');
        }
        return current;
    }
    function query(model, rows) {
        let session;
        async function result() {
            events.push({ model, session });
            if (expectedSession) expectedSession(session);
            return rows;
        }
        return { session(value) { session = value; return this; }, populate() { return this; }, select() { return this; },
            lean: result, then(resolve, reject) { return result().then(resolve, reject); } };
    }
    const models = {};
    for (const name of ['PhieuNhap', 'PhieuTraHangNhap', 'CongNoNhaCungCap', 'GiaoDichCongNoNhaCungCap', 'NhapVatChua', 'XuatVatChua']) models[name] = {
        find: filter => query(name, (data[name] || []).filter(row => matches(row, filter))),
        aggregate: pipeline => query(name, aggregate(data[name] || [], pipeline))
    };
    const module = { exports: {} };
    vm.runInNewContext(fs.readFileSync(path.resolve(__dirname, '../../controllers/nhacungcapcontroller/helpers/metrics.helper.js'), 'utf8'), {
        module, exports: module.exports,
        require(name) {
            if (name === './common.helper') return { mongoose, ...models, parseMoney: Number };
            if (name === './filter.helper') return { hasFilterQueryValue: value => value != null && value !== '' };
            if (name === './debt.helper') return {
                isVisibleSupplierDebtRow: row => row.trang_thai !== 'cancelled' && (!row.phieu_thu_chi_id || row.phieu_thu_chi_id.trang_thai !== 'cancelled'),
                isManualNhapVatChuaDoc: row => row && row.trang_thai !== 'cancelled' && String(row.source_type || 'manual') === 'manual',
                resolveSupplierDaThanhToan: () => 0
            };
            if (name === '../../../services/vatChuaPaymentTotals.service') return {
                async loadNhapVatChuaPaymentTotals(rows, options) {
                    events.push({ model: 'container-payment-totals', session: options.session });
                    if (expectedSession) expectedSession(options.session);
                    return new Map(rows.map(row => [ref(row._id), Number((data.NhapVatChua || []).find(item => ref(item._id) === ref(row._id))?.fixture_paid || 0)]));
                }
            };
            throw new Error('Unexpected metrics dependency ' + name);
        }
    }, { filename: 'metrics.helper.js' });
    return module.exports.aggregateSupplierPurchaseTotals;
}
module.exports = { createSupplierMetricsFixture };
