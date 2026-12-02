const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { once } = require('node:events');
const express = require('express');
const ejs = require('ejs');
const puppeteer = require('puppeteer');

// Actual product EJS, inline-detail JavaScript and styles; isolated HTTP data.
// No application bootstrap, model import, .env or production database.
const root = path.resolve(__dirname, '../..');
const id = value => String(value).padStart(24, '0');
const groups = new Map();
const products = [
    { _id: id(101), ma_hang: 'HH101', ten_hang: 'Hàng còn tồn', nhom_hang_id: id(2), trang_thai: 'active', ton_kho: 9, gia_von: 12000, gia_co_dinh: 18000 },
    { _id: id(102), ma_hang: 'HH102', ten_hang: 'Hàng ngừng kinh doanh', nhom_hang_id: id(2), trang_thai: 'inactive', ton_kho: 0, gia_von: 9000 },
    { _id: id(103), ma_hang: 'HH103', ten_hang: 'Hàng chung cửa hàng khác', nhom_hang_id: id(2), trang_thai: 'active', cua_hang_id: id(999), ton_kho: 7 },
    { _id: id(104), ma_hang: 'HH104', ten_hang: 'Hàng thuộc nhóm cũ', nhom_hang_id: id(3), trang_thai: 'active', ton_kho: 8, gia_von: 14000 }
];
const state = { posts: [], previews: [], nextId: 20, overridePreview: null, failPreview: false, previewDelays: {} };
function addGroup(number, name, status = 'active') {
    groups.set(id(number), { _id: id(number), ma_nhom_hang: 'NH' + number, ten_nhom_hang: name, mo_ta: '', trang_thai: status });
}
addGroup(1, 'Hàng nhỏ'); addGroup(2, 'Hàng to'); addGroup(3, 'Nhóm cũ', 'inactive'); addGroup(4, 'Nhóm trống cũ', 'inactive'); addGroup(5, 'Nhóm khác');
function dto(group) {
    const count = products.filter(product => product.nhom_hang_id === group._id).length;
    return { ...group, usage: { products: count, other: 0, total: count }, action: count ? 'deactivate' : 'delete', canDelete: !count, canReactivate: group.trang_thai === 'inactive' };
}
function pack() {
    const managementGroups = [...groups.values()].map(dto);
    return { success: true, groups: managementGroups.filter(group => group.trang_thai === 'active'), managementGroups };
}
function productForView(product) {
    return { mo_ta: '', ghi_chu_dat_hang: '', quan_ly_theo_lo: false, ban_truc_tiep: true,
        lifecycle: { action: 'deactivate', reasons: [], message: 'Giữ lịch sử.' }, ...product,
        nhom_hang_ten: groups.get(product.nhom_hang_id)?.ten_nhom_hang || 'Tên phân loại lịch sử' };
}
const base = { activeMenu: 'hang-hoa', user: { vai_tro: 'admin', trang_thai: 'active', ho_ten: 'Admin thử' },
    flash: {}, formMode: '', suppliers: [], units: [{ _id: id(501), ten_don_vi: 'Kg', ma_don_vi: 'KG' }],
    bangGiaList: [], filter: {}, filterQueryString: '', pagination: null, canManageProductLifecycle: true,
    formatDate: () => '', refLink: (_type, product) => product.ma_hang };
