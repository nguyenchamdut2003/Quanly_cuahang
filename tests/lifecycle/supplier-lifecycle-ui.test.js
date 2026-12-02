const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { once } = require('node:events');
const express = require('express');
const ejs = require('ejs');
const puppeteer = require('puppeteer');

// Exercise the actual page, lazy detail, shared Header and browser events with
// memory-only endpoints. Never load the app, its environment or database.
const root = path.resolve(__dirname, '../..');
const id = number => String(number).padStart(24, '0');
const suppliers = [1, 2, 3, 4, 5].map(number => ({ _id: id(number), ma_ncc: 'NCC' + number,
    ten_ncc: 'Nhà cung cấp ' + number, trang_thai: number === 4 ? 'inactive' : 'active',
    lifecycle: number === 5 ? undefined : {
        action: number === 1 ? 'delete' : number === 3 ? 'blocked' : 'deactivate',
        canDelete: number === 1, canDeactivate: number === 2 || number === 4,
        reasons: number === 3 ? [{ message: 'Cửa hàng B còn 2.000.000đ tạm ứng chưa cấn trừ.' }] : [],
        message: number === 1 ? 'Nhà cung cấp chưa từng sử dụng.' : 'Nhà cung cấp đã có lịch sử.'
    }
}));

async function main() {
    for (const view of ['nha-cung-cap/index.ejs', 'nha-cung-cap/_detail-panel.ejs', 'nha-cung-cap/partials/_tab-info.ejs']) {
        const filename = path.join(root, 'views', view);
        ejs.compile(fs.readFileSync(filename, 'utf8'), { filename });
    }
    const app = express();
    app.use(express.urlencoded({ extended: false }));
    app.use(express.static(path.join(root, 'public')));
    const posts = [];
    const base = {
        activeMenu: 'nha-cung-cap', user: { vai_tro: 'admin', trang_thai: 'active', ho_ten: 'Fixture Admin' },
        flash: {}, formMode: '', suppliers, supplierGroups: [], addressTypes: [], filter: {}, filterQueryString: '',
        pagination: null, debtWarnDefaultDays: 10, formatDate: () => '', refLink: (_type, supplier) => supplier.ma_ncc
    };
    app.get('/nha-cung-cap', async (req, res, next) => {
        try {
            const resultRows = req.query.showResults ? [{ supplierId: id(3), name: '<img src=x onerror=alert(1)>', action: 'blocked',
                message: 'Còn 2.000.000đ tạm ứng chưa cấn trừ.' }] : [];
            res.send(await ejs.renderFile(path.join(root, 'views/nha-cung-cap/index.ejs'), { ...base,
                flash: req.query, filter: { status: req.query.status || 'all' }, supplierLifecycleResults: resultRows,
                suppliers: req.query.status === 'inactive' ? suppliers.filter(row => row.trang_thai === 'inactive') : suppliers
            }));
        } catch (error) { next(error); }
    });
    app.get('/nha-cung-cap/api/:id/detail', async (req, res, next) => {
        try { res.send(await ejs.renderFile(path.join(root, 'views/nha-cung-cap/_detail-panel.ejs'), {
            ...base, selectedSupplier: suppliers.find(row => row._id === req.params.id)
        })); } catch (error) { next(error); }
    });
    app.get('/nha-cung-cap/api/table-metrics', (_req, res) => res.json({ success: true, rows: [] }));
    app.post('/nha-cung-cap/:id/update', (req, res) => { posts.push({ id: req.params.id, body: req.body }); res.sendStatus(204); });
    app.post('/nha-cung-cap/:id/delete', (_req, res) => { throw new Error('Confirmation cancellation must prevent deletion'); });
    app.post('/nha-cung-cap/delete-selected', (_req, res) => { throw new Error('Confirmation cancellation must prevent bulk processing'); });
    const server = app.listen(0, '127.0.0.1');
    let browser;
    try {
        await once(server, 'listening');
        const baseUrl = 'http://127.0.0.1:' + server.address().port;
        const chrome = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
        browser = await puppeteer.launch({ headless: true, pipe: true,
            executablePath: process.env.PUPPETEER_EXECUTABLE_PATH || (fs.existsSync(chrome) ? chrome : undefined), args: ['--no-sandbox'] });
        const page = await browser.newPage(); page.setDefaultTimeout(5000);
        const errors = []; page.on('pageerror', error => errors.push(error.message));
        await page.evaluateOnNewDocument(() => {
            window.lifecycleConfirmations = []; window.lifecycleAlerts = [];
            window.confirm = message => { window.lifecycleConfirmations.push(message); return false; };
            window.alert = message => window.lifecycleAlerts.push(message);
        });
        await page.goto(baseUrl + '/nha-cung-cap', { waitUntil: 'networkidle0' });
        async function open(number) {
            await page.click('tr[data-supplier-id="' + id(number) + '"] .kv-detail-code-link');
            await page.waitForSelector('#supplierInlineEdit_' + id(number));
        }
        await open(1);
        assert.equal(await page.$eval('[data-supplier-lifecycle-action]', button => button.textContent.trim()), 'Xóa nhà cung cấp');
        await page.click('[data-supplier-lifecycle-action]');
        assert.match(await page.evaluate(() => window.lifecycleConfirmations.at(-1)), /xóa vĩnh viễn.*không thể hoàn tác/);
        await page.$eval('#supplierInlineEdit_' + id(1) + ' [name="ten_ncc"]', input => { input.value = 'Tên được sửa'; });
        const before = await page.evaluate(() => window.lifecycleConfirmations.length);
        await Promise.all([
            page.waitForResponse(response => response.url().endsWith('/' + id(1) + '/update') && response.request().method() === 'POST'),
            page.click('#supplierInlineEdit_' + id(1) + ' ~ .supplier-detail-footer .btn-success')
        ]);
        assert.equal(posts.length, 1); assert.equal(posts[0].body.ten_ncc, 'Tên được sửa');
        assert.equal(await page.evaluate(() => window.lifecycleConfirmations.length), before, 'Ordinary save must not ask lifecycle confirmation');
        await page.evaluate(() => window.hideGlobalLoading());
        await open(2);
        assert.equal(await page.$eval('[data-supplier-lifecycle-action]', button => button.textContent.trim()), 'Ngừng hoạt động');
        await page.click('[data-supplier-lifecycle-action]');
        assert.match(await page.evaluate(() => window.lifecycleConfirmations.at(-1)), /ngừng hoạt động.*tất cả cửa hàng/);
        await page.select('#supplierInlineEdit_' + id(2) + ' [name="trang_thai"]', 'inactive');
        await page.click('#supplierInlineEdit_' + id(2) + ' ~ .supplier-detail-footer .btn-success');
        assert.match(await page.evaluate(() => window.lifecycleConfirmations.at(-1)), /ngừng hoạt động.*tất cả cửa hàng/);
        assert.equal(posts.length, 1);
        await open(3);
        assert.equal(await page.$eval('[data-supplier-lifecycle-action]', button => button.disabled), true);
        assert.equal(await page.$eval('#supplierInlineEdit_' + id(3) + ' option[value="inactive"]', option => option.disabled), true);
        assert.match(await page.$eval('#supplierLifecycleReason_' + id(3), node => node.textContent), /Cửa hàng B.*2\.000\.000đ/);
        await open(4);
        assert.match(await page.$eval('#supplierLifecycleReason_' + id(4), node => node.textContent), /lịch sử.*kích hoạt lại/);
        await page.select('#supplierInlineEdit_' + id(4) + ' [name="trang_thai"]', 'active');
        await page.click('#supplierInlineEdit_' + id(4) + ' ~ .supplier-detail-footer .btn-success');
        assert.match(await page.evaluate(() => window.lifecycleConfirmations.at(-1)), /kích hoạt lại/);
        await open(5);
        assert.equal(await page.$eval('[data-supplier-lifecycle-action]', button => button.disabled), true);
        assert.match(await page.$eval('#supplierLifecycleReason_' + id(5), node => node.textContent), /Chưa kiểm tra/);
        await page.click('[data-supplier-bulk-lifecycle]');
        assert.match(await page.evaluate(() => window.lifecycleAlerts.at(-1)), /chọn ít nhất/);
        for (const number of [1, 2, 3]) await page.click('tr[data-supplier-id="' + id(number) + '"] .supplier-checkbox');
        await page.click('[data-supplier-bulk-lifecycle]');
        assert.match(await page.evaluate(() => window.lifecycleConfirmations.at(-1)), /3 nhà cung cấp.*xóa vĩnh viễn.*ngừng hoạt động.*giữ nguyên/);
        await page.goto(baseUrl + '/nha-cung-cap?status=inactive', { waitUntil: 'networkidle0' });
        assert.equal(await page.$eval('select[name="status"]', select => select.value), 'inactive');
        assert.equal(await page.$$eval('tr.supplier-row', rows => rows.length), 1);
        await page.goto(baseUrl + '/nha-cung-cap?success=supplier_bulk_processed&deleted=1&deactivated=1&blocked=1&showResults=1&message=' + encodeURIComponent('<img src=x onerror=alert(1)>'), { waitUntil: 'networkidle0' });
        assert.match(await page.$eval('[data-supplier-lifecycle-feedback]', node => node.textContent), /Đã xóa: 1.*Đã ngừng hoạt động: 1.*Bị chặn: 1/s);
        assert.equal(await page.$('[data-supplier-lifecycle-feedback] img'), null);
        assert.equal(await page.$('[data-supplier-lifecycle-blocked-results] img'), null);
        assert.match(await page.$eval('[data-supplier-lifecycle-blocked-results]', node => node.textContent), /2\.000\.000đ/);
        assert.deepEqual(errors, []);
        console.log('PASS supplier lifecycle EJS/Chromium: delete vs inactive confirmation, blocked/shared reasons, state update/reactivation, ordinary save, missing-inspection guard, mixed bulk selection/feedback, inactive filter, escaped messages; no DB.');
    } finally {
        if (browser) await browser.close();
        await new Promise(resolve => server.close(resolve));
    }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
