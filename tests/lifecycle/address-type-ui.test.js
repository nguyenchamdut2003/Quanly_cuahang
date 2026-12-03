const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { once } = require('node:events');
const express = require('express');
const ejs = require('ejs');
const puppeteer = require('puppeteer');

// Real pages, shared Header/modal and dynamically loaded address tabs. All
// endpoints and mutations are memory-only; application/DB modules are not loaded.
const root = path.resolve(__dirname, '../..');
const id = number => String(number).padStart(24, '0');
const fixtureTypes = () => [
    { _id: id(1), ma_loai: 'khac', ten_loai: 'Khác', trang_thai: 'active', usage: { customers: 0, suppliers: 0, total: 0 } },
    { _id: id(2), ma_loai: 'nha_rieng', ten_loai: 'Nhà riêng', trang_thai: 'active', usage: { customers: 12, suppliers: 0, total: 12 } },
    { _id: id(3), ma_loai: 'kho_ncc', ten_loai: 'Kho NCC', trang_thai: 'active', usage: { customers: 0, suppliers: 3, total: 3 } },
    { _id: id(4), ma_loai: 'kho_giao', ten_loai: 'Kho giao hàng', trang_thai: 'active', usage: { customers: 5, suppliers: 3, total: 8 } },
    { _id: id(5), ma_loai: 'kho_phu', ten_loai: 'Kho phụ', trang_thai: 'active', usage: { customers: 0, suppliers: 0, total: 0 } },
    { _id: id(6), ma_loai: 'kho_cu', ten_loai: 'Kho cũ', trang_thai: 'inactive', usage: { customers: 1, suppliers: 1, total: 2 } },
    { _id: id(7), ma_loai: 'loai_bo', ten_loai: 'Loại bỏ', trang_thai: 'inactive', usage: { customers: 0, suppliers: 0, total: 0 } },
    { _id: id(8), ma_loai: 'ten_kiem_thu', ten_loai: '</script><img src=x onerror=alert(1)>', trang_thai: 'inactive', usage: { customers: 1, suppliers: 0, total: 1 } }
];