async function main() {
    const app = express(); app.use(express.json()); app.use(express.urlencoded({ extended: false }));
    app.use(express.static(path.join(root, 'public')));
    app.get('/hang-hoa', async (req, res, next) => {
        try {
            res.send(await ejs.renderFile(path.join(root, 'views/hang-hoa/index.ejs'), { ...base,
                groups: pack().managementGroups, groupManagement: pack().managementGroups,
                canManageProductGroups: !req.query.readonly, products: products.map(productForView) }));
        } catch (error) { next(error); }
    });
    app.get('/hang-hoa/api/table-metrics', (_req, res) => res.json({ success: true, metrics: {} }));
    app.get('/hang-hoa/api/filter-options', (_req, res) => res.json({ ...pack(), suppliers: [], units: base.units }));
    app.get('/hang-hoa/groups', (_req, res) => res.json(pack()));
    app.get('/hang-hoa/api/:productId/detail', async (req, res, next) => {
        try {
            const product = products.find(item => item._id === req.params.productId);
            res.send(await ejs.renderFile(path.join(root, 'views/hang-hoa/_detail-panel.ejs'), { ...base,
                canManageProductLifecycle: true, item: productForView(product) }));
        } catch (error) { next(error); }
    });
    app.get('/hang-hoa/groups/:groupId/deletion-preview', (req, res) => {
        state.previews.push(req.params.groupId);
        if (state.failPreview) return res.status(503).json({ success: false, message: 'Chưa thể kiểm tra tham chiếu.' });
        const group = groups.get(req.params.groupId);
        const inspection = { ...dto(group), ...(state.overridePreview || {}) };
        setTimeout(() => res.json({ success: true, data: inspection, inspection }), state.previewDelays[req.params.groupId] || 0);
    });
    app.post('/hang-hoa/groups/add', (req, res) => {
        const groupId = id(state.nextId++);
        const group = { _id: groupId, ma_nhom_hang: 'NH' + state.nextId, ten_nhom_hang: req.body.ten_nhom_hang, mo_ta: req.body.mo_ta || '', trang_thai: 'active' };
        groups.set(groupId, group); state.posts.push({ operation: 'add', groupId, body: req.body });
        res.json({ ...pack(), data: group, selectedId: groupId, action: 'create', message: 'Đã thêm nhóm hàng.' });
    });
    app.post('/hang-hoa/groups/:groupId/:operation', (req, res) => {
        const group = groups.get(req.params.groupId), operation = req.params.operation;
        state.posts.push({ operation, groupId: req.params.groupId, body: req.body });
        let action = operation;
        if (operation === 'delete') {
            if (dto(group).usage.total) { group.trang_thai = 'inactive'; action = 'deactivate'; }
            else { groups.delete(group._id); action = 'delete'; }
        } else if (operation === 'reactivate') group.trang_thai = 'active';
        else if (operation === 'update') { group.ten_nhom_hang = req.body.ten_nhom_hang; group.mo_ta = req.body.mo_ta; }
        res.json({ ...pack(), action, data: action === 'delete' ? null : { ...group },
            message: action === 'delete' ? 'Đã xóa nhóm hàng "' + group.ten_nhom_hang + '".'
                : action === 'deactivate' ? 'Nhóm "' + group.ten_nhom_hang + '" đang được ' + dto(group).usage.products + ' sản phẩm sử dụng. Đã chuyển sang Ngừng sử dụng.'
                : action === 'reactivate' ? 'Đã kích hoạt lại nhóm hàng "' + group.ten_nhom_hang + '".' : 'Đã cập nhật nhóm hàng.' });
    });
    app.post('/hang-hoa/add', (req, res) => { state.posts.push({ operation: 'product-add', body: req.body }); res.sendStatus(204); });
    app.post('/hang-hoa/:productId/update', (req, res) => { state.posts.push({ operation: 'product-update', body: req.body }); res.sendStatus(204); });
    app.use((error, _req, res, _next) => { console.error(error); res.status(500).send(error.message); });
    const server = app.listen(0, '127.0.0.1'); let browser, checks = 0;
    try {
        await once(server, 'listening');
        const baseUrl = 'http://127.0.0.1:' + server.address().port;
        const chrome = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
        browser = await puppeteer.launch({ headless: true, pipe: true,
            executablePath: process.env.PUPPETEER_EXECUTABLE_PATH || (fs.existsSync(chrome) ? chrome : undefined), args: ['--no-sandbox'] });
        const page = await browser.newPage(); await page.setViewport({ width: 1280, height: 960 }); page.setDefaultTimeout(5000);
        const errors = [], dialogs = []; page.on('pageerror', error => { errors.push(error.message); console.error('PAGE ERROR:', error.message); });
        page.on('dialog', async dialog => { dialogs.push(dialog.message()); await dialog.dismiss(); });
        const goto = query => page.goto(baseUrl + '/hang-hoa' + (query || ''), { waitUntil: 'networkidle0' });
        const managerRow = groupId => '#productGroupManagementList [data-group-id="' + groupId + '"]';
        async function openCreate() {
            await page.click('#openAddProductModal'); await page.waitForSelector('#addProductModalOverlay.is-visible');
            await page.$eval('#addProductModalOverlay', async node => { await Promise.all(node.getAnimations({ subtree: true }).map(animation => animation.finished.catch(() => {}))); });
        }
        async function openManager() {
            await page.click('#productGroupManageBtn');
            await page.waitForSelector('#productGroupModalOverlay.is-open');
            await page.waitForNetworkIdle({ idleTime: 100 });
        }
        async function closeManager() { await page.click('#productGroupModalClose'); await page.waitForSelector('#productGroupModalOverlay:not(.is-open)'); }
        async function openChoices() { await page.click('#productFormGroupTrigger'); await page.waitForNetworkIdle({ idleTime: 100 }); }
        async function confirmAction() {
            await page.waitForSelector('#productGroupConfirmOverlay.is-open');
            await Promise.all([page.waitForResponse(response => response.request().method() === 'POST' && response.url().includes('/groups/')), page.click('#productGroupConfirmSubmit')]);
            await page.waitForSelector('#productGroupConfirmOverlay:not(.is-open)');
        }
        async function verify(name, work) { await work(); checks++; console.log('PASS ' + name); }
        await verify('create dropdown contains active choices while manager shows active/inactive counts and lifecycle actions', async () => {
            await goto(); await openCreate(); await openChoices();
            assert.equal(await page.$('#productFormGroupDropdown [data-id="' + id(3) + '"]'), null);
            assert.ok(await page.$('#productFormGroupDropdown [data-id="' + id(1) + '"]'));
            await openManager();
            assert.match(await page.$eval(managerRow(id(2)), row => row.textContent), /3 sản phẩm/);
            assert.match(await page.$eval(managerRow(id(3)), row => row.textContent), /Ngừng sử dụng/);
            assert.ok(await page.$(managerRow(id(3)) + ' [data-group-reactivate]'));
            assert.equal(await page.$(managerRow(id(3)) + ' [data-group-remove]'), null);
        });
        await verify('unused group uses fresh irreversible-delete confirmation and removes only its catalog row', async () => {
            const before = structuredClone(products);
            await page.click(managerRow(id(1)) + ' [data-group-remove]');
            await page.waitForSelector('#productGroupConfirmOverlay.is-open');
            const text = await page.$eval('#productGroupConfirmMessage', node => node.textContent);
            assert.match(text, /xóa vĩnh viễn nhóm "Hàng nhỏ"/); assert.match(text, /không thể hoàn tác/);
            assert.equal(state.previews.at(-1), id(1)); await confirmAction();
            assert.equal(groups.has(id(1)), false); assert.deepEqual(products, before);
            assert.match(await page.$eval('#productGroupFeedback', node => node.textContent), /Đã xóa/);
        });
        await verify('used group counts inactive/foreign products and deactivates despite stock without changing any product', async () => {
            const before = structuredClone(products);
            await page.click(managerRow(id(2)) + ' [data-group-remove]'); await page.waitForSelector('#productGroupConfirmOverlay.is-open');
            assert.match(await page.$eval('#productGroupConfirmMessage', node => node.textContent), /3 sản phẩm.*giữ nguyên phân loại/);
            await confirmAction(); assert.equal(groups.get(id(2)).trang_thai, 'inactive'); assert.deepEqual(products, before);
            assert.equal(await page.$(managerRow(id(2)) + ' [data-group-remove]'), null);
            assert.ok(await page.$('#productGroupFilterDropdown [data-id="' + id(2) + '"]'));
            assert.equal(await page.$('#productFormGroupDropdown [data-id="' + id(2) + '"]'), null);
        });
        await verify('existing product retains inactive group name/id and ordinary-edit FormData preserves classification', async () => {
            await goto(); await page.click('tr[data-kv-detail-id="' + id(104) + '"] .kv-detail-code-link');
            await page.waitForSelector('.product-detail[data-product-id="' + id(104) + '"]');
            await page.click('.product-detail[data-product-id="' + id(104) + '"] .btn-edit-product');
            await page.waitForSelector('#addProductModalOverlay.is-visible');
            assert.equal(await page.$eval('#productFormGroupValue', input => input.value), id(3));
            assert.match(await page.$eval('#productFormGroupLabel', node => node.textContent), /Nhóm cũ/);
            assert.equal(await page.$eval('#productCreateForm', form => new FormData(form).get('nhom_hang_id')), id(3));
            assert.equal(await page.$eval('#productFormGroupDropdown [data-id="' + id(3) + '"] button', button => button.disabled), true);
            await openChoices(); await page.click('#productFormGroupDropdown [data-id="' + id(5) + '"] .group-manage-option');
            assert.equal(await page.$eval('#productFormGroupValue', input => input.value), id(5));
        });
        await verify('reactivation preserves catalog identity and product links and restores new-product choice immediately', async () => {
            await goto(); await openCreate(); await openManager();
            const before = structuredClone(groups.get(id(3))), beforeProducts = structuredClone(products);
            await page.click(managerRow(id(3)) + ' [data-group-reactivate]'); await confirmAction();
            assert.deepEqual(groups.get(id(3)), { ...before, trang_thai: 'active' }); assert.deepEqual(products, beforeProducts);
            assert.ok(await page.$('#productFormGroupDropdown [data-id="' + id(3) + '"]'));
        });
        await verify('inactive unused group deletes permanently after fresh confirmation', async () => {
            await page.click(managerRow(id(4)) + ' [data-group-remove]'); await confirmAction();
            assert.equal(groups.has(id(4)), false);
        });
        await verify('editing inactive catalog metadata keeps it inactive and preserves current form choice', async () => {
            groups.get(id(2)).trang_thai = 'inactive'; await goto(); await openCreate(); await openManager();
            await page.click(managerRow(id(2)) + ' [data-group-edit]');
            await page.$eval('#productGroupNameInput', input => { input.value = 'Hàng to đổi tên'; });
            await Promise.all([page.waitForResponse(response => response.request().method() === 'POST' && response.url().endsWith('/groups/' + id(2) + '/update')), page.click('#productGroupModalSubmit')]);
            await page.waitForFunction(groupId => document.querySelector('#productGroupManagementList [data-group-id="' + groupId + '"]').textContent.includes('Hàng to đổi tên'), {}, id(2));
            assert.equal(groups.get(id(2)).trang_thai, 'inactive');
            assert.equal(await page.$eval('#productFormGroupValue', input => input.value), '');
        });
        await verify('stale selected create group is preserved visibly and rejected before submitting instead of silently replaced', async () => {
            await goto(); await openCreate(); await openChoices();
            await page.click('#productFormGroupDropdown [data-id="' + id(5) + '"] .group-manage-option');
            groups.get(id(5)).trang_thai = 'inactive';
            await page.$eval('#productCreateForm [name="ten_hang"]', input => { input.value = 'Không được tạo'; });
            const before = state.posts.length; await page.$eval('#productCreateForm', form => form.requestSubmit());
            await page.waitForFunction(() => !document.getElementById('productFormGroupHint').hidden);
            assert.equal(state.posts.length, before); assert.equal(await page.$eval('#productFormGroupValue', input => input.value), id(5));
            assert.match(await page.$eval('#productFormGroupHint', node => node.textContent), /chọn nhóm/);
        });
        await verify('copying a product with inactive group leaves an explicit unassigned choice and warning', async () => {
            groups.get(id(3)).trang_thai = 'inactive'; await goto();
            await page.click('tr[data-kv-detail-id="' + id(104) + '"] .kv-detail-code-link'); await page.waitForSelector('.product-detail[data-product-id="' + id(104) + '"]');
            await page.click('.product-detail[data-product-id="' + id(104) + '"] .btn-copy-product'); await page.waitForSelector('#addProductModalOverlay.is-visible');
            assert.equal(await page.$eval('#productFormGroupValue', input => input.value), '');
            assert.match(await page.$eval('#productFormGroupHint', node => node.textContent), /hàng hóa gốc/);
            assert.equal(await page.$('#productFormGroupDropdown [data-id="' + id(3) + '"]'), null);
        });
        await verify('legacy original group outside current choice catalog keeps its name and id during ordinary edit', async () => {
            products.push({ _id: id(105), ma_hang: 'HH105', ten_hang: 'Hàng phân loại lịch sử', nhom_hang_id: id(800), trang_thai: 'active' });
            await goto(); await page.click('tr[data-kv-detail-id="' + id(105) + '"] .kv-detail-code-link');
            await page.waitForSelector('.product-detail[data-product-id="' + id(105) + '"]');
            await page.click('.product-detail[data-product-id="' + id(105) + '"] .btn-edit-product');
            await page.waitForSelector('#addProductModalOverlay.is-visible');
            assert.equal(await page.$eval('#productFormGroupValue', input => input.value), id(800));
            assert.match(await page.$eval('#productFormGroupLabel', node => node.textContent), /Tên phân loại lịch sử/);
            assert.equal(await page.$eval('#productCreateForm', form => new FormData(form).get('nhom_hang_id')), id(800));
        });
        await verify('fresh execution handles a new reference after delete preview and reports actual deactivation', async () => {
            addGroup(6, 'Nhóm vừa được gán'); await goto(); await openCreate(); await openManager();
            await page.click(managerRow(id(6)) + ' [data-group-remove]'); await page.waitForSelector('#productGroupConfirmOverlay.is-open');
            products.push({ _id: id(106), nhom_hang_id: id(6), ten_hang: 'Hàng mới đồng thời', trang_thai: 'active' });
            await confirmAction(); assert.equal(groups.get(id(6)).trang_thai, 'inactive');
            assert.match(await page.$eval('#productGroupFeedback', node => node.textContent), /Đã chuyển sang Ngừng sử dụng/);
        });
        await verify('failed fresh inspection never enables destructive confirmation', async () => {
            addGroup(7, 'Nhóm chưa kiểm tra'); await goto(); await openCreate(); await openManager();
            state.failPreview = true; const before = state.posts.length;
            await page.click(managerRow(id(7)) + ' [data-group-remove]');
            await page.waitForFunction(() => document.getElementById('productGroupFeedback').getAttribute('role') === 'alert');
            assert.equal(await page.$eval('#productGroupConfirmOverlay', node => node.classList.contains('is-open')), false);
            assert.equal(state.posts.length, before); state.failPreview = false;
        });
        await verify('out-of-order previews cannot replace the last chosen group confirmation', async () => {
            addGroup(9, 'Nhóm xem trước chậm'); addGroup(10, 'Nhóm xem trước mới');
            state.previewDelays[id(9)] = 200;
            await goto(); await openCreate(); await openManager();
            await page.evaluate(([first, second]) => {
                document.querySelector('[data-group-remove="' + first + '"]').click();
                document.querySelector('[data-group-remove="' + second + '"]').click();
            }, [id(9), id(10)]);
            await page.waitForSelector('#productGroupConfirmOverlay.is-open'); await page.waitForNetworkIdle({ idleTime: 100 });
            const text = await page.$eval('#productGroupConfirmMessage', node => node.textContent);
            assert.match(text, /Nhóm xem trước mới/); assert.doesNotMatch(text, /Nhóm xem trước chậm/);
            await page.click('#productGroupConfirmCancel'); state.previewDelays = {};
        });
        await verify('other dependent data uses the inspection explanation without claiming zero products require deletion', async () => {
            state.overridePreview = { action: 'deactivate', usage: { products: 0, other: 1, total: 1 }, message: 'Nhóm đang được một cấu hình lịch sử tham chiếu. Dữ liệu này được giữ nguyên.' };
            await page.click(managerRow(id(10)) + ' [data-group-remove]'); await page.waitForSelector('#productGroupConfirmOverlay.is-open');
            assert.match(await page.$eval('#productGroupConfirmMessage', node => node.textContent), /cấu hình lịch sử/);
            await page.click('#productGroupConfirmCancel'); state.overridePreview = null;
        });
        await verify('adding a new group from the form updates active choices and explicitly selects the new group', async () => {
            await goto(); await openCreate(); await page.click('#productGroupModalAddBtn'); await page.waitForSelector('#productGroupModalOverlay.is-open');
            await page.waitForNetworkIdle({ idleTime: 100 });
            await page.$eval('#productGroupNameInput', input => { input.value = 'Nhóm vừa tạo'; });
            await Promise.all([page.waitForResponse(response => response.request().method() === 'POST' && response.url().endsWith('/groups/add')), page.click('#productGroupModalSubmit')]);
            await page.waitForFunction(() => document.getElementById('productFormGroupLabel').textContent === 'Nhóm vừa tạo');
            assert.equal(await page.$eval('#productFormGroupValue', input => input.value), state.posts.at(-1).groupId);
        });
        await verify('fresh active-group validation still permits normal product creation and preserves Unit selection', async () => {
            await goto(); await openCreate(); await openChoices();
            await page.click('#productFormGroupDropdown [data-id="' + id(10) + '"] .group-manage-option');
            await page.click('#productFormUnitTrigger'); await page.click('#productFormUnitDropdown [data-id="' + id(501) + '"] .group-manage-option');
            await page.$eval('#productCreateForm [name="ten_hang"]', input => { input.value = 'Hàng mới nhóm hợp lệ'; });
            await Promise.all([page.waitForResponse(response => response.request().method() === 'POST' && response.url().endsWith('/hang-hoa/add')), page.$eval('#productCreateForm', form => form.requestSubmit())]);
            assert.equal(state.posts.at(-1).operation, 'product-add');
            assert.equal(state.posts.at(-1).body.nhom_hang_id, id(10));
            assert.equal(state.posts.at(-1).body.don_vi_tinh_id, id(501));
        });
        await verify('group seed, dropdown, manager and confirmation escape untrusted catalog names', async () => {
            const attack = '</script><img src=x onerror="window.__groupInjected=1"> & "Nhóm"'; addGroup(8, attack);
            await goto(); assert.equal(await page.evaluate(() => window.__groupInjected), undefined);
            await openCreate(); await openManager();
            assert.match(await page.$eval(managerRow(id(8)), node => node.textContent), /<\/script><img/);
            assert.equal(await page.$('#productGroupManagementList img'), null);
            await page.click(managerRow(id(8)) + ' [data-group-remove]'); await page.waitForSelector('#productGroupConfirmOverlay.is-open');
            assert.ok((await page.$eval('#productGroupConfirmMessage', node => node.textContent)).includes(attack));
            assert.equal(await page.$('#productGroupConfirmOverlay img'), null);
            await page.click('#productGroupConfirmCancel');
        });
        await verify('unauthorized UI disables group mutations and leaves Unit and Supplier controls unchanged', async () => {
            await goto('?readonly=1'); await openCreate();
            assert.equal(await page.$eval('#productGroupManageBtn', button => button.disabled), true);
            assert.equal(await page.$eval('#productGroupModalAddBtn', button => button.disabled), true);
            assert.equal(await page.$eval('#productGroupAddBtn', button => button.disabled), true);
            assert.equal(await page.$eval('#unitTypeAddBtn', button => button.disabled), false);
            assert.ok(await page.$('#productCreateForm select[name="nha_cung_cap_id"]'));
            assert.equal(await page.$('#productGroupFilterDropdown [data-group-manage]'), null);
        });
        await verify('many groups fit a narrow viewport with scrollable management and an actionable confirmation above it', async () => {
            for (let index = 30; index < 70; index++) addGroup(index, 'Nhóm dài ' + index + ' có tên để kiểm tra vùng hiển thị');
            await page.setViewport({ width: 360, height: 640 }); await goto();
            await page.$eval('#productGroupAddBtn', button => button.click()); await page.waitForSelector('#productGroupModalOverlay.is-open');
            await page.waitForNetworkIdle({ idleTime: 100 });
            const layout = await page.$eval('#productGroupModalOverlay > .group-modal', modal => {
                const body = modal.querySelector('.product-trash-body'), rect = modal.getBoundingClientRect();
                return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom,
                    bodyWidth: body.clientWidth, bodyScrollWidth: body.scrollWidth, bodyHeight: body.clientHeight, bodyScrollHeight: body.scrollHeight };
            });
            assert.ok(layout.left >= 0 && layout.right <= 360 && layout.top >= 0 && layout.bottom <= 640, JSON.stringify(layout));
            assert.ok(layout.bodyScrollHeight > layout.bodyHeight, 'Long manager must scroll');
            assert.ok(layout.bodyScrollWidth <= layout.bodyWidth + 1, 'Manager must not scroll horizontally: ' + JSON.stringify(layout));
            await page.$eval(managerRow(id(30)) + ' [data-group-remove]', button => button.click());
            await page.waitForSelector('#productGroupConfirmOverlay.is-open');
            const actionable = await page.$eval('#productGroupConfirmSubmit', button => { const rect = button.getBoundingClientRect(); return document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2) === button; });
            assert.equal(actionable, true, 'Confirmation must sit above manager and main product form');
        });
        assert.deepEqual(errors, []); assert.deepEqual(dialogs, []);
        console.log('RESULT: ' + checks + ' product-group browser checks passed; real EJS/JS/styles and memory HTTP only.');
    } finally { if (browser) await browser.close(); await new Promise(resolve => server.close(resolve)); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
