var express = require('express');
var multer = require('multer');
var router = express.Router();
var { isAuthenticated, checkRole, isSuperAdmin } = require('../middlewares/auth.middleware');
var cuaHangController = require('../controllers/cuahangcontroller');

var upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 5 * 1024 * 1024 }
});

router.use(isAuthenticated);

router.get('/', cuaHangController.index);
router.get('/api/warehouse-counts', cuaHangController.warehouseCounts);
router.get('/api/province-options', cuaHangController.provinceOptions);
router.get('/api/:id/detail', cuaHangController.detail);
router.get('/api/:id/warehouses', cuaHangController.warehouses);
router.get('/api/:id/notes', cuaHangController.notes);
router.get('/api/:id/lifecycle-check', isSuperAdmin, cuaHangController.storeLifecycleCheck);
router.get('/api/:id/warehouse/:warehouseId/lifecycle-check', checkRole(['super_admin', 'admin']), cuaHangController.warehouseLifecycleCheck);
router.get('/export.xlsx', cuaHangController.exportExcel);
router.get('/import/template.xlsx', cuaHangController.downloadImportTemplate);
router.post('/import', upload.single('file'), cuaHangController.importExcel);
router.post('/add', cuaHangController.add);
router.post('/history/exit', isSuperAdmin, cuaHangController.exitStoreHistory);
router.post('/:id/history', isSuperAdmin, cuaHangController.viewStoreHistory);
router.post('/:id/status', isSuperAdmin, cuaHangController.changeStoreStatus);
router.post('/:id/delete', isSuperAdmin, cuaHangController.removeStore);
router.get('/:id/export/:section.xlsx', cuaHangController.exportSectionExcel);
router.post('/:id/update', cuaHangController.update);
router.post('/:id/notes', cuaHangController.updateNotes);
var manageWarehouses = checkRole(['super_admin', 'admin']);
router.post('/:id/warehouse/add', manageWarehouses, cuaHangController.addWarehouse);
router.post('/:id/warehouse/:warehouseId/update', manageWarehouses, cuaHangController.updateWarehouse);
router.post('/:id/warehouse/:warehouseId/delete', manageWarehouses, cuaHangController.removeWarehouse);

module.exports = router;
