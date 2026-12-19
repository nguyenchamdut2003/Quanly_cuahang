var express = require('express');
var router = express.Router();
var { isAuthenticated } = require('../../middlewares/auth.middleware');
var doitacgiaohangcontroller = require('../../controllers/dotacgiaohangcontroller/page.controller');
var vehicleCustomers = require('../../controllers/dotacgiaohangcontroller/vehicle-customers.controller');
var partnerImport = require('../../controllers/dotacgiaohangcontroller/import.controller');
var multer = require('multer');
var upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024 } });

router.use(isAuthenticated);
router.get('/', doitacgiaohangcontroller.getDoiTacGiaoHang);
router.get('/import/template.xlsx', partnerImport.downloadImportTemplate);
router.post('/import', function(req, res, next) {
    upload.single('file')(req, res, function(error) {
        if (!error) return next();
        var message = error.code === 'LIMIT_FILE_SIZE'
            ? 'File Excel không được vượt quá 5 MB.'
            : 'Không tải được file. Vui lòng chọn một file Excel .xlsx.';
        return res.redirect('/doi-tac-giao-hang?error=' + encodeURIComponent(message));
    });
}, partnerImport.importExcel);
router.post('/add', doitacgiaohangcontroller.postDoiTacGiaoHangAdd);
router.post('/:id/update', doitacgiaohangcontroller.postDoiTacGiaoHangIdUpdate);
router.post('/:id/deactivate', doitacgiaohangcontroller.postDoiTacGiaoHangIdDeactivate);

router.post('/:id/vehicles/save', doitacgiaohangcontroller.saveVehicle);
router.get('/:id/vehicles/:vehicleId/customers', vehicleCustomers.getCustomers);
router.post('/:id/vehicles/customers/save', vehicleCustomers.saveCustomers);
module.exports = router;
