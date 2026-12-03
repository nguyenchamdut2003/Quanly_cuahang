const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { once } = require('node:events');
const express = require('express');
const ejs = require('ejs');
const puppeteer = require('puppeteer');

// Actual EJS, Header and browser events; memory endpoints only, no app or DB.
const root = path.resolve(__dirname, '../..');
const id = number => String(number).padStart(24, '0');
const products = [1, 2, 3, 4, 5, 6, 7].map(number => ({
    _id: id(number), ma_hang: 'HH' + number, ten_hang: 'Hàng hóa ' + number,
    trang_thai: number === 4 ? 'inactive' : 'active', quan_ly_theo_lo: number === 4,
    lifecycle: number === 5 ? undefined : {
        action: number === 1 ? 'delete' : number === 3 ? 'blocked' : number === 7 ? 'unknown' : 'deactivate',
        reasons: number === 3 ? [{ message: 'Kho B còn 2 đơn vị trong lô LOT2, không thể ngừng kinh doanh.' }] : [],
        message: number === 1 ? 'Chưa sử dụng, không có tồn kho và ràng buộc.' : 'Đã có lịch sử, không còn tồn và chứng từ chờ.'
    }
}));
const decision = product => ({ id: product._id, productId: product._id,
    code: product.ma_hang, name: product.ten_hang, ...(product.lifecycle || { action: 'blocked', message: 'Chưa kiểm tra.' }) });
function result(items) {
    return { success: true, items, summary: { deleted: items.filter(row => row.action === 'delete').length,
        deactivated: items.filter(row => row.action === 'deactivate').length,
        blocked: items.filter(row => row.action === 'blocked').length } };
}

