const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const { spawn } = require('node:child_process');
const mongoose = require('mongoose');
const express = require('express');
const ejs = require('ejs');
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

// This suite owns its MongoDB instance; it never loads .env or application data.
async function main() {
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'manual-container-test-'));
  const probe = net.createServer();
  await new Promise(resolve => probe.listen(0, '127.0.0.1', resolve));
  const port = probe.address().port;
  await new Promise(resolve => probe.close(resolve));
  const child = spawn(process.env.MONGOD_BINARY || 'C:/Program Files/MongoDB/Server/8.2/bin/mongod.exe', [
    '--dbpath', temporary, '--bind_ip', '127.0.0.1', '--port', String(port), '--replSet', 'manualContainerTest',
    '--oplogSize', '128', '--logpath', path.join(temporary, 'mongo.log'), '--quiet'
  ], { windowsHide: true, stdio: 'ignore' });
  let childError, admin, server, browser, passed = 0;
  child.on('error', error => { childError = error; });
  try {
    admin = new mongoose.mongo.MongoClient(`mongodb://127.0.0.1:${port}/?directConnection=true`, { serverSelectionTimeoutMS: 15000 });
    await admin.connect();
    if (childError) throw childError;
    await admin.db('admin').command({ replSetInitiate: { _id: 'manualContainerTest', members: [{ _id: 0, host: '127.0.0.1:' + port }] } });
    while (!(await admin.db('admin').command({ hello: 1 })).isWritablePrimary) await sleep(100);
    const dbPath = require.resolve('../../models/db.model');
    require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: { mongoose } };
    mongoose.set('strictQuery', true);
    mongoose.plugin(require('../../services/warehouseWriteGuard.service').warehouseWriteGuardPlugin);
    const m = require('../../models/kiot.model');
    const list = require('../../services/vatChuaImportList.service');
    const vatRoutes = require('../../routes/vatChua');
    const storeRoutes = require('../../routes/cuaHang');
    const cashRoutes = require('../../routes/apiSoQuy');
    for (const listener of mongoose.connection.listeners('open')) if (listener.name === 'migrateBangLuongIndexesAndDefaults') mongoose.connection.removeListener('open', listener);
    await mongoose.connect(`mongodb://127.0.0.1:${port}/manual_container_test?replicaSet=manualContainerTest`);
    await Promise.all([m.NhapVatChua, m.XuatVatChua, m.VatChua, m.PhieuThuChi, m.SoQuy].map(Model => Model.init()));
    const store = await m.CuaHang.create({ ma_cua_hang: 'MANUAL_STORE', ten_cua_hang: 'Cửa hàng kiểm thử', trang_thai: 'active' });
    const otherStore = await m.CuaHang.create({ ma_cua_hang: 'OTHER_STORE', ten_cua_hang: 'Other store', trang_thai: 'active' });
    const supplier = await m.NhaCungCap.create({ cua_hang_id: store._id, ma_ncc: 'MANUAL_NCC', ten_ncc: 'Nhà cung cấp kiểm thử', trang_thai: 'active' });
    const inactiveSupplier = await m.NhaCungCap.create({ cua_hang_id: store._id, ma_ncc: 'OLD_NCC', ten_ncc: 'NCC ngừng hoạt động', trang_thai: 'active' });
    const otherSupplier = await m.NhaCungCap.create({ cua_hang_id: otherStore._id, ma_ncc: 'OTHER_NCC', ten_ncc: 'Other supplier', trang_thai: 'active' });
    const otherVc = await m.VatChua.create({ cua_hang_id: otherStore._id, ma_vat_chua: 'OTHER_VC', ten_vat_chua: 'Other crate', so_luong_ton: 0 });
    const vc = await m.VatChua.create({ cua_hang_id: store._id, ma_vat_chua: 'MANUAL_VC', ten_vat_chua: 'Két nhựa', so_luong_ton: 0 });
    const book = await m.SoQuy.create({ ten_so_quy: 'Tiền mặt kiểm thử', loai_so_quy: 'tien_mat', trang_thai: 'active' });
    const user = { _id: new mongoose.Types.ObjectId(), vai_tro: 'super_admin', trang_thai: 'active', cua_hang_id: store._id, ho_ten: 'Tester' };
    const app = express();
    app.set('views', path.resolve('views')); app.set('view engine', 'ejs');
    app.use(express.json()); app.use(express.urlencoded({ extended: false }));
    app.use(express.static(path.resolve('public')));
    app.use((req, res, next) => {
      req.user = user; req.session = { cua_hang_id: String(store._id) }; req.isAuthenticated = () => !req.query.anonymous;
      res.locals.currentStore = store; res.locals.availableStores = [store];
      next();
    });
    app.use('/vat-chua', vatRoutes);
    app.use('/cua-hang', storeRoutes);
    app.use('/api/so-quy', cashRoutes);
    app.use((error, req, res, next) => res.status(500).send(error.stack));
    server = await new Promise(resolve => { const handle = app.listen(0, '127.0.0.1', () => resolve(handle)); });
    const origin = 'http://127.0.0.1:' + server.address().port;
    const get = url => fetch(origin + url, { redirect: 'manual' });
    const post = (url, data) => fetch(origin + url, { method: 'POST', redirect: 'manual', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify(data) });
    const test = async (name, work) => {
      try { await work(); passed++; console.log('PASS ' + name); }
      catch (error) {
        if (browser) {
          const [tab] = await browser.pages();
          const active = (await browser.pages()).at(-1) || tab;
          console.error('BROWSER STATE', await active.evaluate(() => ({ url: location.href,
            errors: [...document.querySelectorAll('.vc-form-error')].map(el => el.textContent).filter(Boolean),
            invalid: [...document.querySelectorAll(':invalid')].map(el => ({ id: el.id, value: el.value, message: el.validationMessage })),
            edit: [...document.querySelectorAll('#vcImportEditForm input, #vcImportEditForm select')].map(el => ({ id: el.id, value: el.value, disabled: el.disabled })) })));
          fs.mkdirSync(path.resolve('.tmp/manual-import-ui'), { recursive: true });
          await active.screenshot({ path: path.resolve('.tmp/manual-import-ui/failure.png'), fullPage: true });
        }
        throw error;
      }
    };
    const payload = { nha_cung_cap_id: String(supplier._id), vat_chua_id: String(vc._id), so_luong: 5, gia_von: 100, payment_v2: '1' };
    let doc;
    await test('create through existing POST route increases stock and debt once; redirects to new list', async () => {
      const response = await post('/vat-chua/nhap', payload);
      assert.equal(response.status, 302); assert.equal(response.headers.get('location'), '/vat-chua/nhap?success=imported');
      assert.equal(await m.NhapVatChua.countDocuments(), 1);
      doc = await m.NhapVatChua.findOne();
      assert.equal(doc.source_type, 'manual');
      assert.equal((await m.VatChua.findById(vc._id)).so_luong_ton, 5);
      assert.equal((await m.NhaCungCap.findById(supplier._id)).tong_no, 500);
    });
    await test('payment and editing reuse stock delta and accounting without duplicate documents', async () => {
      const paid = await post('/vat-chua/nhap/' + doc._id + '/pay', { chi_tiet_thanh_toan: { tien_mat: 100, so_quy_tien_mat_id: String(book._id) } });
      assert.equal(paid.status, 200); assert.equal((await paid.json()).data.remaining_amount, 400);
      for (let i = 0; i < 2; i++) {
        const edited = await post('/vat-chua/nhap/' + doc._id + '/edit', { ...payload, so_luong: 7 });
        assert.equal(edited.status, 200, await edited.text());
      }
      assert.equal(await m.NhapVatChua.countDocuments(), 1);
      assert.equal((await m.VatChua.findById(vc._id)).so_luong_ton, 7);
      assert.equal((await m.NhaCungCap.findById(supplier._id)).tong_no, 600);
      assert.equal(await m.PhieuThuChi.countDocuments(), 1);
      const overpay = await post('/vat-chua/nhap/' + doc._id + '/pay', { chi_tiet_thanh_toan: { tien_mat: 601, so_quy_tien_mat_id: String(book._id) } });
      assert.equal(overpay.status, 400);
      assert.equal(await m.PhieuThuChi.countDocuments(), 1);
    });
    await test('supplier returns reduce stock and list debt consistently with existing edit/pay service', async () => {
      const response = await post('/vat-chua/nhap/' + doc._id + '/return', { vat_chua_id: String(vc._id), so_luong: 1, gia_tra: 100, payment_v2: '1' });
      assert.equal(response.status, 200, await response.text());
      assert.equal((await m.VatChua.findById(vc._id)).so_luong_ton, 6);
      const result = await list.loadManualImportList(store._id);
      assert.equal(result.items[0].paid_amount, 100); assert.equal(result.items[0].returned_amount, 100); assert.equal(result.items[0].remaining_amount, 500);
      const responseEdit = await get('/vat-chua/nhap/' + doc._id + '/edit');
      assert.equal((await responseEdit.json()).data.remaining_amount, result.items[0].remaining_amount);
      const detail = await (await get('/vat-chua/api/document/nhap/' + doc._id)).text();
      assert(detail.includes('data-vc-import-edit')); assert(detail.includes('data-vc-import-pay')); assert(detail.includes('data-vc-import-return'));
    });
    const base = { loai_nhap: 'mua_moi', source_type: 'manual', doi_tuong_type: 'nha_cung_cap', doi_tuong_id: supplier._id,
      doi_tuong_ten: supplier.ten_ncc, cua_hang_id: store._id, items: [{ vat_chua_id: vc._id, ten_vat_chua: 'Két nhựa', so_luong: 1, gia_von: 100, thanh_tien: 100 }], tong_tien: 100, tong_so_luong: 1 };
    const historical = await m.NhapVatChua.create({ ...base, ma_nhap_vat_chua: 'CANCELLED', trang_thai: 'cancelled' });
    await test('cancelled history is visible, owes zero, blocks edits/payments; disabled trash remains disabled', async () => {
      const result = await list.loadManualImportList(store._id, { status: 'cancelled' });
      assert.equal(result.items.length, 1); assert.equal(result.items[0].remaining_amount, 0);
      const detail = await (await get('/vat-chua/api/document/nhap/' + historical._id)).text();
      assert(!detail.includes('data-vc-import-edit')); assert(!detail.includes('data-vc-import-pay'));
      assert.equal((await post('/vat-chua/nhap/' + historical._id + '/edit', payload)).status, 400);
      assert.equal((await post('/vat-chua/nhap/' + historical._id + '/pay', {})).status, 400);
      for (const action of ['preview', 'move']) assert.equal((await post('/vat-chua/nhap/trash/' + action, { ids: [String(doc._id)] })).status, 410);
      assert.equal((await m.VatChua.findById(vc._id)).so_luong_ton, 6);
    });
    const excluded = [];
    for (const [name, override] of [
      ['PURCHASE', { source_type: 'phieu_nhap' }], ['RETURN', { source_type: 'tra_hang_ban', loai_nhap: 'khach_tra_lai' }],
      ['STOCKTAKE', { loai_nhap: 'dieu_chinh_tang', doi_tuong_type: 'none' }],
      ['INDEPENDENT', { source_type: 'independent_return', loai_nhap: 'khach_tra_lai' }],
      ['OTHER', { loai_nhap: 'khac' }], ['DELETED', { deleted_at: new Date() }],
      ['INACTIVE', { trang_thai_du_lieu: 'inactive' }], ['OTHER_STORE', { cua_hang_id: otherStore._id, doi_tuong_id: otherSupplier._id, items: [{ vat_chua_id: otherVc._id, so_luong: 1 }] }]
    ]) excluded.push(await m.NhapVatChua.create({ ...base, ma_nhap_vat_chua: name, ...override }));
    await test('strict manual purchase boundary excludes other operations, stores and deleted data; deep links are scoped', async () => {
      const result = await list.loadManualImportList(store._id);
      assert.equal(result.pagination.total, 2);
      for (const other of excluded) assert(!result.items.some(item => String(item._id) === String(other._id)));
      const html = await (await get('/vat-chua/nhap?nhap_vat_chua=' + excluded[0]._id)).text();
      assert(html.includes('"openImportDocumentId":""'));
      assert.equal((await get('/vat-chua/nhap?anonymous=1')).status, 302);
    });
    for (let i = 0; i < 13; i++) await m.NhapVatChua.create({ ...base, ma_nhap_vat_chua: 'FILTER_' + String(i).padStart(2, '0'),
      doi_tuong_id: inactiveSupplier._id, created_at: new Date('2026-11-15T05:00:00Z') });
    await test('literal search, supplier/status/date filters, empty results and pagination boundaries', async () => {
      const result = await list.loadManualImportList(store._id, { keyword: 'FILTER_', supplier: String(inactiveSupplier._id), created: 'custom', createdFrom: '2026-11-15', createdTo: '2026-11-15', status: 'active', page: 999 });
      assert.equal(result.pagination.total, 13); assert.equal(result.pagination.page, 2); assert.equal(result.items.length, 3);
      assert(result.supplierFilterOptions.some(row => String(row._id) === String(inactiveSupplier._id)));
      assert.equal((await list.loadManualImportList(store._id, { keyword: '.*' })).pagination.total, 0);
      assert.equal((await list.loadManualImportList(store._id, { keyword: 'NO_MATCH', page: -5 })).pagination.page, 1);
      const normalized = list.normalizeImportFilter({ createdFrom: '2026-02-30', supplier: 'invalid', status: '$ne', payment: 'invalid' });
      assert.equal(normalized.createdFrom, ''); assert.equal(normalized.supplier, ''); assert.equal(normalized.status, 'all');
      const today = list.buildManualImportQuery(store._id, list.normalizeImportFilter({ created: 'today' }), new Date('2026-12-01T00:01:00+07:00'));
      assert.equal(today.created_at.$gte.toISOString(), '2026-11-30T17:00:00.000Z');
      const seven = list.buildManualImportQuery(store._id, list.normalizeImportFilter({ created: '7days' }), new Date('2026-12-01T00:01:00+07:00'));
      assert.equal(seven.created_at.$gte.toISOString(), '2026-11-24T17:00:00.000Z');
    });
    await test('allocated shared receipts, cancelled payments and returns produce correct payment filtering before paging', async () => {
      const targets = await m.NhapVatChua.find({ ma_nhap_vat_chua: /^FILTER_/ }).sort({ ma_nhap_vat_chua: 1 });
      await m.PhieuThuChi.create({ ma_phieu: 'ALLOCATED', loai_phieu: 'chi', loai_thu_chi: 'Chi Nhập vật chứa', gia_tri: 1000,
        so_quy_id: book._id, cua_hang_id: store._id, nhap_vat_chua_id: targets[0]._id,
        allocations: [{ nhap_vat_chua_id: targets[0]._id, so_tien: 100 }, { nhap_vat_chua_id: targets[1]._id, so_tien: 40 }] });
      const paid = await list.loadManualImportList(store._id, { keyword: 'FILTER_', payment: 'paid' });
      assert.equal(paid.pagination.total, 1); assert.equal(paid.items[0].paid_amount, 100);
      const partial = await list.loadManualImportList(store._id, { keyword: 'FILTER_', payment: 'partial' });
      assert.equal(partial.pagination.total, 1); assert.equal(partial.items[0].paid_amount, 40);
      assert.equal((await list.loadManualImportList(store._id, { keyword: 'FILTER_', payment: 'unpaid' })).pagination.total, 11);
      assert.equal((await list.loadManualImportList(store._id, { keyword: 'FILTER_', payment: 'debt', page: 2 })).items.length, 2);
      await m.PhieuThuChi.updateOne({ ma_phieu: 'ALLOCATED' }, { $set: { trang_thai: 'cancelled' } });
      assert.equal((await list.loadManualImportList(store._id, { keyword: 'FILTER_', payment: 'paid' })).pagination.total, 0);
    });
    await m.NhaCungCap.updateOne({ _id: inactiveSupplier._id }, { $set: { trang_thai: 'inactive' } });
    assert((await list.loadManualImportList(store._id)).supplierFilterOptions.some(row => String(row._id) === String(inactiveSupplier._id) && row.trang_thai === 'inactive'));
    await test('all touched EJS templates and extracted JavaScript compile', async () => {
      for (const filename of ['views/vat-chua/index.ejs', 'views/vat-chua/nhap.ejs', 'views/vat-chua/_import-form.ejs', 'views/vat-chua/_document-modals.ejs', 'views/vat-chua/_document-modal.ejs', 'views/partials/header.ejs']) ejs.compile(fs.readFileSync(filename, 'utf8'), { filename: path.resolve(filename) });
      new (require('node:vm').Script)(fs.readFileSync('public/javascripts/vat-chua.js', 'utf8'));
    });
    browser = await require('puppeteer').launch({ headless: true });
    const page = await browser.newPage(), pageErrors = [];
    page.on('pageerror', error => pageErrors.push(error.message));
    await test('browser list, checkboxes, dates, forms, details and old catalog all work', async () => {
      await page.goto(origin + '/vat-chua/nhap?keyword=FILTER_&page=2');
      assert.equal(await page.$$eval('#manualImportTable thead th', rows => rows.length), 10);
      assert.equal(await page.$$eval('.import-checkbox', rows => rows.length), 3);
      await page.click('#selectAllImports');
      assert.equal(await page.$$eval('.import-checkbox:checked', rows => rows.length), 3);
      await page.select('#importCreatedFilter', 'custom');
      assert(await page.$eval('#importCustomDateRange', el => getComputedStyle(el).display !== 'none'));
      await page.click('#openImportVatChuaModal');
      await page.waitForSelector('#importVatChuaModalOverlay.is-visible');
      await page.click('#importVatChuaModalCancel');
      await page.click('[data-vc-doc-open]');
      await page.waitForSelector('#vcDocumentModalBody [data-vc-import-edit]');
      await page.click('#vcDocumentModalBody [data-vc-import-edit]');
      await page.waitForSelector('#vcImportEditModalOverlay.is-visible');
      await page.click('#vcImportEditModalCancel');
      await page.click('#vcDocumentModalBody [data-vc-import-pay]');
      await page.waitForSelector('#vcImportPaymentModalOverlay.is-visible');
      await page.click('#vcImportPaymentModalCancel');
      await page.goto(origin + '/vat-chua');
      assert.equal(await page.$('#openImportVatChuaModal'), null);
      assert(await page.$('#openAddVatChuaModal')); assert(await page.$('#openVatChuaStocktakeModal'));
      assert.equal(await page.$$eval('.nav-mega-item[href="/vat-chua/nhap"]', nodes => nodes.length), 1);
      await page.click('[data-vc-id] .table-code-link');
      await page.waitForSelector('[data-vat-chua-id]');
      assert.equal((await get('/vat-chua?mode=nhap')).headers.get('location'), '/vat-chua/nhap?mode=nhap');
      assert.deepEqual(pageErrors, []);
    });
    await test('browser creates once, edits and pays through shared forms, keeping the import list and filters', async () => {
      await page.goto(origin + '/vat-chua/nhap');
      await page.click('#openImportVatChuaModal');
      await page.select('#vatChuaImportForm [name="nha_cung_cap_id"]', String(supplier._id));
      await page.select('#importVatChuaSelect', String(vc._id));
      await page.type('#importSoLuongInput', '3');
      await page.type('#importGiaVonInput', '200');
      const beforeCount = await m.NhapVatChua.countDocuments();
      const beforeStock = (await m.VatChua.findById(vc._id)).so_luong_ton;
      await Promise.all([page.waitForNavigation(), page.click('[type="submit"][form="vatChuaImportForm"]')]);
      assert(new URL(page.url()).pathname === '/vat-chua/nhap');
      assert.equal(await m.NhapVatChua.countDocuments(), beforeCount + 1);
      assert.equal((await m.VatChua.findById(vc._id)).so_luong_ton, beforeStock + 3);
      const browserDoc = await m.NhapVatChua.findOne({ cua_hang_id: store._id, tong_tien: 600 });
      await page.goto(origin + '/vat-chua/nhap?keyword=' + browserDoc.ma_nhap_vat_chua + '&payment=debt');
      await page.click('[data-vc-doc-open]');
      await page.waitForSelector('[data-vc-import-edit]');
      await page.click('[data-vc-import-edit]');
      await page.waitForSelector('#vcImportEditModalOverlay.is-visible');
      await page.$eval('#editNhapVatChuaQty', el => { el.value = '4'; el.dispatchEvent(new Event('input', { bubbles: true })); });
      await Promise.all([page.waitForNavigation(), page.click('#vcImportEditModalSave')]);
      assert.equal(new URL(page.url()).searchParams.get('keyword'), browserDoc.ma_nhap_vat_chua);
      assert.equal(new URL(page.url()).searchParams.get('payment'), 'debt');
      assert.equal(new URL(page.url()).searchParams.get('success'), 'import_updated');
      assert.equal((await m.VatChua.findById(vc._id)).so_luong_ton, beforeStock + 4);
      await page.waitForSelector('[data-vc-import-pay]');
      await page.click('[data-vc-import-pay]');
      await page.waitForSelector('#vcImportPaymentModalOverlay.is-visible');
      await page.$eval('#payNhapVatChuaCash', el => { el.value = '50'; el.dispatchEvent(new Event('input', { bubbles: true })); });
      await page.select('#payNhapVatChuaCashBook', String(book._id));
      await Promise.all([page.waitForNavigation(), page.click('#vcImportPaymentModalSave')]);
      assert.equal(new URL(page.url()).searchParams.get('success'), 'import_paid');
      assert.equal(new URL(page.url()).searchParams.get('keyword'), browserDoc.ma_nhap_vat_chua);
      assert.equal(new URL(page.url()).searchParams.get('payment'), 'debt');
      assert.equal((await m.VatChua.findById(vc._id)).so_luong_ton, beforeStock + 4);
      assert.deepEqual(pageErrors, []);
    });
    await test('desktop/tablet/mobile match Store typography, controls, layout and table styles', async () => {
      const measure = async url => {
        await page.goto(origin + url);
        return page.evaluate(() => {
          const css = (selector, props) => {
            const el = document.querySelector(selector), s = getComputedStyle(el);
            return Object.fromEntries(props.map(prop => [prop, s[prop]]));
          };
          return {
            title: css('.kv-page-title', ['fontFamily', 'fontSize', 'fontWeight', 'color']),
            search: css('.store-search input', ['height', 'fontSize', 'borderRadius', 'padding']),
            button: css('.store-toolbar .btn-primary', ['height', 'fontSize', 'fontWeight', 'borderRadius']),
            filter: css('.store-filter-panel', ['width', 'padding', 'borderRadius', 'backgroundColor']),
            layout: css('.store-layout', ['gridTemplateColumns', 'gap']),
            table: css('.store-table th', ['fontSize', 'fontWeight', 'padding', 'backgroundColor', 'borderBottom']),
            // Natural row height depends on content (Store includes an address line).
            row: css('.store-table tbody td', ['padding', 'fontSize', 'lineHeight']),
            overflow: document.documentElement.scrollWidth > window.innerWidth
          };
        });
      };
      for (const width of [1440, 1024, 390]) {
        await page.setViewport({ width, height: 900 });
        const reference = await measure('/cua-hang');
        const actual = await measure('/vat-chua/nhap');
        fs.mkdirSync(path.resolve('.tmp/manual-import-ui'), { recursive: true });
        await page.screenshot({ path: path.resolve('.tmp/manual-import-ui/' + width + '.png'), fullPage: true });
        assert.deepEqual(actual, reference, 'Store UI mismatch at ' + width + 'px');
        assert.equal(actual.overflow, false);
      }
    });
    await test('read-only list/filter/detail requests never change stock, slips, cashbook or supplier debt', async () => {
      const snapshot = async () => JSON.stringify({ stock: (await m.VatChua.findById(vc._id)).so_luong_ton,
        debt: (await m.NhaCungCap.findById(supplier._id)).tong_no, imports: await m.NhapVatChua.countDocuments(),
        exports: await m.XuatVatChua.countDocuments(), payments: await m.PhieuThuChi.countDocuments() });
      const before = await snapshot();
      for (const url of ['/vat-chua/nhap', '/vat-chua/nhap?payment=debt&page=2', '/vat-chua/nhap?status=cancelled', '/vat-chua/api/document/nhap/' + doc._id]) assert.equal((await get(url)).status, 200);
      assert.equal(await snapshot(), before);
    });
    console.log(`RESULT: ${passed} integration checks passed. Isolated temporary replica set only.`);
  } finally {
    if (browser) await browser.close();
    if (server) await new Promise(resolve => server.close(resolve));
    if (admin) await admin.close().catch(() => {});
    await mongoose.disconnect();
    if (child.exitCode === null && !childError) { child.kill(); await Promise.race([new Promise(resolve => child.once('exit', resolve)), sleep(5000)]); }
    const resolved = path.resolve(temporary);
    if (path.dirname(resolved) !== path.resolve(os.tmpdir()) || !path.basename(resolved).startsWith('manual-container-test-')) throw new Error('Unsafe cleanup path.');
    fs.rmSync(resolved, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
