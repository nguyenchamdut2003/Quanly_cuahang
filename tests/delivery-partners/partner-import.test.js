const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { root, ids, headers, fixture, workbookBuffer, ExcelJS } = require('./partner-import.fixture');

const good = (code = '', name = 'Nhà xe Hiệp Phát') => [code, name, '0901234567', 'nhaxe@example.com', '12 Nguyễn Huệ', 'Bến Nghé', 'Hồ Chí Minh', 'Giao buổi sáng', 'Đang hoạt động'];

test('partner template is a real nine-column XLSX with text-safe codes and phones and no database access', async () => {
    const f = fixture();
    const template = await f.service().buildImportTemplateWorkbook();
    const bytes = Buffer.from(await template.xlsx.writeBuffer());
    assert.equal(bytes.subarray(0, 2).toString(), 'PK');
    const restored = new ExcelJS.Workbook();
    await restored.xlsx.load(bytes);
    const sheet = restored.getWorksheet('DoiTacGiaoHang');
    assert(sheet);
    assert.deepEqual(sheet.getRow(1).values.slice(1), headers);
    assert.equal(sheet.columnCount, 9);
    assert.equal(sheet.getColumn(1).numFmt, '@');
    assert.equal(sheet.getColumn(3).numFmt, '@');
    assert.equal(f.reads.length, 0);
    assert.equal(f.started, 0);
    assert.equal(f.mutations, 0);
});

test('Excel roundtrip preserves phone leading zero, Vietnamese data, address, inactive/default status, and blank rows', async () => {
    const f = fixture();
    const row = good('CUSTOM-A');
    row[8] = 'Ngừng hoạt động';
    const rows = await f.service().parsePartnerImportBuffer(await workbookBuffer([row, [], ['', 'Nhà xe B', '0012345']]));
    assert.equal(rows.length, 2);
    assert.equal(rows[0].rowNumber, 2);
    assert.equal(rows[1].rowNumber, 4);
    assert.equal(rows[0].data.sdt, '0901234567');
    assert.equal(rows[1].data.sdt, '0012345');
    assert.equal(rows[0].data.ten_doi_tac, 'Nhà xe Hiệp Phát');
    assert.equal(rows[0].data.trang_thai, 'inactive');
    assert.equal(rows[1].data.trang_thai, 'active');
    assert.match(rows[0].data.dia_chi_day_du, /12 Nguyễn Huệ/);
    assert.match(rows[0].data.dia_chi_day_du, /Bến Nghé/);
    assert.match(rows[0].data.dia_chi_day_du, /Hồ Chí Minh/);
});

test('header matching tolerates case and spacing but retains Vietnamese accents and column order', async () => {
    const f = fixture();
    const variant = headers.map(header => '  ' + header.toUpperCase().replaceAll(' ', '  ') + '  ');
    assert.equal((await f.service().parsePartnerImportBuffer(await workbookBuffer([good()], variant))).length, 1);
    const bad = headers.slice(); bad[1] = 'Ten doi tac';
    await assert.rejects(f.service().parsePartnerImportBuffer(await workbookBuffer([good()], bad)));
    const swapped = headers.slice(); [swapped[0], swapped[1]] = [swapped[1], swapped[0]];
    await assert.rejects(f.service().parsePartnerImportBuffer(await workbookBuffer([good()], swapped)));
    assert.equal(f.mutations, 0);
});

test('two valid rows are created atomically, blank codes generated globally, explicit codes reserved, and store stamped', async () => {
    const existing = [{ ma_doi_tac: 'DTGH0042', ten_doi_tac: 'Nhà xe ngoài cửa hàng', cua_hang_id: ids.otherStore }];
    const f = fixture(existing);
    const result = await f.service().importPartnersFromBuffer(await workbookBuffer([good(''), good('DTGH0043', 'Nhà xe B')]), { storeId: ids.store });
    assert.equal(result.insertedPartners, 2);
    assert.equal(f.partners.length, 3);
    const added = f.partners.slice(1);
    assert.equal(new Set(added.map(row => row.ma_doi_tac)).size, 2);
    assert(added.some(row => row.ma_doi_tac === 'DTGH0043'));
    assert(added.some(row => /^DTGH\d+$/.test(row.ma_doi_tac) && Number(row.ma_doi_tac.slice(4)) >= 44));
    assert(added.every(row => String(row.cua_hang_id) === ids.store));
    assert.equal(f.started, 1);
    assert.equal(f.ended, 1);
});

