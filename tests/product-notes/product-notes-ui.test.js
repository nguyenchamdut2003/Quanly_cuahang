const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { once } = require('node:events');
const express = require('express');
const ejs = require('ejs');
const puppeteer = require('puppeteer');

// Actual product templates, inline-detail JavaScript and existing styles.
// The HTTP adapter below is memory-only; backend persistence has a separate
// controller test. No application bootstrap, model, environment or DB is read.
const root = path.resolve(__dirname, '../..');
const id = number => String(number).padStart(24, '0');
const canonical = value => { const text = String(value == null ? '' : value); return text.trim() ? text : ''; };
const legacy = value => canonical(value).replace(/&amp;/gi, '&').replace(/&lt;/gi, '<').replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"').replace(/&#39;/gi, "'").replace(/&#65;/g, 'A').replace(/&#x42;/gi, 'B');
const state = { failSave: false, posts: [], mainPosts: [], products: new Map() };
function product(number, notes = {}) {
    return { _id: id(number), ma_hang: 'HH' + number, ten_hang: 'Hàng thử ' + number,
        trang_thai: 'active', quan_ly_theo_lo: false, ban_truc_tiep: true,
        gia_von: 12500, gia_co_dinh: 18000,
        lifecycle: { action: 'deactivate', message: 'Đã có lịch sử, giữ nguyên dữ liệu.', reasons: [] },
        mo_ta: '', ghi_chu_dat_hang: '', ...notes };
}
state.products.set(id(1), product(1, { mo_ta: 'Mô tả ban đầu', ghi_chu_dat_hang: 'Ghi chú ban đầu' }));
state.products.set(id(2), product(2));
const base = { activeMenu: 'hang-hoa', user: { vai_tro: 'admin', trang_thai: 'active', ho_ten: 'Fixture Admin' },
    flash: {}, formMode: '', groups: [], units: [], suppliers: [], bangGiaList: [], filter: {}, filterQueryString: '', pagination: null,
    canManageProductLifecycle: true, formatDate: () => '', refLink: (_type, item) => item.ma_hang };
