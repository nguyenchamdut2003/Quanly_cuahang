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
let calls = [], blocked = false, session = { cua_hang_id: id(1) };
function query(row) { return { lean: async () => row ? clone(row) : null, select() { return this; } }; }
const CuaHang = {
    findById: value => query(dbStores.find(row => row._id === String(value))),
    findOne: filter => query(dbStores.find(row => Object.entries(filter).every(([key, value]) => row[key] === String(value)))),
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
function warehouseForms(storeId) {
    return '<form id="warehouseAddForm" method="post"></form>' + warehouses.map(row =>
        '<form id="warehouseForm_' + row._id + '" method="post"></form><form id="warehouseDeleteForm_' + row._id + '" method="post" action="/cua-hang/' + storeId + '/warehouse/' + row._id + '/delete"></form>').join('');
}
const controllers = { ...crud, ...lifecycleController,
    async index(req, res, next) {
        try { res.send(await ejs.renderFile(path.join(root, 'views/cua-hang/index.ejs'), {
            user: req.user, stores, activeMenu: 'cua-hang', flash: req.query, filter: {}, pagination: null,
            editingStore: null, formMode: '', filterQueryString: '', provinceOptions: [], formatDate: () => ''
        })); } catch (error) { next(error); }
    },
    async detail(req, res, next) {
        try {
            const selectedStore = stores.find(row => row._id === req.params.id);
            const html = await ejs.renderFile(path.join(root, 'views/cua-hang/_detail-panel.ejs'), {
                selectedStore, warehouses, formatDate: () => '', canManageStoreLifecycle: req.user.vai_tro === 'super_admin'
            });
            res.json({ success: true, html, forms_html: warehouseForms(req.params.id), warehouse_count: warehouses.length });
        } catch (error) { next(error); }
    },
    warehouseCounts: (_req, res) => res.json({ success: true, counts: {} }),
    provinceOptions: (_req, res) => res.json({ success: true, items: [] })
};
const router = load('routes/cuaHang.js', { express, multer: require('multer'), '../middlewares/auth.middleware': auth,
    '../controllers/cuahangcontroller': new Proxy(controllers, { get: (target, key) => target[key] || ((_req, res) => res.sendStatus(204)) }) });

async function main() {
    const app = express(); app.use(express.json()); app.use(express.urlencoded({ extended: false }));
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

        const chrome = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
        browser = await puppeteer.launch({ headless: true, pipe: true,
            executablePath: process.env.PUPPETEER_EXECUTABLE_PATH || (fs.existsSync(chrome) ? chrome : undefined), args: ['--no-sandbox'] });
        const page = await browser.newPage(); page.setDefaultTimeout(5000); const errors = [];
        page.on('pageerror', error => errors.push(error.message));
        await page.goto(base + '/cua-hang', { waitUntil: 'networkidle0' });
        await page.evaluate(() => { window.confirmations = []; window.confirm = text => { window.confirmations.push(text); return false; }; });
        async function open(storeId) {
            await page.click('tr[data-kv-detail-id="' + storeId + '"] .kv-detail-code-link');
            await page.waitForSelector('.store-detail[data-store-id="' + storeId + '"]');
        }
        await open(id(1));
        assert.equal(await page.$eval('[data-store-lifecycle-action]', button => button.textContent), 'Xóa cửa hàng');
        await page.click('[data-store-lifecycle-action]');
        assert.match(await page.evaluate(() => window.confirmations.at(-1)), /xóa cửa hàng chưa từng sử dụng.*không thể hoàn tác/);
        await page.click('[data-tab-target="store-warehouses"]');
        assert.equal(await page.$eval('[form="warehouseDeleteForm_' + id(11) + '"]', button => button.textContent.trim()), 'Xóa');
        assert.equal(await page.$eval('[form="warehouseDeleteForm_' + id(12) + '"]', button => button.textContent.trim()), 'Ngừng hoạt động');
        assert.equal(await page.$eval('[form="warehouseDeleteForm_' + id(13) + '"]', button => button.disabled), true);
        assert.match(await page.$eval('#warehouseLifecycleReason_' + id(13), node => node.textContent), /500 kg/);
        await page.click('[form="warehouseDeleteForm_' + id(11) + '"]');
        assert.match(await page.evaluate(() => window.confirmations.at(-1)), /xóa vĩnh viễn/);
        await page.click('[form="warehouseDeleteForm_' + id(12) + '"]');
        assert.match(await page.evaluate(() => window.confirmations.at(-1)), /ngừng hoạt động.*Lịch sử/);
        await open(id(2)); await page.click('[data-store-lifecycle-action]');
        assert.match(await page.evaluate(() => window.confirmations.at(-1)), /giữ nguyên toàn bộ dữ liệu/);
        await open(id(3)); assert.equal(await page.$eval('[data-store-lifecycle-action]', button => button.disabled), true);
        assert.match(await page.$eval('#storeLifecycleReason_' + id(3), node => node.textContent), /5\.000\.000đ/);
        await open(id(4)); assert.ok(await page.$('[data-store-reactivate]')); assert.ok(await page.$('[data-store-history]'));
        await page.setExtraHTTPHeaders({ 'x-test-role': 'admin' });
        await page.goto(base + '/cua-hang', { waitUntil: 'networkidle0' }); await open(id(1));
        assert.equal(await page.$('[data-store-lifecycle-action]'), null);
        assert.equal(await page.$eval('select[data-store-original-status]', select => select.disabled), true);
        await page.goto(base + '/cua-hang?error=store_blocked&message=' + encodeURIComponent('<img src=x onerror=alert(1)>'), { waitUntil: 'networkidle0' });
        assert.equal(await page.$('.flash-message img'), null);
        assert.match(await page.$eval('.flash-message', node => node.textContent), /<img/);
        assert.deepEqual(errors, []);
        console.log('PASS store/warehouse lifecycle HTTP and Chromium: roles, direct update guard, ordinary edits, session cleanup, history GET/blocked writes, exact delete exceptions, action labels/reasons, confirmations, reactivation and escaped feedback; no DB.');
    } finally {
        if (browser) await browser.close();
        await new Promise(resolve => server.close(resolve));
    }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
