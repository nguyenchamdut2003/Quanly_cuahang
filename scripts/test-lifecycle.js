const { spawnSync } = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');
const ejs = require('ejs');
const root = path.resolve(__dirname, '..');
const sources = [
    'app.js', 'routes/cuaHang.js', 'models/db.model.js',
    'controllers/apiKho.controller.js', 'controllers/cuahangcontroller/api.controller.js',
    'controllers/cuahangcontroller/crud.controller.js', 'controllers/cuahangcontroller/storeLifecycle.controller.js',
    'controllers/cuahangcontroller/warehouse.controller.js', 'middlewares/storeHistory.middleware.js',
    'controllers/cuahangcontroller/index.js', 'controllers/nhapHang.controller.js',
    'controllers/traHangNhap.controller.js', 'controllers/xuatHuy.controller.js',
    'controllers/hanghoacontroller/helpers/common.helper.js',
    'controllers/baocaocontroller/builders/tonKhoLo.builder.js',
    'services/storeLifecycle.service.js', 'services/warehouseLifecycle.service.js',
    'services/warehouseLifecycleMutation.service.js', 'services/warehouseWriteGuard.service.js',
    'services/cashbookRelatedDocument.service.js', 'services/kho.service.js',
    'services/phanLoaiHang.service.js', 'services/report58Excel.service.js',
    'utils/storeLifecyclePermission.js', 'utils/warehousePermission.js',
    'routes/nhaCungCap.js', 'controllers/phieuNhap.controller.js',
    'controllers/nhacungcapcontroller/crud.controller.js', 'controllers/nhacungcapcontroller/detail.controller.js',
    'controllers/nhacungcapcontroller/list.controller.js', 'controllers/nhacungcapcontroller/export.controller.js',
    'controllers/nhacungcapcontroller/advance.controller.js',
    'controllers/nhacungcapcontroller/address.controller.js',
    'controllers/nhacungcapcontroller/import.controller.js',
    'controllers/nhacungcapcontroller/helpers/common.helper.js', 'controllers/nhacungcapcontroller/helpers/detail.helper.js',
    'controllers/nhacungcapcontroller/helpers/metrics.helper.js',
    'services/supplierLifecycle.service.js', 'services/supplierWriteGuard.service.js', 'utils/supplierPermission.js',
    'routes/hangHoa.js', 'routes/apiHangHoaNhap.js', 'models/kiot.model.js',
    'controllers/hanghoacontroller/crud.controller.js',
    'controllers/hanghoacontroller/services/product.service.js',
    'controllers/hanghoacontroller/services/productDetail.service.js',
    'controllers/hanghoacontroller/services/productList.service.js',
    'controllers/hanghoacontroller/services/priceSetup.service.js',
    'controllers/hanghoacontroller/services/attribute.service.js',
    'controllers/xuatDungNoiBo.controller.js',
    'controllers/kiemkhocontroller/services/create.service.js',
    'controllers/kiemkhocontroller/services/stockAdjustment.service.js',
    'controllers/kiemkhocontroller/services/rollback.service.js',
    'controllers/dathangcontroller/invoice.controller.js', 'controllers/dathangcontroller/return.controller.js',
    'services/purchase.service.js',
    'services/productLifecycle.service.js', 'services/productWriteGuard.service.js', 'utils/productPermission.js',
    'services/addressTypeLifecycle.service.js', 'services/addressTypeWriteGuard.service.js',
    'utils/addressTypePermission.js', 'controllers/addressTypeLifecycle.controller.js', 'routes/khachHang.js',
    'controllers/khachhangcontroller/addressType.controller.js', 'controllers/khachhangcontroller/address.controller.js',
    'controllers/khachhangcontroller/services/addressType.service.js', 'controllers/khachhangcontroller/services/address.service.js',
    'controllers/khachhangcontroller/services/customer.service.js', 'controllers/khachhangcontroller/services/import.service.js',
    'controllers/khachhangcontroller/helpers/address.helper.js', 'controllers/khachhangcontroller/services/list.service.js',
    'controllers/khachhangcontroller/services/detail.service.js',
    'controllers/khachhangcontroller/services/export/customerDetailExport.service.js',
    'controllers/khachhangcontroller/services/export/customerSectionExport.service.js',
    'controllers/nhacungcapcontroller/addressType.controller.js', 'controllers/nhacungcapcontroller/helpers/excel.helper.js'
];
for (const source of sources) {
    const result = spawnSync(process.execPath, ['--check', source], { cwd: root, stdio: 'inherit', windowsHide: true });
    if (result.error) throw result.error;
    if (result.status !== 0) process.exit(result.status || 1);
}
for (const source of ['views/cua-hang/index.ejs', 'views/cua-hang/_detail-panel.ejs', 'views/partials/header.ejs',
    'views/nha-cung-cap/index.ejs', 'views/nha-cung-cap/_detail-panel.ejs', 'views/nha-cung-cap/partials/_tab-info.ejs',
    'views/hang-hoa/index.ejs', 'views/hang-hoa/_detail-panel.ejs',
    'views/khach-hang/index.ejs', 'views/khach-hang/partials/_tab-addresses.ejs',
    'views/nha-cung-cap/partials/_tab-address.ejs', 'views/partials/address-type-modal.ejs']) {
    const filename = path.join(root, source);
    ejs.compile(fs.readFileSync(filename, 'utf8'), { filename });
}
console.log('PASS lifecycle JS/EJS syntax.');
const checks = [
    ['--test', 'tests/lifecycle/warehouse-write-guard.test.js'],
    ['tests/lifecycle/smoke-warehouse-lifecycle-service.js'],
    ['tests/lifecycle/smoke-warehouse-lifecycle-controller.js'],
    ['tests/lifecycle/smoke-store-lifecycle-controller-ui.js'],
    ['--test', 'tests/lifecycle/supplier-write-guard.test.js', 'tests/lifecycle/supplier-lifecycle-service.test.js'],
    ['tests/lifecycle/supplier-lifecycle-controller.test.js'],
    ['tests/lifecycle/supplier-lifecycle-ui.test.js'],
    ['tests/lifecycle/supplier-related-api.test.js'],
    ['tests/lifecycle/supplier-generic-api.test.js'],
    ['--test', 'tests/lifecycle/product-write-guard.test.js', 'tests/lifecycle/product-lifecycle-service.test.js'],
    ['tests/lifecycle/product-lifecycle-controller.test.js'],
    ['tests/lifecycle/product-lifecycle-ui.test.js'],
    ['tests/lifecycle/product-related-api.test.js'],
    ['tests/lifecycle/product-quick-api.test.js'],
    ['--test', 'tests/lifecycle/address-type-lifecycle-service.test.js', 'tests/lifecycle/address-type-write-guard.test.js'],
    ['tests/lifecycle/address-type-controller.test.js'],
    ['tests/lifecycle/address-type-writers.test.js'],
    ['tests/lifecycle/address-type-readers.test.js'],
    ['tests/lifecycle/address-type-ui.test.js']
];
for (const args of checks) {
    const result = spawnSync(process.execPath, args, { cwd: root, stdio: 'inherit', windowsHide: true });
    if (result.error) throw result.error;
    if (result.status !== 0) process.exit(result.status || 1);
}
