const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ejs = require('ejs');
const root = path.resolve(__dirname, '../..');
const id = '000000000000000000000001';
const base = { activeMenu: 'hang-hoa', user: { vai_tro: 'admin', trang_thai: 'active', ho_ten: 'Fixture Admin' },
    flash: {}, formMode: '', products: [], groups: [], units: [], suppliers: [], bangGiaList: [], filter: {},
    filterQueryString: '', pagination: null, canManageProductLifecycle: true, canManageProductGroups: true,
    formatDate: () => '', refLink: (_type, product) => product.ma_hang };
const item = { _id: id, ma_hang: 'HH01', ten_hang: 'Test', trang_thai: 'active', quan_ly_theo_lo: true,
    lifecycle: { action: 'pending' } };
function render(view, locals) {
    const filename = path.join(root, 'views/hang-hoa', view);
    return ejs.render(fs.readFileSync(filename, 'utf8'), { ...base, ...locals }, { filename });
}
test('pending inspection enables only authorized delete-preview UI, not a precomputed destructive decision', () => {
    for (const status of ['active', 'inactive']) for (const allowed of [true, false]) {
        const html = render('_detail-panel.ejs', { item: { ...item, trang_thai: status }, canManageProductLifecycle: allowed });
        const button = html.match(/<button[^>]*data-product-lifecycle-action="pending"[^>]*>/s);
        assert.ok(button);
        assert.equal(/\sdisabled(?:\s|>)/.test(button[0]), !allowed);
        assert.doesNotMatch(html, /Chưa kiểm tra điều kiện xử lý\. Vui lòng tải lại/);
    }
});
test('both normal and stock-filter lists render with valid inline JS and defer only missing catalogs', () => {
    for (const deferred of [true, false]) {
        const html = render('index.ejs', { products: [item], filterOptionsDeferred: deferred });
        assert.ok(html.includes('var productOptionsReady = !' + deferred + ';'));
        assert.ok(html.includes('/hang-hoa/api/filter-options?includeGroups=0'));
        assert.ok(html.includes("if (!productOptionsReady)"));
        for (const match of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
            if (/\bsrc\s*=|application\/json/.test(match[1])) continue;
            assert.doesNotThrow(() => new vm.Script(match[2]));
        }
    }
});
test('lightweight group catalog request skips usage scans but legacy management reads retain their response contract', async () => {
    const calls = [];
    const module = { exports: {} };
    const mocks = {
        '../helpers/common.helper': { shouldRespondJson: () => true },
        '../../../utils/productPermission': { assertProductManagement: () => id },
        '../../../services/productGroupLifecycle.service': {
            loadProductGroups: async options => {
                calls.push(options);
                return [{ _id: id, trang_thai: 'active', ...(options.withUsage ? { usage: { total: 4 } } : {}) }, { _id: id + '2', trang_thai: 'inactive' }];
            },
            inspectProductGroupUsage: async () => ({ action: 'deactivate', usage: { total: 4 } })
        }
    };
    const filename = path.join(root, 'controllers/hanghoacontroller/services/productGroup.service.js');
    vm.runInNewContext(fs.readFileSync(filename, 'utf8'), { module, URLSearchParams,
        require(name) { assert.ok(Object.hasOwn(mocks, name)); return mocks[name]; } }, { filename });
    const response = () => ({ json(body) { this.body = body; } });
    const next = error => { throw error; };
    let res = response(); await module.exports.listGroups({ headers: { 'x-kv-lightweight': '1' } }, res, next);
    assert.equal(calls[0].withUsage, false); assert.equal(res.body.groups.length, 1); assert.equal(res.body.managementGroups.length, 2);
    assert.equal(res.body.groups[0].usage, undefined);
    res = response(); await module.exports.listGroups({}, res, next);
    assert.equal(calls[1].withUsage, true); assert.equal(res.body.groups[0].usage.total, 4);
    res = response(); await module.exports.groupDeletionPreview({ params: { groupId: id } }, res, next);
    assert.equal(res.body.inspection.action, 'deactivate'); assert.equal(res.body.inspection.usage.total, 4);
});
