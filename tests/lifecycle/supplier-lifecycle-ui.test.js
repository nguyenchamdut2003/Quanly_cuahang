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
        message: number === 1 ? 'Nhà cung cấp chưa từng sử dụng.' : number === 3 ? 'Cửa hàng B còn 2.000.000đ tạm ứng chưa cấn trừ.' : 'Nhà cung cấp đã có lịch sử.'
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
    const posts = [], checks = [];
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
            ...base, canManageSupplierLifecycle: true, selectedSupplier: { ...suppliers.find(row => row._id === req.params.id), lifecycle: undefined }
        })); } catch (error) { next(error); }
    });
    app.get('/nha-cung-cap/api/:id/delete-check', (req, res) => {
        checks.push(req.params.id);
        const supplier = suppliers.find(row => row._id === req.params.id);
        if (!supplier || !supplier.lifecycle) return res.status(503).json({success:false,message:'Chưa kiểm tra được điều kiện'});
        res.json({success:true, ...supplier.lifecycle, name:supplier.ten_ncc,status:supplier.trang_thai});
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
            document.addEventListener('DOMContentLoaded', () => {
                window.KvDeleteConfirm.ask = async message => { window.lifecycleConfirmations.push(message); return false; };
                window.KvConfirm.ask = async (message, options) => { window.lifecycleConfirmations.push(message); return options.title === 'Xác nhận lưu' && !message.includes('ngừng hoạt động'); };
            });
            window.alert = message => window.lifecycleAlerts.push(message);
        });
        await page.goto(baseUrl + '/nha-cung-cap', { waitUntil: 'networkidle0' });
        async function open(number) {
            await page.click('tr[data-supplier-id="' + id(number) + '"] .kv-detail-code-link');
            await page.waitForSelector('#supplierInlineEdit_' + id(number));
        }
        async function clickAndWait(selector, pattern) {
            const before = await page.evaluate(() => window.lifecycleConfirmations.length);
            await page.click(selector);
            await page.waitForFunction(n => window.lifecycleConfirmations.length > n, {}, before);
            assert.match(await page.evaluate(() => window.lifecycleConfirmations.at(-1)), pattern);
        }
        await open(1);
        assert.deepEqual(checks, [], 'Opening details never checks deletion');
        assert.equal(await page.$eval('[data-supplier-lifecycle-action]', button => button.textContent.trim()), 'Xóa');
        await clickAndWait('[data-supplier-lifecycle-action]', /xóa vĩnh viễn.*không thể hoàn tác/);
        assert.deepEqual(checks,[id(1)]);
        await page.$eval('#supplierInlineEdit_' + id(1) + ' [name="ten_ncc"]', input => { input.value = 'Tên được sửa'; });
        await Promise.all([
            page.waitForResponse(response => response.url().endsWith('/' + id(1) + '/update') && response.request().method() === 'POST'),
            page.click('#supplierInlineEdit_' + id(1) + ' ~ .supplier-detail-footer .btn-success')
        ]);
        assert.equal(posts.length, 1); assert.equal(posts[0].body.ten_ncc, 'Tên được sửa');
        assert.match(await page.evaluate(() => window.lifecycleConfirmations.at(-1)), /lưu chỉnh sửa/);
        assert.deepEqual(checks,[id(1)], 'Ordinary save must not inspect lifecycle');
        await page.evaluate(() => window.hideGlobalLoading());
        await open(2);
        await clickAndWait('[data-supplier-lifecycle-action]', /ngừng hoạt động.*giữ nguyên lịch sử/);
        await page.select('#supplierInlineEdit_' + id(2) + ' [name="trang_thai"]', 'inactive');
        await clickAndWait('#supplierInlineEdit_' + id(2) + ' ~ .supplier-detail-footer .btn-success', /ngừng hoạt động.*sau khi xác nhận/);
        assert.equal(posts.length, 1);
        await open(3);
        assert.equal(await page.$eval('[data-supplier-lifecycle-action]', button => button.disabled), false);
        // The preview should supply the actual server message, not a stale disabled button.
        await clickAndWait('[data-supplier-lifecycle-action]', /Cửa hàng B.*2\.000\.000đ/);
        await open(4);
        assert.match(await page.$eval('#supplierLifecycleReason_' + id(4), node => node.textContent), /lịch sử.*kích hoạt lại/);
        await clickAndWait('[data-supplier-lifecycle-action]', /đã ngừng hoạt động/);
        await open(5);
        await clickAndWait('[data-supplier-lifecycle-action]', /Chưa kiểm tra/);
        await clickAndWait('[data-supplier-bulk-lifecycle]', /chọn ít nhất/);
        for (const number of [1, 2, 3]) await page.click('tr[data-supplier-id="' + id(number) + '"] .supplier-checkbox');
        await clickAndWait('[data-supplier-bulk-lifecycle]', /Máy chủ sẽ kiểm tra lại từng nhà cung cấp/);
        assert.equal(posts.length,1);
        await page.goto(baseUrl + '/nha-cung-cap?status=inactive', { waitUntil: 'networkidle0' });
        assert.equal(await page.$eval('select[name="status"]', select => select.value), 'inactive');
        assert.equal(await page.$$eval('tr.supplier-row', rows => rows.length), 1);
        await page.goto(baseUrl + '/nha-cung-cap?success=supplier_bulk_processed&deleted=1&deactivated=1&blocked=1&showResults=1&message=' + encodeURIComponent('<img src=x onerror=alert(1)>'), { waitUntil: 'networkidle0' });
        assert.match(await page.$eval('[data-supplier-lifecycle-feedback]', node => node.textContent), /Đã xóa: 1.*Đã ngừng hoạt động: 1.*Bị chặn: 1/s);
        assert.equal(await page.$('[data-supplier-lifecycle-feedback] img'), null);
        assert.equal(await page.$('[data-supplier-lifecycle-blocked-results] img'), null);
        assert.match(await page.$eval('[data-supplier-lifecycle-blocked-results]', node => node.textContent), /2\.000\.000đ/);
        assert.deepEqual(errors, []);
        console.log('PASS supplier lifecycle EJS/Chromium: lazy deletion preview, blocked/shared reasons, ordinary save confirmation, failed-inspection guard, mixed bulk selection/feedback, inactive filter, escaped messages; no DB.');
    } finally {
        if (browser) await browser.close();
        await new Promise(resolve => server.close(resolve));
    }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
