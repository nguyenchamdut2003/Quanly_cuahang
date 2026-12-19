const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const mongoose = require('mongoose');
const { once } = require('node:events');
const express = require('express');
const ejs = require('ejs');
const puppeteer = require('puppeteer');

// Only isolated models and local fixture routes are loaded. No application startup,
// database model module, environment variables or production data are accessed.
const root = path.resolve(__dirname, '../..');
const id = n => String(n).padStart(24, '0');
const ids = { store: id(1), otherStore: id(2), customer: id(3), customer2: id(4), partner: id(5), partner2: id(6), vehicle: id(7), vehicle2: id(8), otherVehicle: id(9), inactiveVehicle: id(10), inactivePartner: id(11) };
const idOf = value => String(value?._id || value || '');
const clone = value => JSON.parse(JSON.stringify(value));

function matches(row, filter) {
    return Object.entries(filter).every(([key, expected]) => {
        if (key === '$or') return expected.some(part => matches(row, part));
        if (key === '$and') return expected.every(part => matches(row, part));
        const value = key.split('.').reduce((result, part) => result?.[part], row);
        if (expected && typeof expected === 'object' && !(expected instanceof RegExp)) {
            return Object.entries(expected).every(([operator, operand]) => {
                if (operator === '$in') return operand.some(item => idOf(item) === idOf(value));
                if (operator === '$nin') return !operand.some(item => idOf(item) === idOf(value));
                if (operator === '$ne') return idOf(value) !== idOf(operand);
                if (operator === '$exists') return (value !== undefined) === operand;
                throw new Error('Unexpected fixture query operator: ' + operator);
            });
        }
        return expected == null ? value == null : idOf(value) === idOf(expected);
    });
}

function optionsFixture() {
    const state = {
        customers: [
            { _id: ids.customer, cua_hang_id: ids.store, ma_khach_hang: 'KH0001', ten_khach_hang: 'Khách fixture', trang_thai: 'active' },
            { _id: ids.customer2, cua_hang_id: ids.otherStore, ma_khach_hang: 'KH0002', ten_khach_hang: 'Khách ngoài cửa hàng', trang_thai: 'active' }
        ],
        partners: [
            { _id: ids.partner, cua_hang_id: ids.store, ma_doi_tac: 'DTGH0001', ten_doi_tac: 'Nhà xe fixture', trang_thai: 'active' },
            { _id: ids.partner2, ma_doi_tac: 'DTGH0002', ten_doi_tac: 'Nhà xe dùng chung', trang_thai: 'active' },
            { _id: ids.inactivePartner, cua_hang_id: ids.store, ma_doi_tac: 'DTGH0003', ten_doi_tac: 'Nhà xe dừng', trang_thai: 'inactive' },
            { _id: id(12), cua_hang_id: ids.otherStore, ma_doi_tac: 'DTGH0004', ten_doi_tac: 'Nhà xe ngoài cửa hàng', trang_thai: 'active' }
        ],
        vehicles: [
            { _id: ids.vehicle, doi_tac_giao_hang_id: ids.partner, ma_xe: 'XE0001', bien_so_xe: '51C-12345', tai_xe_ten: 'Tài xế A', trang_thai: 'active' },
            { _id: ids.vehicle2, doi_tac_giao_hang_id: ids.partner, ma_xe: 'XE0002', bien_so_xe: '51C-23456', tai_xe_ten: 'Tài xế B', trang_thai: 'active' },
            { _id: ids.otherVehicle, doi_tac_giao_hang_id: ids.partner2, ma_xe: 'XE0003', bien_so_xe: '51C-34567', tai_xe_ten: 'Tài xế C', trang_thai: 'active' },
            { _id: ids.inactiveVehicle, doi_tac_giao_hang_id: ids.partner, ma_xe: 'XE0004', bien_so_xe: '51C-45678', trang_thai: 'inactive' },
            { _id: id(13), doi_tac_giao_hang_id: ids.inactivePartner, ma_xe: 'XE0005', bien_so_xe: '51C-56789', trang_thai: 'active' },
            { _id: id(14), doi_tac_giao_hang_id: id(12), ma_xe: 'XE0006', bien_so_xe: '51C-67890', trang_thai: 'active' }
        ],
        links: [{ khach_hang_id: ids.customer, doi_tac_giao_hang_id: ids.partner, xe_ids: [ids.vehicle], trang_thai: 'active' }]
    };
    const reads = [];
    const chain = value => ({ select() { return this; }, sort() { return this; }, setOptions() { return this; },
        populate() { return this; }, async lean() { return clone(value); } });
    const models = {
        KhachHang: { findOne(filter) { reads.push(['customer', filter]); return chain(state.customers.find(row => matches(row, filter)) || null); } },
        DoiTacGiaoHang: { find(filter) { reads.push(['partner', filter]); return chain(state.partners.filter(row => matches(row, filter))); } },
        XeVanChuyen: { find(filter) { reads.push(['vehicle', filter]); return chain(state.vehicles.filter(row => matches(row, filter))); } },
        KhachHangNhaXe: { find(filter) { reads.push(['link', filter]); return chain(state.links.filter(row => matches(row, filter))); } },
        VanDon: { aggregate() { throw new Error('Carrier choices must not query delivery statistics'); } }
    };
    const module = { exports: {} };
    const filename = path.join(root, 'controllers/khachhangcontroller/services/vehicles.service.js');
    vm.runInNewContext(fs.readFileSync(filename, 'utf8'), { module, console, Map, Set,
        require(name) {
            if (name === 'mongoose') return mongoose;
            if (name === '../../../models/kiot.model') return models;
            throw new Error('Unexpected application dependency: ' + name);
        }
    }, { filename });
    return { state, reads, load(extra = {}) {
        assert.equal(typeof module.exports.loadCustomerVehicleOptions, 'function');
        return module.exports.loadCustomerVehicleOptions({ customerId: ids.customer, req: { user: { cua_hang_id: ids.store } }, ...extra });
    } };
}

