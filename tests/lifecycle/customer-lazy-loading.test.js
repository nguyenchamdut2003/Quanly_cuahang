const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.resolve(__dirname, '../..');
function load(file, deps) {
  const module = { exports: {} };
  vm.runInNewContext(fs.readFileSync(path.join(root, file), 'utf8'), {
    module, exports: module.exports, require(name) {
      assert.ok(Object.hasOwn(deps, name), 'Unexpected dependency: ' + name);
      return deps[name];
    }, Date, URLSearchParams, console
  }, { filename: file });
  return module.exports;
}
const id = n => n.toString(16).padStart(24, '0');
function fixture() {
  const customers = Array.from({length: 25}, (_, i) => ({ _id: id(i + 1), ma_khach_hang: 'KH' + (i + 1), ten_khach_hang: 'Name', sdt: '0900000000' }));
  const calls = [];
  function match(row, criteria) {
    if (criteria.$and) return criteria.$and.every(part => match(row, part));
    if (criteria._id && criteria._id.$in) return criteria._id.$in.includes(row._id);
    if (criteria.subset) return Number.parseInt(row._id, 16) <= 12;
    return true;
  }
  const model = {
    async countDocuments(criteria) { calls.push('count'); return customers.filter(row => match(row, criteria)).length; },
    find(criteria) {
      let data = customers.filter(row => match(row, criteria)), projection = '', offset = 0, limit = Infinity;
      return { select(value) { projection = value; return this; }, sort() { return this; }, skip(n) { offset = n; return this; }, limit(n) { limit = n; return this; }, async lean() {
        calls.push(['find', projection, offset, limit]);
        return data.slice(offset, offset + limit).map(row => projection === '_id' ? { _id: row._id } : {...row});
      } };
    }
  };
  const helpers = {
    normalizeFilterQuery: q => q || {}, buildCustomerQueryFromFilter: q => q.keyword ? {subset: true} : {}, applyCreatorFilter: async () => {},
    makeRangeFilter: (a, b) => a || b ? {...(a ? {$gte: +a} : {}), ...(b ? {$lte: +b} : {})} : null,
    buildFilterQueryString: () => ''
  };
  const svc = load('controllers/khachhangcontroller/services/list.service.js', {
    '../../../models/kiot.model': { KhachHang: model }, '../helpers/filter.helper': helpers,
    '../helpers/common.helper': {}, '../helpers/customer.helper': {},
    './metrics.service': {
      async loadCustomerFinancialMetrics(ids) { calls.push(['financial', ids.length]); return Object.fromEntries(ids.map(key => { const n = parseInt(key, 16); return [key, {tong_ban: n * 100, tong_no: n * 10, tong_ban_tru_tra_hang: n * 90}]; })); },
      async aggregateCustomerAdvanceBalances(ids, storeId) { assert.equal(storeId, 'store'); calls.push(['advance', ids.length]); return Object.fromEntries(ids.map(key => [key, 2])); },
      applyCustomerAdvanceFromMap(row, map) { row.tam_ung = map[row._id] || 0; row.tong_no_cuoi = row.tong_no - row.tam_ung; }
    },
    '../../../utils/storeScope': { resolveStoreId: async () => 'store' }, './group.service': { loadCustomerGroups: async () => [] },
    './addressType.service': { loadAddressTypes: async opts => { calls.push(['types', opts.withUsage]); return [{trang_thai: 'active'}, {trang_thai: 'inactive'}]; } }
  });
  return { svc, calls };
}
test('initial page selects just ten rows without financial aggregation or usage checks', async () => {
  const {svc, calls} = fixture(); const data = await svc.loadCustomerListPage({ query: {page: 2}, req: {} });
  assert.equal(data.pagination.total, 25); assert.equal(data.customers.length, 10); assert.equal(data.customers[0]._id, id(11));
  assert.equal(data.metricsLazyLoad, true); assert.ok(data.customers.every(row => row.metrics_pending));
  assert.ok(!calls.some(c => Array.isArray(c) && ['advance','financial'].includes(c[0])));
  assert.equal(calls.find(c => c[0] === 'types')[1], undefined);
  assert.equal(calls.find(c => c[0] === 'find')[2], 10); assert.equal(calls.find(c => c[0] === 'find')[3], 10);
});
test('metrics return visible rows but summary sums every matching customer and preserves store scope', async () => {
  const {svc, calls} = fixture(); const data = await svc.loadCustomerTableMetrics({ query: {keyword:'filter'}, ids: [id(11), id(12), id(13)], req: {} });
  assert.equal(data.rows.length, 2); assert.equal(data.rows[0].tong_no_cuoi, 108);
  assert.equal(data.summaryTotals.totalSales, 7800); assert.equal(data.summaryTotals.totalDebt, 780);
  assert.equal(data.summaryTotals.totalAdvance, 24); assert.equal(data.summaryTotals.totalFinalDebt, 756); assert.equal(data.summaryTotals.totalNetSales, 7020);
  assert.equal(calls.filter(c => c[0] === 'financial').length, 1); assert.equal(calls.filter(c => c[0] === 'advance').length, 1);
});
test('financial filters run before pagination and keep accurate totals', async () => {
  const {svc} = fixture(); const data = await svc.loadCustomerListPage({ query: {totalSalesFrom:'1000', currentDebtTo:'220', page:2}, req: {} });
  assert.equal(data.pagination.total, 13); assert.equal(data.customers.length, 3); assert.equal(data.customers[0]._id, id(20));
  assert.equal(data.metricsLazyLoad, false); assert.equal(data.financialFilterActive, true); assert.equal(data.summaryTotals.totalDebt, 2080);
  assert.equal(data.summaryTotals.totalAdvance, 26); assert.equal(data.customers[0].tong_no_cuoi, 198);
});
test('out of range page is clamped to last page', async () => {
  const {svc} = fixture(); const data = await svc.loadCustomerListPage({ query:{page:99}, req:{} });
  assert.equal(data.pagination.page, 3); assert.equal(data.customers.length, 5);
});
test('API rejects invalid IDs and bounds response to requested rows', async () => {
  let count = 0; const controller = load('controllers/khachhangcontroller/list.controller.js', {'querystring':{}, './services/list.service':{async loadCustomerTableMetrics(opts) { count++; return {rows:opts.ids}; }}});
  const response = () => ({ statusCode:200, status(n){this.statusCode=n;return this;}, set(k,v){this[k]=v;return this;}, json(data){this.data=data;return this;} });
  for (const ids of ['invalid', Array.from({length:11},(_,i)=>id(i)).join(','), [id(1)]]) {
    const res = response(); await controller.apiTableMetrics({query:{ids}},res,e=>{throw e;}); assert.equal(res.statusCode,400);
  }
  assert.equal(count,0); const res = response(); await controller.apiTableMetrics({query:{ids:id(10).toUpperCase()}},res,e=>{throw e;});
  assert.equal(res.data.data.rows[0],id(10)); assert.equal(res['Cache-Control'],'no-store'); assert.equal(count,1);
});
