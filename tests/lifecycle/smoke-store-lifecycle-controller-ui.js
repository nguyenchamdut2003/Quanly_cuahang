const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const express = require('express');
const ejs = require('ejs');
const puppeteer = require('puppeteer');
const mongoose = require('mongoose');
const { once } = require('node:events');
const root = path.resolve(__dirname, '../..');
const permission = require('../../utils/warehousePermission');
const storePermission = require('../../utils/storeLifecyclePermission');
const auth = require('../../middlewares/auth.middleware');
const { createStoreHistoryMiddleware } = require('../../middlewares/storeHistory.middleware');
const id = n => String(n).padStart(24, '0');
const stores = [1, 2, 3, 4].map(n => ({ _id: id(n), ma_cua_hang: 'CH' + n, ten_cua_hang: 'Cửa hàng ' + n,
    trang_thai: n === 4 ? 'inactive' : 'active', lifecycle: { action: n === 1 ? 'delete' : n === 3 ? 'blocked' : 'deactivate',
        canRemove: n !== 3, message: n === 3 ? 'Còn 5.000.000đ công nợ khách hàng.' : 'Đã kiểm tra dữ liệu liên quan.' } }));
const warehouses = [11, 12, 13, 14].map((n, index) => ({ _id: id(n), ten_kho: 'Kho ' + n,
    trang_thai: n === 14 ? 'inactive' : 'active', lifecycle: { action: index === 0 ? 'delete' : index === 2 ? 'blocked' : 'deactivate',
        canRemove: index !== 2, message: index === 2 ? 'Kho còn 500 kg hàng hóa.' : 'Đã kiểm tra.' } }));
const clone = value => JSON.parse(JSON.stringify(value));
const dbStores = clone(stores);
let calls = [], reads = [], inspections = [], blocked = false, session = { cua_hang_id: id(1) };
function query(row) { return { lean: async () => row ? clone(row) : null, select() { return this; }, sort() { return this; } }; }
const CuaHang = {
    findById: value => query(dbStores.find(row => row._id === String(value))),
    findOne: filter => { reads.push('store'); return query(dbStores.find(row => Object.entries(filter).every(([key, value]) => row[key] === String(value)))); },
    distinct: async () => [],
    async findOneAndUpdate(filter, update) {
        const row = dbStores.find(row => Object.entries(filter).every(([key, value]) => row[key] === String(value)));
        if (row) Object.assign(row, update.$set); return row ? clone(row) : null;
    }
};
function load(relative, deps) {
    const module = { exports: {} };
    vm.runInNewContext(fs.readFileSync(path.join(root, relative), 'utf8'), {
        module, exports: module.exports, URLSearchParams, console,
        require(name) { assert(Object.hasOwn(deps, name), 'Unexpected fixture dependency ' + name); return deps[name]; }
    }, { filename: relative });
    return module.exports;
}
const mutateStore = async options => {
    calls.push(clone(options));
    if (blocked) throw permission.warehouseError('Còn 5.000.000đ công nợ khách hàng.', 409, 'store_blocked');
    return { action: options.operation === 'remove' ? 'deactivate' : 'update', code: 'store_deactivated', message: 'Đã ngừng hoạt động cửa hàng.',
        data: { _id: options.storeId, trang_thai: options.payload && options.payload.trang_thai || 'inactive' } };
};
const lifecycleController = load('controllers/cuahangcontroller/storeLifecycle.controller.js', {
    mongoose, '../../models/kiot.model': { CuaHang }, '../../services/storeLifecycle.service': { mutateStore },
    '../../utils/storeLifecyclePermission': storePermission, '../../utils/warehousePermission': permission
});
const crud = load('controllers/cuahangcontroller/crud.controller.js', {
    mongoose, '../../models/kiot.model': { CuaHang }, '../../services/storeLifecycle.service': { mutateStore },
    '../../utils/storeLifecyclePermission': storePermission, '../../utils/warehousePermission': permission,
    './helpers/common.helper': require('../../controllers/cuahangcontroller/helpers/common.helper'),
    './helpers/code.helper': {}, './storeLifecycle.controller': lifecycleController
});
const api = load('controllers/cuahangcontroller/api.controller.js', {
    mongoose, '../../models/kiot.model': { CuaHang, Kho: {
        find: () => { reads.push('warehouses'); return query(warehouses); },
        aggregate: async () => [{ _id: id(1), total: warehouses.length }]
    } },
    './helpers/common.helper': require('../../controllers/cuahangcontroller/helpers/common.helper'),
    '../../utils/warehousePermission': permission,
    '../../utils/storeLifecyclePermission': storePermission,
    '../../services/storeLifecycle.service': { inspectStoreUsage: async ({ storeId }) => {
        inspections.push('store:' + storeId);
        return stores.find(row => row._id === storeId).lifecycle;
    } },
    '../../services/warehouseLifecycle.service': { inspectWarehouseUsage: async ({ warehouseId }) => {
        inspections.push('warehouse:' + warehouseId);
        return warehouses.find(row => row._id === warehouseId).lifecycle;
    } }
});
dbStores[0].ghi_chu = 'Ghi chú thử nghiệm';
const controllers = { ...crud, ...lifecycleController, ...api,
    async index(req, res, next) {
        try { res.send(await ejs.renderFile(path.join(root, 'views/cua-hang/index.ejs'), {
            user: req.user, stores, activeMenu: 'cua-hang', flash: req.query, filter: {}, pagination: null,
            editingStore: null, formMode: '', filterQueryString: '', provinceOptions: [], formatDate: () => ''
        })); } catch (error) { next(error); }
    }
};
const router = load('routes/cuaHang.js', { express, multer: require('multer'), '../middlewares/auth.middleware': auth,
    '../controllers/cuahangcontroller': new Proxy(controllers, { get: (target, key) => target[key] || ((_req, res) => res.sendStatus(204)) }) });