test('carrier options include only active scoped carriers/vehicles and exclude assigned vehicles', async () => {
    const f = optionsFixture();
    const options = await f.load();
    assert.equal(idOf(options.customer._id), ids.customer);
    assert.deepEqual(Array.from(options.partners, partner => idOf(partner._id)).sort(), [ids.partner, ids.partner2].sort());
    assert.deepEqual(Array.from(options.partners.find(row => idOf(row._id) === ids.partner).vehicles, row => idOf(row._id)), [ids.vehicle2]);
    assert.equal(options.partners.find(row => idOf(row._id) === ids.partner2).vehicles[0].ma_xe, 'XE0003');
    assert(!JSON.stringify(options).includes('XE0004'));
    assert(!JSON.stringify(options).includes('XE0005'));
    assert(!JSON.stringify(options).includes('XE0006'));
    assert(f.reads.some(([name]) => name === 'partner'));
});

test('legacy default assignments, inactive links and empty fleets are handled without mutations', async () => {
    const f = optionsFixture();
    f.state.links[0].xe_ids = [];
    f.state.links[0].xe_mac_dinh_id = ids.vehicle2;
    let options = await f.load();
    assert.deepEqual(Array.from(options.partners.find(row => idOf(row._id) === ids.partner).vehicles, row => idOf(row._id)), [ids.vehicle]);
    f.state.links[0].trang_thai = 'inactive';
    options = await f.load();
    assert.equal(options.partners.find(row => idOf(row._id) === ids.partner).vehicles.length, 2);
    f.state.vehicles.forEach(vehicle => { vehicle.trang_thai = 'inactive'; });
    options = await f.load();
    assert(options.partners.every(partner => !partner.vehicles.length), 'No stopped vehicle may be offered');
});