async function main() {
    for (const view of ['hang-hoa/index.ejs', 'hang-hoa/_detail-panel.ejs']) {
        const filename = path.join(root, 'views', view);
        ejs.compile(fs.readFileSync(filename, 'utf8'), { filename });
    }
    const app = express(); app.use(express.json()); app.use(express.urlencoded({ extended: false }));
    app.use(express.static(path.join(root, 'public')));
    const requests = [], posts = [];
    let previewFails = false;
    const base = { activeMenu: 'hang-hoa', user: { vai_tro: 'admin', trang_thai: 'active', ho_ten: 'Fixture Admin' },
        flash: {}, formMode: '', products, groups: [], units: [], suppliers: [], bangGiaList: [],
        filter: {}, filterQueryString: '', pagination: null, canManageProductLifecycle: true,
        formatDate: () => '', refLink: (_type, product) => product.ma_hang };
    app.get('/hang-hoa', async (req, res, next) => {
        try { res.send(await ejs.renderFile(path.join(root, 'views/hang-hoa/index.ejs'), { ...base,
            flash: req.query, filter: { status: req.query.status || 'all' }, canManageProductLifecycle: !req.query.readonly,
            products: req.query.status === 'inactive' ? products.filter(row => row.trang_thai === 'inactive') : products,
            productLifecycleResults: req.query.showResults ? [{ code: 'HH3', action: 'blocked', message: '<img src=x onerror=alert(1)> Kho B còn tồn.' }] : []
        })); } catch (error) { next(error); }
    });
    app.get('/hang-hoa/api/:id/detail', async (req, res, next) => {
        try { res.send(await ejs.renderFile(path.join(root, 'views/hang-hoa/_detail-panel.ejs'), {
            ...base, canManageProductLifecycle: !String(req.get('referer') || '').includes('readonly=1'), item: products.find(row => row._id === req.params.id)
        })); } catch (error) { next(error); }
    });
    app.get('/hang-hoa/api/table-metrics', (_req, res) => res.json({ success: true, metrics: {} }));
    app.get('/hang-hoa/api/filter-options', (_req, res) => res.json({ success: true, groups: [], units: [], suppliers: [] }));
    app.get('/hang-hoa/api/:id/:tab', (req, res) => res.send('<p data-history-fixture>Lịch sử giữ nguyên: ' + req.params.tab + '</p>'));
    app.post('/hang-hoa/deletion-preview', (req, res) => {
        requests.push({ path: req.path, ids: req.body.ids });
        if (previewFails) return res.status(503).json({ success: false, message: 'Không kiểm tra được tồn kho, vui lòng thử lại.' });
        const items = req.body.ids.map(value => decision(products.find(row => row._id === value)));
        const blockedItem = items.find(row => row.action === 'blocked');
        if (items.length > 1 && blockedItem) blockedItem.reasons = [{ message: '<img src=x onerror=alert(1)> Kho B còn tồn.' }];
        res.json(result(items));
    });
    app.post('/hang-hoa/delete-selected', (req, res) => {
        requests.push({ path: req.path, ids: req.body.ids });
        res.json(result(req.body.ids.map(value => decision(products.find(row => row._id === value)))));
    });
    app.post('/hang-hoa/:id/delete', (req, res) => {
        requests.push({ path: req.path, ids: req.body.ids });
        const item = decision(products.find(row => row._id === req.params.id));
        if (req.params.id === id(6)) {
            item.action = 'blocked'; item.reasons = [{ message: 'Tồn kho vừa thay đổi: Kho A còn 1 đơn vị.' }];
            return res.status(409).json({ ...result([item]), success: false });
        }
        res.json(result([item]));
    });
    app.post('/hang-hoa/:id/update', (req, res) => { posts.push({ id: req.params.id, body: req.body }); res.sendStatus(204); });
    app.use((error, _req, res, _next) => { console.error(error); res.status(500).send(error.message); });
    const server = app.listen(0, '127.0.0.1'); let browser;
    try {
        await once(server, 'listening');
        const baseUrl = 'http://127.0.0.1:' + server.address().port;
        const chrome = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
        browser = await puppeteer.launch({ headless: true, pipe: true,
            executablePath: process.env.PUPPETEER_EXECUTABLE_PATH || (fs.existsSync(chrome) ? chrome : undefined), args: ['--no-sandbox'] });
        const page = await browser.newPage(); page.setDefaultTimeout(5000);
        const errors = [], oldTrashRequests = [];
        page.on('pageerror', error => errors.push(error.message));
        page.on('request', request => { if (/\/hang-hoa\/trash\//.test(request.url())) oldTrashRequests.push(request.url()); });
        await page.evaluateOnNewDocument(() => {
            window.lifecycleConfirmations = []; window.lifecycleAlerts = [];
            window.confirm = message => { window.lifecycleConfirmations.push(message); return false; };
            document.addEventListener('DOMContentLoaded', () => {
                window.KvDeleteConfirm.ask = async message => { window.lifecycleConfirmations.push(message); return false; };
            });
            window.alert = message => window.lifecycleAlerts.push(message);
        });
        const goto = query => page.goto(baseUrl + '/hang-hoa' + (query || ''), { waitUntil: 'networkidle0' });
        async function open(number) {
            await page.click('tr[data-kv-detail-id="' + id(number) + '"] .kv-detail-code-link');
            await page.waitForSelector('.product-detail[data-product-id="' + id(number) + '"]');
        }
        async function preview(number) {
            await open(number); await page.click('[data-product-lifecycle-action]');
            await page.waitForFunction(() => document.querySelector('#productTrashImpactRows').children.length > 0);
        }
        async function waitForEditor() {
            await page.waitForFunction(() => getComputedStyle(document.querySelector('#addProductModalOverlay')).opacity === '1');
        }
        await goto(); await page.click('#openProductTrashModal');
        assert.match(await page.evaluate(() => window.lifecycleAlerts.at(-1)), /chọn ít nhất/);
        await preview(1);
        assert.equal(await page.$eval('[data-product-lifecycle-action]', button => button.textContent.trim()), 'Xóa');
        assert.match(await page.$eval('#productTrashAlert', node => node.textContent), /xóa vĩnh viễn 1.*không thể hoàn tác/);
        assert.equal(await page.$eval('#productTrashConfirm', button => getComputedStyle(button).display !== 'none' && !button.disabled), true, 'Header must preserve lifecycle control');
        await page.click('#productTrashConfirm');
        await page.waitForFunction(() => document.querySelector('#productTrashConfirm').textContent === 'Đã xử lý');
        assert.match(await page.$eval('#productLifecycleSummary', node => node.textContent), /Đã xóa: 1.*Đã ngừng kinh doanh: 0/);
        assert.equal(requests.at(-1).path, '/hang-hoa/' + id(1) + '/delete');
        await goto(); await preview(2);
        assert.equal(await page.$eval('[data-product-lifecycle-action]', button => button.textContent.trim()), 'Xóa');
        assert.match(await page.$eval('#productLifecycleSummary', node => node.textContent), /Sẽ xóa: 0.*Sẽ ngừng kinh doanh: 1/);
        await page.click('#productTrashConfirm');
        await page.waitForFunction(() => document.querySelector('#productTrashConfirm').textContent === 'Đã xử lý');
        assert.match(await page.$eval('#productTrashImpactRows', node => node.textContent), /Đã ngừng kinh doanh/);
        await goto(); await open(3);
        assert.equal(await page.$eval('[data-product-lifecycle-action]', button => button.disabled), true);
        assert.match(await page.$eval('[data-product-lifecycle-reason]', node => node.textContent), /Kho B.*LOT2/);
        await page.click('.btn-edit-product');
        await waitForEditor();
        assert.equal(await page.$eval('#productCreateForm option[value="inactive"]', option => option.disabled), true);
        await page.click('#addProductModalCancel');
        await page.waitForSelector('#addProductModalOverlay', { hidden: true }); await open(5);
        assert.equal(await page.$eval('[data-product-lifecycle-action]', button => button.disabled), true);
        assert.match(await page.$eval('[data-product-lifecycle-reason]', node => node.textContent), /Chưa kiểm tra/);
        await goto(); await open(7);
        assert.equal(await page.$eval('[data-product-lifecycle-action]', button => button.disabled), true, 'Unknown lifecycle action must fail closed');
        await page.click('.btn-edit-product'); await waitForEditor();
        assert.equal(await page.$eval('#productCreateForm option[value="inactive"]', option => option.disabled), true);
        await goto();
        for (const number of [1, 2, 3]) await page.click('tr[data-kv-detail-id="' + id(number) + '"] .product-checkbox');
        await page.click('#openProductTrashModal');
        await page.waitForFunction(() => document.querySelector('#productTrashImpactRows').children.length === 3);
        assert.match(await page.$eval('#productLifecycleSummary', node => node.textContent), /Sẽ xóa: 1.*Sẽ ngừng kinh doanh: 1.*Bị chặn: 1/);
        assert.equal(await page.$eval('#productTrashConfirm', button => button.disabled), false, 'Mixed batch must retain eligible items');
        assert.equal(await page.$('#productTrashImpactRows img'), null);
        assert.match(await page.$eval('#productTrashImpactRows', node => node.textContent), /<img src=x onerror=alert\(1\)> Kho B còn tồn/);
        await page.click('#productTrashConfirm');
        await page.waitForFunction(() => document.querySelector('#productTrashConfirm').textContent === 'Đã xử lý');
        assert.equal(requests.at(-1).path, '/hang-hoa/delete-selected');
        assert.equal(requests.at(-1).ids.length, 3);
        assert.match(await page.$eval('#productLifecycleSummary', node => node.textContent), /Đã xóa: 1.*Đã ngừng kinh doanh: 1.*Bị chặn: 1/);
        await goto(); await page.click('tr[data-kv-detail-id="' + id(3) + '"] .product-checkbox');
        await page.click('#openProductTrashModal');
        await page.waitForFunction(() => document.querySelector('#productTrashImpactRows').children.length === 1);
        assert.equal(await page.$eval('#productTrashConfirm', button => button.disabled), true, 'All blocked selection must not submit');
        await goto(); await preview(6); await page.click('#productTrashConfirm');
        await page.waitForFunction(() => document.querySelector('#productTrashConfirm').textContent === 'Đã xử lý');
        assert.match(await page.$eval('#productTrashImpactRows', node => node.textContent), /Bị chặn.*Tồn kho vừa thay đổi/s);
        assert.match(await page.$eval('#productLifecycleSummary', node => node.textContent), /Đã xóa: 0.*Đã ngừng kinh doanh: 0.*Bị chặn: 1/);
        await goto(); previewFails = true; await open(2); await page.click('[data-product-lifecycle-action]');
        await page.waitForFunction(() => document.querySelector('#productTrashAlert').textContent.includes('Không kiểm tra được'));
        assert.equal(await page.$eval('#productTrashConfirm', button => button.disabled), true);
        previewFails = false;
        await goto(); await open(2); await page.click('.btn-edit-product'); await waitForEditor();
        await page.$eval('#productCreateForm [name="ten_hang"]', input => { input.value = 'Tên mới'; });
        await Promise.all([page.waitForResponse(response => response.url().endsWith('/update') && response.request().method() === 'POST'), page.click('#productModalSubmitBtn')]);
        assert.equal(posts.length, 1); assert.equal(posts[0].body.ten_hang, 'Tên mới');
        assert.equal(await page.evaluate(() => window.lifecycleConfirmations.length), 0, 'Ordinary save must not ask lifecycle confirmation');
        await page.select('#productCreateForm [name="trang_thai"]', 'inactive'); await page.click('#productModalSubmitBtn');
        await page.waitForFunction(() => window.lifecycleConfirmations.length === 1);
        assert.match(await page.evaluate(() => window.lifecycleConfirmations[0]), /ngừng kinh doanh.*lịch sử/);
        assert.equal(posts.length, 1, 'Cancelled status confirmation must not submit');
        assert.equal(requests.at(-1).path, '/hang-hoa/deletion-preview');
        await goto('?status=inactive');
        assert.equal(await page.$eval('#productStatusInput', input => input.value), 'inactive');
        assert.equal(await page.$$eval('tr.product-list-row', rows => rows.length), 1);
        await open(4);
        assert.match(await page.$eval('[data-product-lifecycle-reason]', node => node.textContent), /Lịch sử.*kích hoạt lại/);
        for (const tab of ['product-card', 'product-stock', 'product-lots']) {
            await page.click('[data-tab-target="' + tab + '"]');
            await page.waitForSelector('[data-tab-panel="' + tab + '"] [data-history-fixture]');
        }
        await page.click('[data-tab-target="product-info"]'); await page.click('.btn-edit-product:not([data-product-reactivate])'); await waitForEditor();
        assert.equal(await page.$eval('#productCreateForm [name="trang_thai"]', input => input.value), 'inactive');
        await Promise.all([page.waitForResponse(response => response.url().endsWith('/update') && response.request().method() === 'POST'), page.click('#productModalSubmitBtn')]);
        assert.equal(posts.at(-1).body.trang_thai, 'inactive');
        assert.equal(await page.evaluate(() => window.lifecycleConfirmations.length), 0, 'Ordinary inactive save must preserve status without confirmation');
        await page.click('#addProductModalCancel'); await page.waitForSelector('#addProductModalOverlay', { hidden: true });
        await page.click('[data-product-reactivate]'); await waitForEditor();
        assert.equal(await page.$eval('#productCreateForm [name="trang_thai"]', input => input.value), 'active');
        await page.click('#productModalSubmitBtn');
        assert.match(await page.evaluate(() => window.lifecycleConfirmations.at(-1)), /kích hoạt lại/);
        await goto('?success=product_bulk_processed&deleted=1&deactivated=1&blocked=1&showResults=1&message=' + encodeURIComponent('<img src=x onerror=alert(1)>'));
        assert.match(await page.$eval('[data-product-lifecycle-feedback]', node => node.textContent), /Đã xóa: 1.*Đã ngừng kinh doanh: 1.*Bị chặn: 1/s);
        assert.equal(await page.$('[data-product-lifecycle-feedback] img'), null);
        assert.equal(await page.$('[data-product-lifecycle-blocked-results] img'), null);
        assert.match(await page.$eval('[data-product-lifecycle-blocked-results]', node => node.textContent), /Kho B còn tồn/);
        await goto('?readonly=1');
        assert.equal(await page.$eval('#openProductTrashModal', button => button.disabled), true);
        await open(2); assert.equal(await page.$eval('[data-product-lifecycle-action]', button => button.disabled), true);
        assert.match(await page.$eval('[data-product-lifecycle-reason]', node => node.textContent), /không có quyền/);
        await page.click('.btn-edit-product'); await waitForEditor();
        assert.equal(await page.$eval('#productCreateForm [name="trang_thai"]', input => input.disabled), true);
        await goto('?readonly=1&status=inactive'); await open(4);
        assert.equal(await page.$eval('[data-product-reactivate]', button => button.disabled), true);
        assert.deepEqual(oldTrashRequests, []); assert.deepEqual(errors, []);
        console.log('PASS product lifecycle EJS/Chromium: preview, delete/deactivate, mixed batch, fresh blocked result, disabled/missing inspection, ordinary save, status preview, inactive history/reactivation, escaped feedback, no trash requests; no DB.');
    } finally {
        if (browser) await browser.close();
        await new Promise(resolve => server.close(resolve));
    }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