async function testSaveAndDeleteConfirmation() {
    const source = fs.readFileSync(path.join(root, 'views/cua-hang/index.ejs'), 'utf8');
    const handler = source.slice(source.indexOf('      function bindLifecycleSubmit('), source.indexOf('      var standaloneEditForm ='));
    for (const [mode, accepted, expectedCalls] of [
        ['save', true, ['save-modal', 'submit']],
        ['save', false, ['save-modal']],
        ['reactivate', true, ['save-modal', 'submit']],
        ['deactivate', true, ['save-modal', 'submit']],
        ['deactivate', false, ['save-modal']],
        ['remove', true, ['precheck', 'fetch', 'delete-modal', 'submit']],
        ['remove', false, ['precheck', 'fetch', 'delete-modal']]
    ]) {
        const events = [], attributes = new Set(), field = { disabled: false };
        let listener;
        const form = { isConnected: true, elements: { namedItem: () => field }, reportValidity: () => true,
            addEventListener: (_name, fn) => { listener = fn; } };
        const button = { disabled: false, setAttribute() {}, removeAttribute() {} };
        const detail = { isConnected: true, hasAttribute: key => attributes.has(key), setAttribute: key => attributes.add(key),
            removeAttribute: key => attributes.delete(key), dispatchEvent() {} };
        const bind = vm.runInNewContext(handler + '\nbindLifecycleSubmit', {
            window: {
                KvConfirm: { ask: async (_question, opts) => { events.push('save-modal'); assert.equal(opts.confirmLabel, 'Lưu'); return accepted; } },
                KvDeleteConfirm: { check: async fn => { events.push('precheck'); return fn(); }, ask: async () => { events.push('delete-modal'); return accepted; } }
            },
            fetchStoreJson: async () => { events.push('fetch'); return { canRemove: true, action: 'delete' }; },
            HTMLFormElement: { prototype: { submit() { events.push('submit'); assert.equal(field.disabled, mode === 'save'); } } },
            Event: class {}
        });
        bind(form, button, null, '/check', () => mode, detail);
        await listener({ preventDefault() {} });
        assert.deepEqual(events, expectedCalls, mode + ' ' + accepted);
        assert.equal(field.disabled, false);
        assert.equal(button.disabled, false);
        assert.equal(attributes.size, 0);
    }
    const inactive = await ejs.renderFile(path.join(root, 'views/cua-hang/_detail-panel.ejs'), {
        selectedStore: stores[3], canManageStoreLifecycle: true
    });
    assert.match(inactive, /data-store-reactivate/);
    assert.doesNotMatch(inactive, /data-store-history|Xem lịch sử/);
    console.log('PASS save/delete UI mock: 7 flows, no dependency preflight on edits, status omitted when unchanged, history button removed.');
}

