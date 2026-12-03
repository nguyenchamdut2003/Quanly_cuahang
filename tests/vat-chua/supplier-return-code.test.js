'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
function fixture(documents = []) {
  const counters = new Map(), session = { test: true };
  const query = value => ({ session(actual) { assert.equal(actual, session); return this; }, select() { return this; }, async lean() { return value; } });
  const models = {
    Counter: {
      findOne({ _id }) { return query(counters.has(_id) ? { seq: counters.get(_id) } : null); },
      async updateOne({ _id }, update, options) { assert.equal(options.session, session); assert.equal(options.upsert, true); counters.set(_id, Math.max(counters.get(_id) || 0, update.$max.seq)); },
      findOneAndUpdate({ _id }, update, options) { assert.equal(options.session, session); assert.equal(options.new, true); const seq = counters.get(_id) + update.$inc.seq; counters.set(_id, seq); return query({ seq }); }
    },
    XuatVatChua: {
      find(filter) { return query(documents.filter(d => d.cua_hang_id === filter.cua_hang_id && filter.ma_xuat_vat_chua.test(d.ma_xuat_vat_chua))); },
      findOne(filter) { return query(documents.find(d => d.cua_hang_id === filter.cua_hang_id && d.ma_xuat_vat_chua === filter.ma_xuat_vat_chua) || null); }
    }
  };
  const module = { exports: {} };
  vm.runInNewContext(fs.readFileSync(path.resolve(__dirname, '../../services/vatChuaIndependentReturn.service.js'), 'utf8'), {
    module, require(name) { if (name === '../models/kiot.model') return models; if (name === 'mongoose' || name === 'node:crypto' || name === './vatChuaLinkedMoney.service') return {}; throw Error(name); }
  });
  return { next: module.exports.nextSupplierReturnCode, session, documents, counters };
}
test('new sequence per store and legacy codes unchanged', async () => {
  const f = fixture([{ cua_hang_id: 'A', ma_xuat_vat_chua: 'XVC-TRA-123' }]);
  assert.equal(await f.next('A', f.session), 'TVC_NCC0001');
  assert.equal(await f.next('A', f.session), 'TVC_NCC0002');
  assert.equal(await f.next('B', f.session), 'TVC_NCC0001');
  assert.equal(f.documents[0].ma_xuat_vat_chua, 'XVC-TRA-123');
});
test('seed from existing codes including cancelled and grow past four digits', async () => {
  const f = fixture([{ cua_hang_id: 'A', ma_xuat_vat_chua: 'TVC_NCC9999', trang_thai: 'cancelled' }, { cua_hang_id: 'B', ma_xuat_vat_chua: 'TVC_NCC99999' }, { cua_hang_id: 'A', ma_xuat_vat_chua: 'TVC_NCC0003' }]);
  assert.equal(await f.next('A', f.session), 'TVC_NCC10000');
});
test('skip occupied code and require transaction', async () => {
  const f = fixture();
  await assert.rejects(f.next('A', null), /transaction/);
  assert.equal(await f.next('A', f.session), 'TVC_NCC0001');
  f.documents.push({ cua_hang_id: 'A', ma_xuat_vat_chua: 'TVC_NCC0002', trang_thai: 'cancelled' });
  assert.equal(await f.next('A', f.session), 'TVC_NCC0003');
});
