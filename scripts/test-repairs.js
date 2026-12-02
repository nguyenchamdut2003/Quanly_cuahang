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
for (const file of [
    'app.js', 'controllers/auth.controller.js', 'utils/storeScope.js',
    'controllers/nhacungcapcontroller/helpers/excel.helper.js',
    'controllers/nhacungcapcontroller/export.controller.js',
    'services/supplierHangHoaExport.service.js', 'services/supplierPurchaseInvoiceExport.service.js',
    'services/supplierDebtExport.service.js', 'controllers/soQuy.controller.js', 'services/receiptPrint.service.js',
    'controllers/hanghoacontroller/helpers/common.helper.js',
    'controllers/hanghoacontroller/services/product.service.js',
    'controllers/hanghoacontroller/services/productDetail.service.js', 'public/js/kv-inline-detail.js'
]) run(['--check', file]);
for (const file of ['views/partials/header.ejs', 'views/hang-hoa/index.ejs', 'views/hang-hoa/_detail-panel.ejs', 'views/so-quy/index.ejs']) {
    const filename = path.join(root, file);
    ejs.compile(fs.readFileSync(filename, 'utf8'), { filename });
}
console.log('PASS repair JS/EJS syntax.');
// Keep the requested priority order; every fixture owns memory-only models or
// a temporary HTTP server and never starts the application/environment/DB.
for (const file of [
    'tests/exports/supplier-export.test.js', 'tests/exports/supplier-export-data.test.js',
    'tests/exports/supplier-debt-export.test.js', 'tests/cashbook/header-context.test.js',
    'tests/cashbook/cashbook-scope.test.js', 'tests/cashbook/receipt-print-scope.test.js',
    'tests/product-notes/product-notes-api.test.js', 'tests/product-notes/product-notes-ui.test.js'
]) run([file]);