test('duplicate codes in a workbook or any store are rejected before all counter or partner writes', async () => {
    for (const [existing, rows] of [
        [[], [good('DUP'), good('DUP')]],
        [[{ ma_doi_tac: 'FOREIGN', cua_hang_id: ids.otherStore }], [good(''), good('FOREIGN')]]
    ]) {
        const f = fixture(existing);
        await assert.rejects(f.service().importPartnersFromBuffer(await workbookBuffer(rows), { storeId: ids.store }), /trùng|tồn tại/i);
        assert.equal(f.mutations, 0);
        assert.equal(f.partners.length, existing.length);
        assert.equal(f.ended, f.started);
    }
});

test('malformed XLSX, missing headers, empty workbook, missing name, numeric phone, invalid email/status and formulas reject without writes', async () => {
    const scenarios = [
        Buffer.from('not an Excel workbook'),
        await workbookBuffer([], ['Wrong header']),
        await workbookBuffer([]),
        await workbookBuffer([good('OK'), good('BAD', '')]),
        await workbookBuffer([['', 'Nhà xe số điện thoại số', 901234567]]),
        await workbookBuffer([['', 'Nhà xe email sai', '0901234567', 'invalid email']]),
        await workbookBuffer([['', 'Nhà xe trạng thái sai', '', '', '', '', '', '', 'unknown']]),
        await workbookBuffer([['', { formula: '1+1', result: 'Nhà xe giả' }]])
    ];
    for (const bytes of scenarios) {
        const f = fixture();
        await assert.rejects(f.service().importPartnersFromBuffer(bytes, { storeId: ids.store }));
        assert.equal(f.mutations, 0);
        assert.equal(f.partners.length, 0);
        assert.equal(f.ended, f.started);
    }
    const formulaHeaders = headers.slice();
    formulaHeaders[0] = { formula: '"Mã đối tác"', result: 'Mã đối tác' };
    await assert.rejects(fixture().service().parsePartnerImportBuffer(await workbookBuffer([good()], formulaHeaders)));
});

test('a failure writing the second partner rolls back the first partner and counter and closes the session', async () => {
    const initial = [{ ma_doi_tac: 'DTGH0005', cua_hang_id: ids.otherStore }];
    const f = fixture(initial, { failCreateAt: 2 });
    await assert.rejects(f.service().importPartnersFromBuffer(await workbookBuffer([good(), good('', 'Nhà xe B')]), { storeId: ids.store }), /Simulated partner write failure/);
    assert.deepEqual(f.partners, initial);
    assert.deepEqual(f.counters, {});
    assert.equal(f.writes.length, 1, 'Fixture must exercise a partial batch before failing');
    assert.equal(f.ended, 1);
});

test('invalid store scope rejects before database mutation', async () => {
    const f = fixture();
    await assert.rejects(f.service().importPartnersFromBuffer(await workbookBuffer([good()]), { storeId: 'invalid-store-id' }));
    assert.equal(f.mutations, 0);
});

test('a transaction retry does not keep stale reserved codes or duplicate the batch', async () => {
    const f = fixture([], { retryTransaction: true });
    const result = await f.service().importPartnersFromBuffer(await workbookBuffer([good(), good('', 'Nhà xe B')]), { storeId: ids.store });
    assert.equal(result.insertedPartners, 2);
    assert.deepEqual(f.partners.map(row => row.ma_doi_tac), ['DTGH0001', 'DTGH0002']);
    assert.equal(f.ended, 1);
});

test('unsupported transactions do not fall back to non-atomic writes and still close their session', async () => {
    const f = fixture([], { unsupportedTransaction: true });
    await assert.rejects(f.service().importPartnersFromBuffer(await workbookBuffer([good()]), { storeId: ids.store }));
    assert.equal(f.partners.length, 0);
    assert.equal(f.mutations, 0);
    assert.equal(f.ended, 1);
});

