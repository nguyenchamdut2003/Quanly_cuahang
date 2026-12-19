var express = require('express');
var multer = require('multer');
var router = express.Router();
var { isAuthenticated, checkRole } = require('../middlewares/auth.middleware');
var nhaCungCapController = require('../controllers/nhacungcapcontroller');

var upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 5 * 1024 * 1024 }
});

router.use(isAuthenticated);

router.get('/', nhaCungCapController.index);
router.get('/export.xlsx', nhaCungCapController.exportExcel);
router.get('/import/template.xlsx', nhaCungCapController.downloadImportTemplate);
router.post('/import', upload.single('file'), nhaCungCapController.importExcel);
router.get('/api/table-metrics', nhaCungCapController.apiTableMetrics);
router.get('/api/:id/tam-ung', nhaCungCapController.apiSupplierAdvances);
router.get('/api/:id/tam-ung/:advanceId/phieu-nhap', nhaCungCapController.apiAdvancePayablePurchases);
router.post('/:id/tam-ung', nhaCungCapController.createSupplierAdvance);
router.post('/:id/tam-ung/:advanceId/can-tru', nhaCungCapController.applyAdvanceOffset);
router.post('/:id/tam-ung/:advanceId/hoan-tien', nhaCungCapController.refundSupplierAdvance);
router.get('/api/:id/detail', nhaCungCapController.apiSupplierDetail);
router.get('/api/:id/purchase/:purchaseId/detail', nhaCungCapController.apiSupplierPurchaseDetail);
router.get('/api/:id/tab/:tab(address|history|vat-chua|debt|xnb)', nhaCungCapController.apiSupplierDetailTab);
router.get('/:id/export/:section', nhaCungCapController.exportSupplierDetail);
var manageSuppliers = checkRole(['super_admin', 'admin']);
router.get('/api/:id/delete-check', manageSuppliers, nhaCungCapController.apiSupplierDeleteCheck);
router.post('/add', manageSuppliers, nhaCungCapController.add);
router.post('/:id/pay-debt', nhaCungCapController.payDebt);
router.post('/:id/discount-debt', nhaCungCapController.discountDebt);
router.post('/:id/update', manageSuppliers, nhaCungCapController.update);
router.post('/:id/delete', manageSuppliers, nhaCungCapController.remove);
router.post('/delete-selected', manageSuppliers, nhaCungCapController.removeSelected);
router.post('/groups/add', nhaCungCapController.addGroup);
router.post('/groups/:groupId/update', nhaCungCapController.updateGroup);
router.post('/groups/:groupId/delete', nhaCungCapController.removeGroup);
router.get('/address-types', manageSuppliers, nhaCungCapController.listAddressTypes);
router.post('/address-types/add', manageSuppliers, nhaCungCapController.addAddressType);
router.post('/address-types/:typeId/preview', manageSuppliers, nhaCungCapController.previewAddressType);
router.post('/address-types/:typeId/update', manageSuppliers, nhaCungCapController.updateAddressType);
router.post('/address-types/:typeId/delete', manageSuppliers, nhaCungCapController.removeAddressType);
router.post('/address-types/:typeId/reactivate', manageSuppliers, nhaCungCapController.reactivateAddressType);
router.get('/:id/dia-chi', nhaCungCapController.listAddresses);
router.post('/:id/dia-chi', nhaCungCapController.addAddress);
router.post('/dia-chi/:addressId/update', nhaCungCapController.updateAddress);
router.post('/dia-chi/:addressId/deactivate', nhaCungCapController.removeAddress);
router.get('/:id', nhaCungCapController.redirectDetail);

module.exports = router;
