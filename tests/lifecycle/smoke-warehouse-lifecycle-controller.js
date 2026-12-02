const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const express = require('express');
const { once } = require('node:events');
const permission = require('../../utils/warehousePermission');
const auth = require('../../middlewares/auth.middleware');

// Load the real controllers/router with in-memory collaborators. Never import
// the application bootstrap, db.model, environment or a production model.
const root = path.resolve(__dirname, '../..');
const id = n => String(n).padStart(24, '0');
const storeId = id(1), warehouseId = id(2), foreignStoreId = id(3);
let calls = [], blocked = false;
const mutateWarehouse = async options => {
    calls.push(options);
    if (blocked) throw permission.warehouseError('Kho còn 2 đơn đặt hàng chưa giao.', 409, 'warehouse_blocked');
    const deactivated = options.operation === 'remove' || options.payload.trang_thai === 'inactive';
    return { action: deactivated ? 'deactivate' : 'update', code: deactivated ? 'warehouse_deactivated' : 'warehouse_updated',
        message: 'Đã cập nhật kho.', data: { _id: warehouseId, trang_thai: deactivated ? 'inactive' : 'active' } };
};
function load(relative, dependencies) {
    const module = { exports: {} };
    vm.runInNewContext(fs.readFileSync(path.join(root, relative), 'utf8'), {
        module, exports: module.exports, URLSearchParams, console,
        require(name) {
            if (Object.hasOwn(dependencies, name)) return dependencies[name];
            throw new Error('Unexpected controller dependency ' + name);
        }
    }, { filename: relative });
    return module.exports;
}
const controller = load('controllers/cuahangcontroller/warehouse.controller.js', {
    '../../models/kiot.model': { CuaHang: { exists: async () => true }, Kho: {} },
    './helpers/common.helper': require('../../controllers/cuahangcontroller/helpers/common.helper'),
    './helpers/code.helper': { makeWarehouseCode: async () => 'KHO-TEST' },
    '../../services/warehouseLifecycleMutation.service': { mutateWarehouse },
    '../../utils/warehousePermission': permission
});
const apiDependencies = {};
for (const match of fs.readFileSync(path.join(root, 'controllers/apiKho.controller.js'), 'utf8').matchAll(/require\('([^']+)'\)/g)) apiDependencies[match[1]] = {};
Object.assign(apiDependencies, {
    '../services/warehouseLifecycleMutation.service': { mutateWarehouse },
    '../utils/warehousePermission': permission
});
const apiController = load('controllers/apiKho.controller.js', apiDependencies);
const routerController = new Proxy(controller, { get: (target, name) => target[name] || ((_req, res) => res.sendStatus(204)) });
const router = load('routes/cuaHang.js', { express, multer: require('multer'), '../middlewares/auth.middleware': auth,
    '../controllers/cuahangcontroller': routerController });

async function main() {
    const app = express();
    app.use(express.json());
    app.use(express.urlencoded({ extended: false }));
    app.use((req, _res, next) => {
        const role = req.get('x-test-role');
        req.isAuthenticated = () => Boolean(role);
        req.user = role ? { vai_tro: role, trang_thai: req.get('x-test-status') || 'active', cua_hang_id: storeId } : null;
        next();
    });
    app.use('/cua-hang', router);
    app.put('/api/kho/:id', auth.isAuthenticated, apiController.putKhoId);
    app.delete('/api/kho/:id', auth.isAuthenticated, apiController.deleteKhoId);
    app.use((error, _req, res, _next) => res.status(500).json({ message: error.message }));
    const server = app.listen(0, '127.0.0.1');
    try {
        await once(server, 'listening');
        const base = 'http://127.0.0.1:' + server.address().port;
        const removePath = '/cua-hang/' + storeId + '/warehouse/' + warehouseId + '/delete';
        const updatePath = removePath.replace('/delete', '/update');
        async function request(url, { role = 'admin', body, json = true, method = 'POST', status } = {}) {
            const headers = { ...(role ? { 'x-test-role': role } : {}), ...(json ? { accept: 'application/json' } : {}),
                ...(body ? { 'content-type': 'application/json' } : {}), ...(status ? { 'x-test-status': status } : {}) };
            return fetch(base + url, { method, headers, redirect: 'manual', body: body ? JSON.stringify(body) : undefined });
        }
        for (const options of [{ role: '' }, { role: 'nhan_vien' }, { status: 'blocked' }]) {
            const response = await request(removePath, options);
            assert([401, 403].includes(response.status));
        }
        assert.equal(calls.length, 0, 'Unauthorized requests must never reach mutation');
        assert.equal((await request(removePath.replace(storeId, foreignStoreId))).status, 403);
        assert.equal(calls.length, 0);
        blocked = true;
        for (const endpoint of [removePath, updatePath]) {
            const response = await request(endpoint, { body: { ten_kho: 'Kho test', trang_thai: 'inactive' } });
            assert.equal(response.status, 409);
            assert.match((await response.json()).message, /2 đơn/);
        }
        for (const method of ['PUT', 'DELETE']) {
            const response = await request('/api/kho/' + warehouseId, { method, body: { trang_thai: 'inactive' } });
            assert.equal(response.status, 409, 'Alternate warehouse API must use same lifecycle validation');
        }
        blocked = false;
        let response = await request(updatePath, { body: { ten_kho: 'Kho test', trang_thai: 'inactive' } });
        assert.equal(response.status, 200);
        assert.equal((await response.json()).data.trang_thai, 'inactive');
        response = await request(updatePath, { body: { ten_kho: 'Kho test' } });
        assert.equal(response.status, 200);
        assert.equal(Object.hasOwn(calls.at(-1).payload, 'trang_thai'), false, 'Name-only requests must not reactivate');
        response = await request(updatePath, { body: { ten_kho: 'Kho test', trang_thai: 'wrong' } });
        assert.equal(response.status, 400);
        response = await request(updatePath, { body: { ten_kho: 'Kho test', trang_thai: 'active' } });
        assert.equal(response.status, 200, 'Reactivation remains available');
        response = await request(removePath, { json: false });
        assert.equal(response.status, 302);
        assert.match(response.headers.get('location'), /success=warehouse_deactivated/);
        assert.match(response.headers.get('location'), /tab=warehouses/);
        response = await request('/api/kho/' + warehouseId, { method: 'PUT', body: { cua_hang_id: foreignStoreId, trang_thai: 'inactive' } });
        assert.equal(response.status, 403);
        response = await request('/api/kho/' + warehouseId, { method: 'PUT', body: { ten_kho: 'Kho test', __v: 99, $set: { trang_thai: 'inactive' } } });
        assert.equal(response.status, 200);
        assert.equal(Object.keys(calls.at(-1).payload).join(','), 'ten_kho', 'Whitelist prevents injected operators, fence/version and ownership changes');

        const source = fs.readFileSync(path.join(root, 'app.js'), 'utf8');
        const disableFunction = source.match(/function isDisabledDeleteOrTrashRequest\(req\) \{[\s\S]*?\n\}/)[0];
        const disabled = vm.runInNewContext('(' + disableFunction + ')');
        assert.equal(disabled({ method: 'POST', path: removePath }), false);
        assert.equal(disabled({ method: 'DELETE', path: '/api/kho/' + warehouseId }), false);
        assert.equal(disabled({ method: 'POST', path: '/nhap-hang/' + warehouseId + '/delete' }), true);
        assert.equal(disabled({ method: 'DELETE', path: '/api/dia-chi-doi-tuong/' + warehouseId }), true);
        assert.equal(disabled({ method: 'POST', path: '/cua-hang/bad/warehouse/bad/delete' }), true);
        console.log('PASS warehouse controllers/routes: auth, store ownership, direct POST/PUT/DELETE guards, returned status, reactivation, payload whitelist, HTML flash and narrow delete exemption; no DB.');
    } finally {
        await new Promise(resolve => server.close(resolve));
    }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