const itemForView = productId => {
    const saved = state.products.get(productId);
    return { ...saved, mo_ta: legacy(saved.mo_ta), ghi_chu_dat_hang: legacy(saved.ghi_chu_dat_hang) };
};
async function renderDetail(productId) {
    return ejs.renderFile(path.join(root, 'views/hang-hoa/_detail-panel.ejs'), { ...base, item: itemForView(productId) });
}
async function main() {
    const app = express(); app.use(express.json()); app.use(express.urlencoded({ extended: false }));
    app.use(express.static(path.join(root, 'public')));
    app.get('/fixture', async (req, res, next) => {
        try {
            const ids = req.query.both ? [id(1), id(2)] : [String(req.query.id || id(1))];
            const panels = await Promise.all(ids.map(renderDetail));
            res.send('<!doctype html><html><head><meta charset="UTF-8">' +
                ['/stylesheets/style.css', '/stylesheets/typography.css', '/stylesheets/form-standard.css', '/stylesheets/pages/hang-hoa.css']
                    .map(url => '<link rel="stylesheet" href="' + url + '">').join('') +
                '</head><body class="admin-body kv-ui-standard kv-product-page"><main id="detailMount">' + panels.join('') +
                '</main><script src="/js/kv-inline-detail.js"></script><script>document.querySelectorAll(".product-detail").forEach(function(panel){window.kvInlineBindDetailTabs(panel)});</script></body></html>');
        } catch (error) { next(error); }
    });
    app.get('/hang-hoa', async (req, res, next) => {
        try { res.send(await ejs.renderFile(path.join(root, 'views/hang-hoa/index.ejs'), { ...base, products: [itemForView(id(1))] })); }
        catch (error) { next(error); }
    });
    app.get('/hang-hoa/api/:id/detail', async (req, res, next) => {
        try { res.send(await renderDetail(req.params.id)); } catch (error) { next(error); }
    });
    app.get('/hang-hoa/api/table-metrics', (_req, res) => res.json({ success: true, metrics: {} }));
    app.get('/hang-hoa/api/filter-options', (_req, res) => res.json({ success: true, groups: [], units: [], suppliers: [] }));
    app.post('/hang-hoa/api/:id/mo-ta-ghi-chu', (req, res) => {
        state.posts.push({ id: req.params.id, body: { ...req.body } });
        if (state.failSave) return res.status(503).json({ success: false, message: 'Không thể lưu ghi chú. Vui lòng thử lại.' });
        const saved = state.products.get(req.params.id);
        saved.mo_ta = canonical(req.body.mo_ta); saved.ghi_chu_dat_hang = canonical(req.body.ghi_chu_dat_hang);
        res.json({ success: true, data: { mo_ta: legacy(saved.mo_ta), ghi_chu_dat_hang: legacy(saved.ghi_chu_dat_hang) } });
    });
    app.post('/hang-hoa/:id/update', (req, res) => { state.mainPosts.push({ id: req.params.id, body: { ...req.body } }); res.sendStatus(204); });
    app.use((error, _req, res, _next) => { console.error(error); res.status(500).send(error.message); });
    const server = app.listen(0, '127.0.0.1'); let browser, checks = 0;
    try {
        await once(server, 'listening'); const baseUrl = 'http://127.0.0.1:' + server.address().port;
        const chrome = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
        browser = await puppeteer.launch({ headless: true, pipe: true,
            executablePath: process.env.PUPPETEER_EXECUTABLE_PATH || (fs.existsSync(chrome) ? chrome : undefined), args: ['--no-sandbox'] });
        const page = await browser.newPage(); await page.setViewport({ width: 1280, height: 960 }); page.setDefaultTimeout(5000);
        const errors = []; page.on('pageerror', error => errors.push(error.message));
        const panel = number => '.product-detail[data-product-id="' + id(number) + '"]';
        const selector = (number, part) => panel(number) + ' ' + part;
        const goto = async query => { await page.goto(baseUrl + '/fixture' + (query || ''), { waitUntil: 'networkidle0' }); await page.click(selector(1, '[data-tab-target="product-note"]')); };
        const values = async number => page.$$eval(selector(number, '[data-product-note-input]'), inputs => Object.fromEntries(inputs.map(input => [input.getAttribute('data-product-note-input'), input.value])));
        const view = (number, name) => page.$eval(selector(number, '[data-note-view="' + name + '"]'), node => { const text = node.querySelector('.product-note-text'); return text ? text.textContent : ''; });
        async function open(number = 1) { await page.click(selector(number, '[data-product-note-edit]')); await page.waitForSelector(selector(number, '[data-product-note-modal]'), { visible: true }); }
        async function close(number = 1) { await page.click(selector(number, '[data-product-note-modal] .product-note-modal-footer [data-product-note-close]')); await page.waitForSelector(selector(number, '[data-product-note-modal]'), { hidden: true }); }
        async function setInputs(number, description, note) {
            await page.$eval(selector(number, '[data-product-note-input="mo_ta"]'), (input, value) => { input.value = value; }, description);
            await page.$eval(selector(number, '[data-product-note-input="ghi_chu_dat_hang"]'), (input, value) => { input.value = value; }, note);
        }
        async function save(number = 1) {
            await Promise.all([page.waitForResponse(response => response.url().includes('/' + id(number) + '/mo-ta-ghi-chu') && response.request().method() === 'POST'),
                page.click(selector(number, '[data-product-note-save]'))]);
            if (!state.failSave) await page.waitForSelector(selector(number, '[data-product-note-modal]'), { hidden: true });
        }
        async function verify(name, work) { await work(); checks++; console.log('PASS ' + name); }
        await verify('server-rendered one-line note has no EJS indentation or phantom newline when opening the editor', async () => {
            await goto(); assert.equal(await view(1, 'mo_ta'), 'Mô tả ban đầu');
            await open(); assert.deepEqual(await values(1), { mo_ta: 'Mô tả ban đầu', ghi_chu_dat_hang: 'Ghi chú ban đầu' }); await close();
        });
        const multiline = '  Dòng có thụt đầu  \n\n\tDòng thứ hai  \n  ';
        const note = 'Giao buổi sáng\n  Giữ hai dấu cách cuối  ';
        await verify('save/reopen retains meaningful leading spaces, internal blank lines, tabs and trailing spaces exactly', async () => {
            await open(); await setInputs(1, multiline, note); await save();
            assert.equal(state.posts.at(-1).body.mo_ta, multiline); assert.equal(state.posts.at(-1).body.ghi_chu_dat_hang, note);
            assert.equal(await view(1, 'mo_ta'), multiline); assert.equal(await view(1, 'ghi_chu_dat_hang'), note);
            await open(); assert.deepEqual(await values(1), { mo_ta: multiline, ghi_chu_dat_hang: note }); await close();
        });
        await verify('page reload and dynamic replacement of the real detail partial preserve the saved raw text', async () => {
            await page.reload({ waitUntil: 'networkidle0' }); await page.click(selector(1, '[data-tab-target="product-note"]'));
            assert.equal(await view(1, 'mo_ta'), multiline);
            await page.evaluate(async productId => {
                const response = await fetch('/hang-hoa/api/' + productId + '/detail');
                document.getElementById('detailMount').innerHTML = await response.text();
                window.kvInlineBindDetailTabs(document.querySelector('.product-detail'));
            }, id(1));
            await page.click(selector(1, '[data-tab-target="product-note"]')); await open(); assert.equal((await values(1)).mo_ta, multiline); await close();
        });
        await verify('normal product edit uses a multiline standard textarea and serializes existing description without truncation', async () => {
            await page.goto(baseUrl + '/hang-hoa', { waitUntil: 'networkidle0' });
            await page.click('tr[data-kv-detail-id="' + id(1) + '"] .kv-detail-code-link'); await page.waitForSelector(panel(1));
            await page.click(selector(1, '.btn-edit-product'));
            await page.waitForFunction(() => document.getElementById('addProductModalOverlay').classList.contains('is-visible'));
            const formData = await page.$eval('#productCreateForm', form => {
                const input = form.querySelector('[name="mo_ta"]'); return { tag: input.tagName, className: input.className, value: input.value, submitted: new FormData(form).get('mo_ta') };
            });
            assert.equal(formData.tag, 'TEXTAREA'); assert.match(formData.className, /kv-form-control/);
            assert.equal(formData.value, multiline); assert.equal(formData.submitted, multiline);
        });
        await verify('same-panel inline save and clear update normal edit/copy snapshots without reloading or resurrecting old notes', async () => {
            for (const [description, orderingNote] of [[multiline + '\nNội dung mới nhất  ', note + '\nGhi chú mới nhất  '], ['', '']]) {
                for (const button of ['.btn-copy-product', '.btn-edit-product']) {
                    // Exercise each action from an independent real panel. No
                    // reload occurs between saving the inline note and opening
                    // that action, which is the stale-snapshot regression.
                    await page.goto(baseUrl + '/hang-hoa', { waitUntil: 'networkidle0' });
                    await page.click('tr[data-kv-detail-id="' + id(1) + '"] .kv-detail-code-link'); await page.waitForSelector(panel(1));
                    await page.click(selector(1, '[data-tab-target="product-note"]')); await open(); await setInputs(1, description, orderingNote); await save();
                    const snapshots = await page.$$eval(selector(1, '[data-product]'), buttons => buttons.map(node => JSON.parse(node.getAttribute('data-product'))));
                    assert.ok(snapshots.length >= 2);
                    for (const snapshot of snapshots) {
                        assert.equal(snapshot.mo_ta, description); assert.equal(snapshot.ghi_chu_dat_hang, orderingNote);
                        assert.equal(snapshot.ma_hang, 'HH1'); assert.equal(snapshot.gia_von, 12500);
                    }
                    await page.click(selector(1, '[data-tab-target="product-info"]'));
                    await page.click(selector(1, button));
                    try { await page.waitForFunction(() => document.getElementById('addProductModalOverlay').classList.contains('is-visible')); }
                    catch (error) {
                        const details = await page.$eval(selector(1, button), node => {
                            const rect = node.getBoundingClientRect();
                            const hit = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
                            return { button: node.className, disabled: node.disabled, display: getComputedStyle(node).display,
                                rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height }, hit: hit && hit.outerHTML.slice(0, 300),
                                modal: document.getElementById('addProductModalOverlay').className };
                        });
                        error.message += ' UI details: ' + JSON.stringify({ details, errors }); throw error;
                    }
                    assert.equal(await page.$eval('#productCreateForm [name="mo_ta"]', input => input.value), description);
                    assert.equal(await page.$eval('#productCreateForm', form => new FormData(form).get('mo_ta')), description);
                }
            }
        });
        await verify('clear both fields saves empty strings and leaves compact empty cards after reload and reopening', async () => {
            await goto(); await open(); await setInputs(1, '', ''); await save();
            assert.equal(state.products.get(id(1)).mo_ta, ''); assert.equal(state.products.get(id(1)).ghi_chu_dat_hang, '');
            const heights = await page.$$eval(selector(1, '.product-note-card-body'), nodes => nodes.map(node => node.getBoundingClientRect().height));
            assert.ok(heights.every(height => height > 0 && height <= 70), 'Empty note body must fit a placeholder line and normal padding: ' + heights.join(', '));
            assert.equal(await page.$(selector(1, '.product-note-text')), null);
            await page.reload({ waitUntil: 'networkidle0' }); await page.click(selector(1, '[data-tab-target="product-note"]')); await open();
            assert.deepEqual(await values(1), { mo_ta: '', ghi_chu_dat_hang: '' }); await close();
        });
        await verify('whitespace-only legacy and newly entered notes remain canonically empty without accumulated blank lines', async () => {
            state.products.get(id(1)).mo_ta = ' \n\t\u00a0  '; state.products.get(id(1)).ghi_chu_dat_hang = '\n  \n';
            await goto(); assert.equal(await view(1, 'mo_ta'), ''); await open(); assert.equal((await values(1)).mo_ta, '');
            await setInputs(1, '\t \n  \u00a0', ' \n\t'); await save();
            assert.equal(state.products.get(id(1)).mo_ta, ''); assert.equal(state.products.get(id(1)).ghi_chu_dat_hang, '');
            await open(); assert.deepEqual(await values(1), { mo_ta: '', ghi_chu_dat_hang: '' }); await save();
            assert.equal(state.posts.at(-1).body.mo_ta, '');
        });
        await verify('HTML-like descriptions remain literal escaped text in live rendering and server-rendered reload', async () => {
            const malicious = '  <img src=x onerror="window.__noteInjected=1">\n</div><script>window.__noteInjected=1</script>  ';
            await open(); await setInputs(1, malicious, 'A & B "giữ nguyên"'); await save();
            assert.equal(await view(1, 'mo_ta'), malicious); assert.equal(await page.$(selector(1, '[data-note-view] img')), null);
            assert.equal(await page.evaluate(() => window.__noteInjected), undefined);
            await page.reload({ waitUntil: 'networkidle0' }); await page.click(selector(1, '[data-tab-target="product-note"]'));
            assert.equal(await view(1, 'mo_ta'), malicious); assert.equal(await page.evaluate(() => window.__noteInjected), undefined);
        });
        await verify('legacy entity decoding remains compatible and does not create HTML elements or template whitespace', async () => {
            state.products.get(id(1)).mo_ta = '  &lt;b&gt;Cũ&lt;/b&gt; &amp; &#65; &#x42;  ';
            await goto(); assert.equal(await view(1, 'mo_ta'), '  <b>Cũ</b> & A B  ');
            assert.equal(await page.$(selector(1, '[data-note-view="mo_ta"] b')), null);
            await open(); assert.equal((await values(1)).mo_ta, '  <b>Cũ</b> & A B  '); await close();
        });
        await verify('failed save keeps saved data and displayed text intact while preserving the editable draft', async () => {
            const before = { ...state.products.get(id(1)) }; const visibleBefore = await view(1, 'mo_ta'); state.failSave = true;
            await open(); await setInputs(1, 'Bản nháp chưa lưu\n  giữ nguyên  ', 'Ghi chú nháp'); await save();
            await page.waitForSelector(selector(1, '[data-product-note-status].is-error'));
            assert.equal(await view(1, 'mo_ta'), visibleBefore); assert.equal((await values(1)).mo_ta, 'Bản nháp chưa lưu\n  giữ nguyên  ');
            assert.deepEqual(state.products.get(id(1)), before); assert.equal(await page.$eval(selector(1, '[data-product-note-save]'), button => button.disabled), false);
            await close(); state.failSave = false; await open(); assert.equal((await values(1)).mo_ta, visibleBefore); await close();
        });
        await verify('independently bound panels save only their own product, including after a panel replacement', async () => {
            state.products.get(id(1)).mo_ta = 'Mô tả A'; state.products.get(id(2)).mo_ta = 'Mô tả B';
            const originalSecond = { ...state.products.get(id(2)) }; await goto('?both=1');
            const beforePosts = state.posts.length; await open(); await setInputs(1, 'Chỉ sửa A\n  giữ định dạng  ', 'Ghi chú A'); await save();
            assert.equal(state.posts.length, beforePosts + 1); assert.equal(state.posts.at(-1).id, id(1)); assert.deepEqual(state.products.get(id(2)), originalSecond);
            await page.click(selector(2, '[data-tab-target="product-note"]')); await open(2); assert.equal((await values(2)).mo_ta, 'Mô tả B'); await close(2);
        });
        assert.deepEqual(errors, []); console.log(`RESULT: ${checks} product note browser checks passed; real EJS/JavaScript/styles, memory HTTP only.`);
    } finally { if (browser) await browser.close(); await new Promise(resolve => server.close(resolve)); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