test('import controller handles missing/wrong files, returns accented row errors, and redirects a successful batch with its count', async () => {
    const f = fixture();
    const controller = f.load('controllers/dotacgiaohangcontroller/import.controller.js');
    async function invoke(file) {
        const res = { redirect(location) { this.location = location; return this; } };
        await controller.importExcel({ file, user: { cua_hang_id: ids.store } }, res);
        return new URL(res.location, 'http://fixture.local');
    }
    assert.equal((await invoke()).searchParams.get('error'), 'import_missing_file');
    assert.equal((await invoke({ originalname: 'nhaxe.csv', buffer: Buffer.from('not xlsx') })).searchParams.get('error'), 'import_invalid_file_type');
    const invalid = await invoke({ originalname: 'nhaxe.xlsx', buffer: await workbookBuffer([good('', '')]) });
    assert.match(invalid.searchParams.get('error'), /Dòng 2.*tên|Dòng 2.*Tên/);
    assert.equal(f.mutations, 0);
    const result = await invoke({ originalname: 'nhaxe.XLSX', buffer: await workbookBuffer([good(), good('', 'Nhà xe B')]) });
    assert.equal(result.pathname, '/doi-tac-giao-hang');
    assert.equal(result.searchParams.get('success'), 'imported');
    assert.equal(result.searchParams.get('imported'), '2');
    assert.equal(result.searchParams.get('import_label'), 'đối tác giao hàng');
    assert.equal(f.partners.length, 2);
});

test('import routes protect both endpoints and configure memory upload limit and accented upload errors', async () => {
    const registrations = [], multerOptions = [], uploadErrors = [];
    const auth = function authentication() {};
    const handlers = new Proxy({}, { get(_target, key) { return function handler() { return key; }; } });
    const fakeRouter = { use(...args) { registrations.push(['use', ...args]); }, get(...args) { registrations.push(['get', ...args]); }, post(...args) { registrations.push(['post', ...args]); } };
    function fakeMulter(options) {
        multerOptions.push(options);
        return { single(field) { assert.equal(field, 'file'); return (_req, _res, next) => next(uploadErrors.shift()); } };
    }
    fakeMulter.memoryStorage = () => ({ type: 'memory' });
    const filename = path.join(root, 'routes/doitacgiaohang/doitacgiaohang.js');
    const module = { exports: {} };
    vm.runInNewContext(fs.readFileSync(filename, 'utf8'), { module, exports: module.exports,
        require(name) {
            if (name === 'express') return { Router: () => fakeRouter };
            if (name === 'multer') return fakeMulter;
            if (name.includes('auth.middleware')) return { isAuthenticated: auth };
            if (name.includes('controller')) return handlers;
            throw new Error('Unexpected route dependency: ' + name);
        }, console, Buffer }, { filename });
    assert.equal(registrations[0][0], 'use');
    assert.equal(registrations[0][1], auth);
    assert(registrations.some(([method, route]) => method === 'get' && route === '/import/template.xlsx'));
    const upload = registrations.find(([method, route]) => method === 'post' && route === '/import');
    assert(upload);
    assert.equal(multerOptions[0].storage.type, 'memory');
    assert.equal(multerOptions[0].limits.fileSize, 5 * 1024 * 1024);
    for (const error of [Object.assign(new Error('file too large'), { code: 'LIMIT_FILE_SIZE' }), new Error('broken upload')]) {
        uploadErrors.push(error);
        const res = { redirect(location) { this.location = location; } };
        let nextCalled = false;
        await upload[2]({}, res, () => { nextCalled = true; });
        assert.equal(nextCalled, false);
        const message = new URL(res.location, 'http://fixture.local').searchParams.get('error');
        assert.match(message, /[àáạảãăâèéẹẻẽêìíịỉĩòóọỏõôơùúụủũưỳýỵỷỹđ]/i);
        if (error.code === 'LIMIT_FILE_SIZE') assert.match(message, /5\s*MB/i);
    }
});