async function main() {
    const views = ['khach-hang/index.ejs', 'nha-cung-cap/index.ejs', 'partials/address-type-modal.ejs',
        'khach-hang/partials/_tab-addresses.ejs', 'nha-cung-cap/partials/_tab-address.ejs'];
    for (const view of views) {
        const filename = path.join(root, 'views', view);
        ejs.compile(fs.readFileSync(filename, 'utf8'), { filename });
    }
    const app = express(); app.use(express.urlencoded({ extended: false })); app.use(express.static(path.join(root, 'public')));
    let types = fixtureTypes(), previewFails = false, finalAction;
    const requests = [];
    const lists = () => ({ addressTypes: types.filter(row => row.trang_thai === 'active'), addressTypesAll: types, addressTypeManagement: types });
    const locals = kind => ({ activeMenu: kind, user: { vai_tro: 'admin', trang_thai: 'active', ho_ten: 'Fixture Admin' },
        flash: {}, formMode: '', filter: {}, filterQueryString: '', pagination: null, summaryTotals: {},
        customers: [], customerGroups: [], suppliers: [], supplierGroups: [], debtWarnDefaultDays: 10,
        formatDate: () => '', refLink: (_type, _entity, label) => label || '', ...lists() });
    for (const kind of ['khach-hang', 'nha-cung-cap']) {
        app.get('/' + kind, async (req, res, next) => {
            try { res.send(await ejs.renderFile(path.join(root, 'views', kind, 'index.ejs'), {
                ...locals(kind), canManageAddressTypes: !req.query.readonly
            })); } catch (error) { next(error); }
        });
        app.get('/' + kind + '/address-types', (req, res) => { requests.push({ path: req.path, method: 'GET' }); res.json({ success: true, ...lists() }); });
        app.post('/' + kind + '/address-types/:id/preview', (req, res) => {
            requests.push({ path: req.path, method: 'POST' });
            if (previewFails) return res.status(503).json({ success: false, message: 'Chưa kiểm tra được liên kết địa chỉ.' });
            const type = types.find(row => row._id === req.params.id);
            return res.json({ success: true, action: type.ma_loai === 'khac' ? 'blocked' : type.usage.total ? 'deactivate' : 'delete',
                usage: type.usage, name: type.ten_loai });
        });
        app.post('/' + kind + '/address-types/:id/:operation', (req, res) => {
            requests.push({ path: req.path, method: 'POST', body: req.body });
            const type = types.find(row => row._id === req.params.id);
            let action = req.params.operation;
            if (action === 'delete') {
                action = finalAction || (type.usage.total ? 'deactivate' : 'delete');
                if (action === 'delete') types = types.filter(row => row !== type);
                else type.trang_thai = 'inactive';
            } else if (action === 'reactivate') type.trang_thai = 'active';
            else if (action === 'update') type.ten_loai = req.body.ten_loai;
            res.json({ success: true, action, message: action === 'delete' ? 'Đã xóa loại địa chỉ chưa sử dụng.'
                : action === 'deactivate' ? 'Đã chuyển sang Ngừng sử dụng; toàn bộ địa chỉ cũ được giữ nguyên.'
                    : action === 'reactivate' ? 'Đã kích hoạt lại loại địa chỉ.' : 'Đã cập nhật tên loại địa chỉ.', ...lists() });
        });
        app.get('/fixture/' + kind + '/addresses', async (_req, res, next) => {
            const addresses = [{ _id: id(21), loai_dia_chi: 'kho_cu', sdt_nguoi_nhan: '0901234567' },
                { _id: id(22), loai_dia_chi: 'kho_giao', sdt_nguoi_nhan: '0901234568' },
                { _id: id(23), sdt_nguoi_nhan: '0901234569' }, { _id: id(24), loai_dia_chi: 'khac' },
                { _id: id(25), loai_dia_chi: 'legacy_unknown' }];
            try { res.send(await ejs.renderFile(path.join(root, 'views', kind, 'partials', kind === 'khach-hang' ? '_tab-addresses.ejs' : '_tab-address.ejs'), {
                ...locals(kind), selectedCustomer: { _id: id(20) }, customerAddresses: addresses,
                selectedSupplier: { _id: id(20) }, supplierAddresses: addresses
            })); } catch (error) { next(error); }
        });
    }
    app.get('/api/address/:kind', (_req, res) => res.json({ success: true, items: [], data: [] }));
    app.use((error, _req, res, _next) => { console.error(error); res.status(500).send(error.message); });
    const server = app.listen(0, '127.0.0.1'); let browser;
    try {
        await once(server, 'listening');
        const baseUrl = 'http://127.0.0.1:' + server.address().port;
        const chrome = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
        browser = await puppeteer.launch({ headless: true, pipe: true,
            executablePath: process.env.PUPPETEER_EXECUTABLE_PATH || (fs.existsSync(chrome) ? chrome : undefined), args: ['--no-sandbox'] });
        const page = await browser.newPage(); page.setDefaultTimeout(5000); await page.setViewport({ width: 1440, height: 1000 });
        const errors = []; page.on('pageerror', error => errors.push(error.message));
        await page.evaluateOnNewDocument(() => {
            window.typeConfirmations = []; window.typeAlerts = [];
            window.confirm = message => { window.typeConfirmations.push(message); return true; };
            document.addEventListener('DOMContentLoaded', () => {
                window.KvDeleteConfirm.ask = async message => { window.typeConfirmations.push(message); return true; };
            });
            window.alert = message => window.typeAlerts.push(message);
        });
        async function load(kind, query = '') {
            await page.goto(baseUrl + '/' + kind + query, { waitUntil: 'networkidle0' });
            await page.evaluate(async kind => {
                const target = document.createElement('div'); target.id = 'fixtureAddressTabs'; document.body.append(target);
                target.innerHTML = await fetch('/fixture/' + kind + '/addresses').then(response => response.text());
            }, kind);
            await page.waitForSelector('[data-address-type-original="kho_cu"]');
        }
        async function openManager() {
            await page.click('#fixtureAddressTabs .js-open-address-type-modal');
            await page.waitForFunction(() => !document.querySelector('#addressTypeModalOverlay .address-type-list').hasAttribute('data-loading') && document.querySelectorAll('#addressTypeModalOverlay .address-type-row').length === window.__addressTypeManagement.length);
        }
        const row = number => '#addressTypeModalOverlay .address-type-row[data-id="' + id(number) + '"]';
        const existing = code => '#fixtureAddressTabs [data-address-type-original="' + code + '"]';
        for (const kind of ['khach-hang', 'nha-cung-cap']) {
            types = fixtureTypes(); requests.length = 0; finalAction = undefined;
            await load(kind); await openManager();
            assert.equal(await page.$eval(row(1), node => node.querySelectorAll('button').length), 0);
            assert.match(await page.$eval(row(4), node => node.textContent), /5 địa chỉ KH.*3 địa chỉ NCC/);
            assert.equal(await page.$eval(row(4) + ' [data-address-type-delete]', button => button.textContent), 'Ngừng sử dụng');
            assert.equal(await page.$(row(6) + ' [data-address-type-delete]'), null);
            assert.ok(await page.$(row(7) + ' [data-address-type-delete]'));
            assert.equal(await page.$eval(row(5) + ' [data-address-type-delete]', button => getComputedStyle(button).display !== 'none'), true,
                'Shared Header must preserve only the exact lifecycle POST delete control');
            assert.equal(await page.$('#addressTypeModalOverlay img'), null);
            assert.match(await page.$eval(row(8), node => node.textContent), /<\/script><img/);
            assert.equal(await page.$eval(existing('kho_cu'), select => select.value), 'kho_cu');
            assert.match(await page.$eval(existing('kho_cu'), select => select.selectedOptions[0].textContent), /Kho cũ.*Ngừng sử dụng/);
            assert.equal(await page.$eval(existing(''), select => select.value), '', 'Legacy unspecified type is preserved, not converted to Khác');
            assert.equal(await page.$eval(existing('legacy_unknown'), select => select.value), 'legacy_unknown');
            assert.equal(await page.$('#addressTypeModalOverlay [data-code="legacy_unknown"]'), null, 'Unknown legacy address values are retained without inventing catalog rows');
            assert.equal(await page.$eval('#fixtureAddressTabs .warehouse-add-row .js-address-type-select', select => Boolean(select.querySelector('option[value="kho_cu"]'))), false);
            await page.click(row(4) + ' [data-address-type-delete]');
            await page.waitForFunction(() => document.querySelector('#addressTypeFeedback').textContent.includes('Đã chuyển'));
            assert.match(await page.evaluate(() => window.typeConfirmations.at(-1)), /5 địa chỉ khách hàng.*3 địa chỉ nhà cung cấp.*giữ nguyên loại/);
            assert.equal(types.find(type => type.ma_loai === 'kho_giao').trang_thai, 'inactive');
            assert.equal(await page.$eval(existing('kho_giao'), select => select.value), 'kho_giao');
            assert.match(await page.$eval(existing('kho_giao'), select => select.selectedOptions[0].textContent), /Kho giao hàng.*Ngừng sử dụng/);
            assert.equal(await page.$eval('#fixtureAddressTabs .warehouse-add-row .js-address-type-select', select => Boolean(select.querySelector('option[value="kho_giao"]'))), false);
            assert.equal(await page.$eval(existing('kho_giao'), select => select.getAttribute('data-address-type-original')), 'kho_giao');
            assert.equal(await page.$eval(existing(''), select => select.value), '');
            await page.click(row(6) + ' [data-address-type-reactivate]');
            await page.waitForFunction(() => document.querySelector('#addressTypeFeedback').textContent.includes('kích hoạt'));
            assert.match(await page.evaluate(() => window.typeConfirmations.at(-1)), /Kích hoạt lại/);
            assert.equal(await page.$eval('#fixtureAddressTabs .warehouse-add-row .js-address-type-select', select => Boolean(select.querySelector('option[value="kho_cu"]'))), true);
            await page.click(row(5) + ' [data-address-type-delete]');
            await page.waitForFunction(() => !document.querySelector('#addressTypeModalOverlay .address-type-row[data-code="kho_phu"]'));
            assert.match(await page.evaluate(() => window.typeConfirmations.at(-1)), /Xóa vĩnh viễn.*không thể hoàn tác/);
            finalAction = 'deactivate';
            await page.click(row(7) + ' [data-address-type-delete]');
            await page.waitForFunction(() => document.querySelector('#addressTypeFeedback').textContent.includes('Đã chuyển'));
            assert.ok(types.find(type => type._id === id(7)), 'Final server result must override an earlier delete preview');
            assert.match(await page.$eval('#addressTypeFeedback', node => node.textContent), /Ngừng sử dụng/);
            finalAction = undefined;
            await page.click(row(7) + ' [data-address-type-delete]');
            await page.waitForFunction(() => !document.querySelector('#addressTypeModalOverlay .address-type-row[data-code="loai_bo"]'));
            await page.click(row(8) + ' [data-address-type-edit]');
            await page.$eval('#addressTypeNameInput', input => { input.value = 'Tên mới loại đã ngừng'; });
            await page.click('#addressTypeModalSubmit');
            await page.waitForFunction(() => document.querySelector('#addressTypeFeedback').textContent.includes('cập nhật tên'));
            assert.equal(types.find(type => type._id === id(8)).trang_thai, 'inactive');
            assert.deepEqual({ ...requests.find(request => request.path.endsWith('/' + id(8) + '/update')).body }, { ten_loai: 'Tên mới loại đã ngừng' });
            previewFails = true;
            const before = requests.filter(request => request.path.endsWith('/delete')).length;
            await page.click(row(2) + ' [data-address-type-delete]');
            await page.waitForFunction(() => document.querySelector('#addressTypeFeedback').textContent.includes('Chưa kiểm tra'));
            assert.equal(requests.filter(request => request.path.endsWith('/delete')).length, before);
            previewFails = false;
            await page.click('#addressTypeModalClose');
            await page.evaluate(async kind => {
                document.getElementById('fixtureAddressTabs').innerHTML = await fetch('/fixture/' + kind + '/addresses').then(response => response.text());
            }, kind);
            await page.waitForFunction(() => document.querySelector('[data-address-type-original="kho_giao"]').value === 'kho_giao');
            assert.match(await page.$eval(existing('kho_giao'), select => select.selectedOptions[0].textContent), /Kho giao hàng/);
            assert.equal(await page.$eval(existing('kho_cu'), select => select.value), 'kho_cu');
            assert.equal(await page.$eval(existing(''), select => select.value), '', 'Dynamic tab reload retains missing historical classification');
            assert.equal(await page.$eval(existing('legacy_unknown'), select => select.value), 'legacy_unknown');
        }
        await load('khach-hang'); await openManager();
        assert.equal(await page.$(row(4) + ' [data-address-type-delete]'), null, 'Changes from the supplier page are shared on the customer page');
        await page.click('#addressTypeModalClose');
        types.find(type => type._id === id(4)).trang_thai = 'active';
        await openManager();
        assert.ok(await page.$(row(4) + ' [data-address-type-delete]'), 'Opening management fetches changes made by another page after the initial render');
        await page.click('#addressTypeModalClose');
        for (const kind of ['khach-hang', 'nha-cung-cap']) {
            types = fixtureTypes(); types[0].trang_thai = 'inactive';
            await load(kind); await openManager();
            assert.equal(await page.$(row(1) + ' [data-address-type-delete]'), null);
            assert.equal(await page.$(row(1) + ' [data-address-type-edit]'), null);
            assert.ok(await page.$(row(1) + ' [data-address-type-reactivate]'));
            assert.equal(await page.$eval('#fixtureAddressTabs .warehouse-add-row .js-address-type-select', select => Boolean(select.querySelector('option[value="khac"]'))), false);
            assert.equal(await page.$eval(existing('khac'), select => select.value), 'khac');
            assert.match(await page.$eval(existing('khac'), select => select.selectedOptions[0].textContent), /Ngừng sử dụng/);
            await page.click(row(1) + ' [data-address-type-reactivate]');
            await page.waitForFunction(() => document.querySelector('#addressTypeFeedback').textContent.includes('kích hoạt'));
            assert.equal(await page.$eval('#fixtureAddressTabs .warehouse-add-row .js-address-type-select', select => Boolean(select.querySelector('option[value="khac"]'))), true);
        }
        await load('khach-hang', '?readonly=1'); await openManager();
        assert.equal(await page.$$eval('#addressTypeModalOverlay button[data-address-type-delete]', buttons => buttons.every(button => button.disabled)), true);
        assert.equal(await page.$eval('#addressTypeModalSubmit', button => button.disabled), true);
        assert.deepEqual(errors, []);
        console.log('PASS address type EJS/Chromium on both pages: shared counts/status/actions, fresh preview and confirmations, exact Header exception, historical inactive selection across dynamic tabs and mutations, active-only new choices, explicit reactivation, inactive rename, escaped seeds/labels and read-only controls; no DB.');
    } finally { if (browser) await browser.close(); await new Promise(resolve => server.close(resolve)); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
