const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const ejs = require('ejs');
const root = path.resolve(__dirname, '..');
function run(args) {
    const result = spawnSync(process.execPath, args, { cwd: root, stdio: 'inherit', windowsHide: true });
    if (result.error) throw result.error;
    if (result.status !== 0) process.exit(result.status || 1);
}
for (const source of [
    'app.js', 'routes/hangHoa.js', 'controllers/hanghoacontroller/group.controller.js',
    'controllers/hanghoacontroller/services/productGroup.service.js',
    'controllers/hanghoacontroller/helpers/common.helper.js',
    'controllers/hanghoacontroller/services/product.service.js',
    'controllers/hanghoacontroller/services/productList.service.js',
    'controllers/hanghoacontroller/services/priceSetup.service.js', 'controllers/nhapHang.controller.js',
    'services/productGroupLifecycle.service.js', 'services/productGroupWriteGuard.service.js',
    'services/warehouseWriteGuard.service.js'
]) run(['--check', source]);
for (const source of ['views/hang-hoa/index.ejs', 'views/partials/header.ejs']) {
    const filename = path.join(root, source);
    ejs.compile(fs.readFileSync(filename, 'utf8'), { filename });
}
console.log('PASS product group JS/EJS syntax.');
// These fixtures use isolated memory adapters and temporary HTTP servers.
// Real MongoDB concurrency is covered by test:lifecycle:integration, which
// starts and cleans up its own temporary replica set without the app URI.
for (const file of [
    'tests/lifecycle/product-group-write-guard.test.js',
    'tests/product-groups/product-group-api.test.js',
    'tests/product-groups/product-group-product-api.test.js',
    'tests/product-groups/product-group-readers.test.js',
    'tests/product-groups/product-group-ui.test.js'
]) run([file]);