// Browser checks are opt-in; they render the real EJS/CSS in an isolated server.
// They never start app.js or touch application models/data.
test('browser: import menu, template download, file selection, feedback, and invalid-file guards', { skip: process.env.PARTNER_IMPORT_BROWSER !== '1', timeout: 60000 }, async t => {
    const express = require('express');
    const multer = require('multer');
    const ejs = require('ejs');
    const puppeteer = require('puppeteer');
    const os = require('node:os');
    const { once } = require('node:events');
    const f = fixture();
    const app = express();
    const received = [];
    const uploads = multer({ storage: multer.memoryStorage() });
    app.use(express.static(path.join(root, 'public')));
    app.get('/doi-tac-giao-hang', async (req, res, next) => {
        try { res.send(await ejs.renderFile(path.join(root, 'views/don-hang/doi-tac-giao-hang.ejs'), {
            partners: [], vehicles: [], shipmentMap: {}, flash: req.query, user: null,
            activeMenu: 'don-hang', refLink: '/doi-tac-giao-hang'
        })); } catch (error) { next(error); }
    });
    app.get('/doi-tac-giao-hang/import/template.xlsx', async (_req, res) => {
        res.set('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
        res.attachment('mau-nhap-doi-tac-giao-hang.xlsx');
        await (await f.service().buildImportTemplateWorkbook()).xlsx.write(res); res.end();
    });
    app.post('/doi-tac-giao-hang/import', uploads.single('file'), (req, res) => {
        received.push(req.file);
        res.redirect('/doi-tac-giao-hang?success=imported&imported=2&import_label=' + encodeURIComponent('đối tác giao hàng'));
    });
    const server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'partner-import-fixture-'));
    t.after(() => server.close());
    const url = 'http://127.0.0.1:' + server.address().port;
    const browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox', '--disable-setuid-sandbox'] });
    t.after(() => browser.close());
    const page = await browser.newPage();
    const errors = [], dialogs = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('dialog', async dialog => { dialogs.push(dialog.message()); await dialog.accept(); });
    await page.setRequestInterception(true);
    page.on('request', request => request.url().startsWith(url) || request.url().startsWith('data:') ? request.continue() : request.abort());
    await page.goto(url + '/doi-tac-giao-hang', { waitUntil: 'networkidle0' });
    await page.click('#partnerImportToggle');
    assert.equal(await page.$eval('#partnerImportToggle', el => el.getAttribute('aria-expanded')), 'true');
    assert(await page.$eval('#partnerImportMenu', el => getComputedStyle(el).display !== 'none'));
    const templateHref = await page.$eval('#partnerImportMenu a', el => el.getAttribute('href'));
    const download = await fetch(url + templateHref);
    assert.match(download.headers.get('content-disposition'), /\.xlsx/);
    const downloadedWorkbook = new ExcelJS.Workbook();
    await downloadedWorkbook.xlsx.load(Buffer.from(await download.arrayBuffer()));
    assert.deepEqual(downloadedWorkbook.getWorksheet('DoiTacGiaoHang').getRow(1).values.slice(1), headers);
    await page.keyboard.press('Escape');
    assert.equal(await page.$eval('#partnerImportToggle', el => el.getAttribute('aria-expanded')), 'false');
    await page.click('#partnerImportToggle');
    await page.click('h1');
    assert.equal(await page.$eval('#partnerImportToggle', el => el.getAttribute('aria-expanded')), 'false');
    const valid = path.join(tmp, 'nhaxe.xlsx');
    const invalid = path.join(tmp, 'nhaxe.txt');
    const oversize = path.join(tmp, 'nhaxe-large.xlsx');
    fs.writeFileSync(valid, await workbookBuffer([good(), good('', 'Nhà xe B')]));
    fs.writeFileSync(invalid, 'invalid');
    fs.writeFileSync(oversize, Buffer.alloc(5 * 1024 * 1024 + 1));
    t.after(() => { for (const file of [valid, invalid, oversize]) fs.rmSync(file, { force: true }); fs.rmdirSync(tmp); });
    await (await page.$('#partnerImportFile')).uploadFile(invalid);
    await page.waitForFunction(() => document.querySelector('#partnerImportFile').value === '');
    assert.equal(received.length, 0);
    await (await page.$('#partnerImportFile')).uploadFile(oversize);
    await page.waitForFunction(() => document.querySelector('#partnerImportFile').value === '');
    assert.equal(received.length, 0);
    assert.equal(dialogs.length, 2);
    await page.click('#partnerImportToggle');
    const [chooser] = await Promise.all([page.waitForFileChooser(), page.click('#partnerImportPickBtn')]);
    await Promise.all([page.waitForNavigation({ waitUntil: 'networkidle0' }), chooser.accept([valid])]);
    assert.equal(received.length, 1);
    assert.equal(received[0].originalname, 'nhaxe.xlsx');
    assert.match(await page.$eval('body', el => el.textContent), /Đã thêm 2 đối tác giao hàng từ file Excel/);
    assert.deepEqual(errors, []);
});