test('customer/store validation rejects invalid, inactive and foreign customer contexts', async () => {
    const f = optionsFixture();
    for (const customerId of ['bad-id', id(99), ids.customer2]) {
        const result = await f.load({ customerId }).catch(error => error);
        assert(result == null || result instanceof Error || result.status >= 400, 'Unavailable customer must not expose carrier choices');
    }
    f.state.customers[0].trang_thai = 'inactive';
    const inactive = await f.load().catch(error => error);
    assert(inactive == null || inactive instanceof Error || inactive.status >= 400);
    f.state.customers[0].trang_thai = 'active';
    await assert.rejects(f.load({ req: {} }), error => error.status === 400 || error.statusCode === 400);
    delete f.state.customers[0].cua_hang_id;
    assert.equal(idOf((await f.load()).customer._id), ids.customer, 'Shared customers may select current-store carriers');
});

test('customer carrier modal opens from a lazy tab, saves the selected vehicle and handles failures', { skip: process.env.CUSTOMER_CARRIER_BROWSER !== '1', timeout: 60000 }, async () => {
    const f = optionsFixture();
    const assignments = [];
    const pageErrors = [];
    let failSave = false;
    let failOptions = false;
    let failRefresh = false;
    let emptyOptions = false;
    const customerVehicles = [];
    const app = express();
    app.use(express.json());
    app.use(express.static(path.join(root, 'public')));
    async function tab(customerId) {
        return ejs.renderFile(path.join(root, 'views/khach-hang/partials/_tab-vehicles.ejs'), {
            selectedCustomer: { _id: customerId, ten_khach_hang: customerId === ids.customer ? 'Khách fixture A' : 'Khách fixture B', ma_khach_hang: 'KH0001', trang_thai: 'active' },
            customerVehicles: customerVehicles.filter(row => row.customerId === customerId)
        });
    }
    app.get('/khach-hang', async (req, res, next) => {
        try {
            const modal = await ejs.renderFile(path.join(root, 'views/khach-hang/partials/_carrier-modal.ejs'), {});
            const styles = ['style', 'responsive', 'global-loading', 'typography', 'form-standard', 'toggle-switch', 'pages/khach-hang', 'list-layout', 'ui-store-standard']
                .map(name => '<link rel="stylesheet" href="/stylesheets/' + name + '.css">').join('');
            res.send('<!doctype html><html lang="vi"><head><meta charset="UTF-8">' + styles + '</head>'
                + '<body class="kv-store-list-ui kv-app-typography admin-body kv-ui-standard kv-customer-page"><button id="loadCustomer">Mở danh sách xe</button><button id="loadCustomer2">Khách khác</button>'
                + '<section class="customer-detail-pane is-active" data-tab-pane="vehicles" data-customer-lazy-tab="vehicles" data-lazy-url="/khach-hang/api/' + ids.customer + '/vehicles"></section>' + modal
                + '<script>for(const [button,customer] of [["loadCustomer","' + ids.customer + '"],["loadCustomer2","' + ids.customer2 + '"]])document.getElementById(button).onclick=async()=>{const pane=document.querySelector("[data-tab-pane=vehicles]");pane.dataset.lazyUrl="/khach-hang/api/"+customer+"/vehicles";pane.innerHTML=await(await fetch(pane.dataset.lazyUrl)).text();};</script>'
                + '<script src="/javascripts/customer-vehicles.js"></script></body></html>');
        } catch (error) { next(error); }
    });
    app.get('/khach-hang/api/:id/vehicles', async (req, res, next) => {
        if (failRefresh) return res.status(500).send('Fixture refresh failure');
        try { res.send(await tab(req.params.id)); } catch (error) { next(error); }
    });
    app.get('/khach-hang/api/:id/vehicle-options', async (req, res) => {
        if (failOptions) return res.status(500).json({ success: false, message: 'Lỗi tải danh sách fixture' });
        const data = await f.load();
        data.customer._id = req.params.id;
        data.customer.ten_khach_hang = req.params.id === ids.customer ? 'Khách fixture A' : 'Khách fixture B';
        if (emptyOptions) data.partners = [];
        return res.json({ success: true, data });
    });
    app.post('/doi-tac-giao-hang/:id/vehicles/customers/save', (req, res) => {
        if (failSave) return res.status(500).json({ success: false, message: 'Lỗi lưu fixture' });
        assignments.push({ partner: req.params.id, ...req.body });
        const customerId = req.body.customers[0].khach_hang_id;
        const vehicle = f.state.vehicles.find(row => row._id === req.body.xe_id);
        const partner = f.state.partners.find(row => row._id === req.params.id);
        customerVehicles.push({ customerId, partner_id: partner._id, ma_doi_tac: partner.ma_doi_tac, ten_doi_tac: partner.ten_doi_tac,
            xe_id: vehicle._id, ma_xe: vehicle.ma_xe, tai_xe_ten: vehicle.tai_xe_ten, bien_so_xe: vehicle.bien_so_xe,
            da_giao: 0, dang_giao: 0, uu_tien: req.body.customers[0].uu_tien, can_set_priority: true });
        res.json({ success: true });
    });
    const server = app.listen(0, '127.0.0.1');
    let browser;
    try {
        await once(server, 'listening');
        browser = await puppeteer.launch({ headless: true });
        const page = await browser.newPage();
        page.setDefaultTimeout(7000);
        await page.setViewport({ width: 1440, height: 1000 });
        page.on('pageerror', error => pageErrors.push(error.message));
        await page.setRequestInterception(true);
        page.on('request', request => request.url().startsWith('http://127.0.0.1:') ? request.continue() : request.abort());
        await page.goto('http://127.0.0.1:' + server.address().port + '/khach-hang', { waitUntil: 'networkidle0' });
        await page.click('#loadCustomer');
        await page.waitForSelector('[data-open-customer-carrier]');
        const url = page.url();
        const open = async () => {
            await page.click('[data-open-customer-carrier]');
            await page.waitForSelector('#customerCarrierModal.is-visible', { visible: true });
            await page.waitForFunction(() => !document.querySelector('#customerCarrierPartner').disabled);
        };
        const close = async () => {
            await page.click('[data-customer-carrier-close]');
            await page.waitForFunction(() => !document.querySelector('#customerCarrierModal').classList.contains('is-visible'));
        };
        await open();
        assert.equal(page.url(), url);
        assert.equal(await page.$$eval('#customerCarrierModal', rows => rows.length), 1);
        assert.equal(await page.$eval('#customerCarrierRetry', node => getComputedStyle(node).display), 'none', 'Retry is hidden after a successful options load');
        await page.keyboard.press('Escape');
        await page.mouse.click(5, 5);
        assert(await page.$('#customerCarrierModal.is-visible'), 'Backdrop and Escape must not dismiss the modal');
        await page.$eval('#customerCarrierModal [data-customer-carrier-close]', node => node.focus());
        await page.keyboard.down('Shift'); await page.keyboard.press('Tab'); await page.keyboard.up('Shift');
        assert.equal(await page.$eval('#customerCarrierModal', node => node.contains(document.activeElement)), true, 'Keyboard focus remains inside the modal');
        await page.select('#customerCarrierPartner', ids.partner);
        assert.equal(await page.$$eval('#customerCarrierVehicle option[value]', rows => rows.filter(row => row.value).length), 1);
        await page.select('#customerCarrierVehicle', ids.vehicle2);
        await page.click('#customerCarrierPriority');
        await page.select('#customerCarrierPartner', ids.partner2);
        assert.equal(await page.$eval('#customerCarrierVehicle', node => node.value), '', 'Changing carrier must clear the previous vehicle');
        await page.select('#customerCarrierVehicle', ids.otherVehicle);
        assert.equal(await page.$eval('#customerCarrierPriority', node => node.checked), false, 'Changing the carrier/vehicle resets priority');
        await page.click('#customerCarrierPriority');
        if (process.env.CAPTURE_CUSTOMER_CARRIER_UI === '1') {
            await page.waitForFunction(() => getComputedStyle(document.querySelector('#customerCarrierModal')).opacity === '1');
            await page.$eval('#customerCarrierModal', async node => Promise.all(node.getAnimations({ subtree: true }).map(animation => animation.finished.catch(() => {}))));
            fs.mkdirSync(path.join(root, 'scripts/local-tests'), { recursive: true });
            await page.screenshot({ path: path.join(root, 'scripts/local-tests/customer-carrier-modal.png'), fullPage: true });
        }
        failSave = true;
        await page.click('#customerCarrierSubmit');
        await page.waitForFunction(() => document.querySelector('#customerCarrierError').textContent.includes('Lỗi lưu fixture'));
        assert.equal(assignments.length, 0);
        assert.equal(await page.$eval('#customerCarrierSubmit', node => node.disabled), false);
        assert.equal(await page.$eval('#customerCarrierVehicle', node => node.value), ids.otherVehicle);
        failSave = false;
        await page.click('#customerCarrierSubmit');
        await page.waitForFunction(() => !document.querySelector('#customerCarrierModal').classList.contains('is-visible'));
        assert.equal(assignments.length, 1);
        assert.deepEqual(assignments[0], { partner: ids.partner2, action: 'assign', xe_id: ids.otherVehicle, customers: [{ khach_hang_id: ids.customer, uu_tien: true }] });
        await page.waitForFunction(() => document.querySelector('[data-customer-vehicle-row]')?.textContent.includes('XE0003'));
        assert.equal(page.url(), url, 'Saving must refresh only the vehicle tab');
        assert.equal(await page.$eval('body', node => node.style.overflow), '');
        await page.click('#loadCustomer2');
        await page.waitForFunction(customerId => document.querySelector('[data-open-customer-carrier]').dataset.customerId === customerId, {}, ids.customer2);
        await open();
        await page.select('#customerCarrierPartner', ids.partner);
        await page.select('#customerCarrierVehicle', ids.vehicle2);
        failRefresh = true;
        await page.click('#customerCarrierSubmit');
        await page.waitForFunction(() => document.querySelector('#customerCarrierError').textContent.includes('Đã thêm nhà xe'));
        assert.equal(assignments.length, 2);
        assert.equal(await page.$eval('#customerCarrierSubmit', node => node.disabled), true, 'A saved assignment must not be posted twice after a refresh error');
        failRefresh = false;
        await page.click('#customerCarrierRetry');
        await page.waitForFunction(() => !document.querySelector('#customerCarrierModal').classList.contains('is-visible'));
        assert.equal(assignments.length, 2, 'Retry after save retries only the HTML refresh');
        assert.equal(assignments[1].customers[0].khach_hang_id, ids.customer2);
        assert.equal(assignments[1].customers[0].uu_tien, false, 'Priority must reset for the next customer');
        await open();
        await close();
        assert.equal(await page.$eval('[data-open-customer-carrier]', node => document.activeElement === node), true, 'Closing restores focus to the triggering button');
        emptyOptions = true;
        await page.click('[data-open-customer-carrier]');
        await page.waitForSelector('#customerCarrierModal.is-visible', { visible: true });
        await page.waitForFunction(() => {
            const empty = document.querySelector('#customerCarrierEmpty');
            return empty && !empty.hidden && /chưa|không|hết/i.test(empty.textContent);
        });
        assert.equal(await page.$eval('#customerCarrierSubmit', node => node.disabled), true);
        await close();
        emptyOptions = false; failOptions = true;
        await page.click('[data-open-customer-carrier]');
        await page.waitForFunction(() => document.querySelector('#customerCarrierError').textContent.includes('Lỗi tải danh sách fixture'));
        assert.equal(await page.$eval('#customerCarrierSubmit', node => node.disabled), true);
        await close();
        assert.deepEqual(pageErrors, []);
    } finally {
        if (browser) await browser.close();
        await new Promise(resolve => server.close(resolve));
    }
});