async function main() {
    await testSaveAndDeleteConfirmation();
    const app = express(); app.set('view engine', 'ejs'); app.set('views', path.join(root, 'views')); app.use(express.json()); app.use(express.urlencoded({ extended: false }));
    app.use(express.static(path.join(root, 'public')));
    app.use((req, _res, next) => {
        req.session = session;
        req.user = { vai_tro: req.get('x-test-role') || 'super_admin', trang_thai: 'active', cua_hang_id: id(1) };
        req.isAuthenticated = () => true; next();
    });
    app.use(createStoreHistoryMiddleware(CuaHang));
    app.get('/history-fixture', (req, res) => res.json({ history: Boolean(req.storeHistory), store: String(req.user.cua_hang_id) }));
    app.post('/write-fixture', (_req, res) => res.sendStatus(204));
    app.use('/cua-hang', router);
    app.get('/api/address/provinces', (_req, res) => res.json({ success: true, items: [] }));
    app.get('/api/address/wards-by-province', (_req, res) => res.json({ success: true, items: [] }));
    app.use((error, _req, res, _next) => res.status(500).json({ message: error.message }));
    const server = app.listen(0, '127.0.0.1'); let browser;
    try {
        await once(server, 'listening'); const base = 'http://127.0.0.1:' + server.address().port;
        async function post(url, body, role = 'super_admin') {
            return fetch(base + url, { method: 'POST', redirect: 'manual', headers: { accept: 'application/json', 'content-type': 'application/json', 'x-test-role': role }, body: JSON.stringify(body || {}) });
        }
        for (const endpoint of ['/delete', '/status']) assert.equal((await post('/cua-hang/' + id(1) + endpoint, { trang_thai: 'inactive' }, 'admin')).status, 403);
        assert.equal((await post('/cua-hang/' + id(1) + '/update', { ten_cua_hang: 'Tên mới', trang_thai: 'inactive' }, 'admin')).status, 403);
        assert.equal(calls.length, 0);
        assert.equal((await post('/cua-hang/' + id(1) + '/update', { ten_cua_hang: 'Tên mới', trang_thai: 'active' }, 'admin')).status, 302);
        assert.equal(calls.length, 0, 'Ordinary admin edits retain behavior without lifecycle mutation');
        assert.equal((await post('/cua-hang/' + id(4) + '/update', { ten_cua_hang: 'Tên mới' }, 'admin')).status, 302);
        assert.equal(dbStores[3].trang_thai, 'inactive', 'Omitted status must not reactivate');
        blocked = true;
        for (const endpoint of ['/delete', '/status', '/update']) {
            const response = await post('/cua-hang/' + id(1) + endpoint, { ten_cua_hang: 'Tên mới', trang_thai: 'inactive' });
            assert.equal(response.status, 409); assert.match((await response.json()).message, /5\.000\.000đ/);
        }
        blocked = false;
        session = { cua_hang_id: id(1) };
        assert.equal((await post('/cua-hang/' + id(1) + '/status', { trang_thai: 'inactive' })).status, 200);
        assert.equal(session.cua_hang_id, undefined);
        session = { cua_hang_id: id(1) };
        assert.equal((await post('/cua-hang/' + id(4) + '/history')).status, 302);
        assert.equal(session.history_cua_hang_id, id(4));
        let response = await fetch(base + '/history-fixture'); assert.equal((await response.json()).history, true);
        assert.equal((await post('/write-fixture')).status, 403);
        assert.equal((await post('/cua-hang/history/exit')).status, 302); assert.equal(session.history_cua_hang_id, undefined);
        assert.equal(session.cua_hang_id, id(1));
        const source = fs.readFileSync(path.join(root, 'app.js'), 'utf8');
        const disabled = vm.runInNewContext('(' + source.match(/function isDisabledDeleteOrTrashRequest\(req\) \{[\s\S]*?\n\}/)[0] + ')');
        assert.equal(disabled({ method: 'POST', path: '/cua-hang/' + id(1) + '/delete' }), false);
        assert.equal(disabled({ method: 'DELETE', path: '/cua-hang/' + id(1) }), true);
        assert.equal(disabled({ method: 'POST', path: '/nhap-hang/' + id(1) + '/delete' }), true);
        assert.equal(disabled({ method: 'POST', path: '/cua-hang/' + id(1) + '/warehouse/' + id(11) + '/delete' }), false);

        // Exercise the real read handlers with mock database queries before Chromium.
        async function getJson(endpoint, role = 'super_admin') {
            const response = await fetch(base + '/cua-hang/api/' + endpoint, { headers: {accept:'application/json','x-test-role':role} });
            return { status: response.status, data: await response.json() };
        }
        reads = []; inspections = [];
        let readResult = await getJson(id(1) + '/detail');
        assert.equal(readResult.status, 200);
        assert.deepEqual(reads, ['store']);
        assert.deepEqual(inspections, []);
        assert.doesNotMatch(readResult.data.html, /warehouse-edit-row|Ghi chú thử nghiệm|5.000.000đ/);
        assert.equal(readResult.data.forms_html, undefined);
        readResult = await getJson(id(1) + '/warehouses');
        assert.equal(readResult.status, 200);
        assert.deepEqual(reads, ['store', 'store', 'warehouses']);
        assert.deepEqual(inspections, []);
        assert.equal(readResult.data.total, 4);
        assert.match(readResult.data.html, /warehouse-edit-row/);
        assert.doesNotMatch(readResult.data.html, /500 kg/);
        assert.match(readResult.data.forms_html, /warehouseAddForm/);
        readResult = await getJson(id(1) + '/notes');
        assert.equal(readResult.status, 200);
        assert.equal(readResult.data.ghi_chu, 'Ghi chú thử nghiệm');
        assert.deepEqual(inspections, []);
        assert.equal((await getJson(id(1) + '/lifecycle-check')).data.action, 'delete');
        assert.equal((await getJson(id(3) + '/lifecycle-check')).data.canRemove, false);
        assert.equal((await getJson(id(1) + '/warehouse/' + id(13) + '/lifecycle-check')).data.canRemove, false);
        assert.equal((await getJson(id(1) + '/lifecycle-check', 'admin')).status, 403);
        assert.equal((await getJson(id(2) + '/warehouse/' + id(11) + '/lifecycle-check')).status, 403);
        readResult = await getJson(id(2) + '/warehouses');
        assert.equal(readResult.status, 200);
        assert.equal(readResult.data.forms_html, '');
        assert.doesNotMatch(readResult.data.html, /data-warehouse-delete-action|warehouse-add-row/);
        assert.equal((await getJson('bad/detail')).status, 400);
        assert.equal((await getJson(id(999) + '/notes')).status, 404);
        assert.deepEqual(inspections, ['store:' + id(1), 'store:' + id(3), 'warehouse:' + id(13)]);
        console.log('PASS HTTP mock: detail only one store read; warehouse and notes deferred; lifecycle only on explicit request; permissions; mutation guards.');
        if (process.env.STORE_LIFECYCLE_HTTP_ONLY === '1') return;

        const chrome = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
        browser = await puppeteer.launch({ headless: true, pipe: true,
            executablePath: process.env.PUPPETEER_EXECUTABLE_PATH || (fs.existsSync(chrome) ? chrome : undefined), args: ['--no-sandbox'] });
        const page = await browser.newPage(); page.setDefaultTimeout(5000); const errors = [];
        page.on('pageerror', error => errors.push(error.message));
        await page.goto(base + '/cua-hang', { waitUntil: 'networkidle0' });
        await page.evaluate(() => {
            window.confirmations = [];
            const originalAsk = window.KvDeleteConfirm.ask;
            window.KvDeleteConfirm.ask = function(text, options) {
                window.confirmations.push(text);
                return originalAsk(text, options);
            };
        });
        async function open(storeId) {
            await page.click('tr[data-kv-detail-id="' + storeId + '"] .kv-detail-code-link');
            await page.waitForSelector('.store-detail[data-store-id="' + storeId + '"]');
        }
        reads = []; inspections = [];
        const requested = [];
        page.on('request', request => { if (request.url().includes('/cua-hang/api/')) requested.push(new URL(request.url()).pathname); });
        await open(id(1));
        assert.deepEqual(reads, ['store']);
        assert.deepEqual(inspections, []);
        assert.equal(await page.$('.warehouse-edit-row'), null);
        assert.equal(await page.$eval('[data-store-lifecycle-action]', button => button.textContent.trim()), 'Xóa');
        assert.equal(await page.$eval('[data-store-note-input]', node => node.value), '');
        await page.click('[data-tab-target="store-warehouses"]');
        await page.waitForSelector('[form="warehouseDeleteForm_' + id(11) + '"]');
        assert.deepEqual(reads, ['store', 'store', 'warehouses']);
        assert.deepEqual(inspections, []);
        await page.click('[data-tab-target="store-notes"]');
        await page.waitForFunction(() => document.querySelector('[data-store-note-input]').value === 'Ghi chú thử nghiệm');
        assert.equal(await page.$eval('[data-store-save-action]', button => button.disabled), false);
        await page.click('[data-tab-target="store-info"]');
        await page.click('[data-tab-target="store-notes"]');
        await page.click('[data-tab-target="store-warehouses"]');
        assert.equal(requested.filter(url => url.endsWith('/warehouses')).length, 1);
        assert.equal(requested.filter(url => url.endsWith('/notes')).length, 1);
        assert.equal(new URL(page.url()).pathname, '/cua-hang');
        async function checkClick(selector, expected) {
            const before = inspections.length;
            await page.click(selector);
            await page.waitForFunction(sel => {
                const dialog = document.querySelector('.kv-delete-confirm-dialog[open]');
                return !!dialog || !document.querySelector(sel).disabled;
            }, {}, selector);
            if (await page.$('.kv-delete-confirm-dialog[open]')) {
                await page.click('.kv-delete-confirm-dialog .kv-delete-confirm-no');
            }
            await page.waitForFunction(sel => !document.querySelector(sel).disabled, {}, selector);
            assert.equal(inspections.length, before + 1);
            assert.equal(inspections.at(-1), expected);
        }
        await checkClick('[form="warehouseDeleteForm_' + id(11) + '"]', 'warehouse:' + id(11));
        assert.match(await page.evaluate(() => window.confirmations.at(-1)), /xóa vĩnh viễn/);
        await checkClick('[form="warehouseDeleteForm_' + id(12) + '"]', 'warehouse:' + id(12));
        assert.match(await page.evaluate(() => window.confirmations.at(-1)), /ngừng hoạt động/);
        const confirmationCount = await page.evaluate(() => window.confirmations.length);
        await checkClick('[form="warehouseDeleteForm_' + id(13) + '"]', 'warehouse:' + id(13));
        assert.match(await page.$eval('#warehouseLifecycleReason_' + id(13), node => node.textContent), /500 kg/);
        assert.equal(await page.evaluate(() => window.confirmations.length), confirmationCount);
        await page.click('[data-tab-target="store-info"]');
        await checkClick('[data-store-lifecycle-action]', 'store:' + id(1));
        assert.match(await page.evaluate(() => window.confirmations.at(-1)), /xóa vĩnh viễn/);
        await open(id(2)); await checkClick('[data-store-lifecycle-action]', 'store:' + id(2));
        assert.match(await page.evaluate(() => window.confirmations.at(-1)), /ngừng hoạt động/);
        await open(id(3)); await checkClick('[data-store-lifecycle-action]', 'store:' + id(3));
        assert.match(await page.$eval('#storeLifecycleReason_' + id(3), node => node.textContent), /5\.000\.000đ/);
        await open(id(4)); assert.ok(await page.$('[data-store-reactivate]')); assert.equal(await page.$('[data-store-history]'), null);
        await page.setExtraHTTPHeaders({ 'x-test-role': 'admin' });
        await page.goto(base + '/cua-hang', { waitUntil: 'networkidle0' }); await open(id(1));
        assert.equal(await page.$('[data-store-lifecycle-action]'), null);
        assert.equal(await page.$eval('select[data-store-original-status]', select => select.disabled), true);
        const denied = await fetch(base + '/cua-hang/api/' + id(1) + '/lifecycle-check', { headers: {accept:'application/json','x-test-role':'admin'} });
        assert.equal(denied.status, 403);
        const foreign = await fetch(base + '/cua-hang/api/' + id(2) + '/warehouse/' + id(11) + '/lifecycle-check', { headers: {accept:'application/json'} });
        assert.equal(foreign.status, 403);
        await page.goto(base + '/cua-hang?error=store_blocked&message=' + encodeURIComponent('<img src=x onerror=alert(1)>'), { waitUntil: 'networkidle0' });
        assert.equal(await page.$('.flash-message img'), null);
        assert.match(await page.$eval('.flash-message', node => node.textContent), /<img/);
        assert.deepEqual(errors, []);
        console.log('PASS store/warehouse lifecycle HTTP and Chromium: roles, direct update guard, ordinary edits, session cleanup, history GET/blocked writes, exact delete exceptions, lazy detail/warehouse/notes reads, action-time checks, confirmations, reactivation and escaped feedback; no DB.');
    } finally {
        if (browser) await browser.close();
        await new Promise(resolve => server.close(resolve));
    }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
