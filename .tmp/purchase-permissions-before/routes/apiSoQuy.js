var express = require('express');
var multer = require('multer');
var router = express.Router();
var { isAuthenticated } = require('../middlewares/auth.middleware');
var apiSoQuyController = require('../controllers/soquycontroller/api.controller');

var internalController = require('../controllers/soquycontroller/internal.controller');

var upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: function(req, file, cb) {
    if (!file || /^image\//i.test(String(file.mimetype || ''))) return cb(null, true);
    return cb(new Error('File tải lên phải là ảnh.'));
  }
});

router.use(isAuthenticated);
router.get('/', apiSoQuyController.index);
router.get('/management', internalController.listManagement);
router.get('/internal/active', internalController.listActive);
router.get('/internal/filter-options', internalController.listFilterOptions);
router.get('/internal/ledger/:id', internalController.getLedgerDetail);
router.post('/internal', upload.single('anh_so_quy'), internalController.create);
router.put('/internal/:id', upload.single('anh_so_quy'), internalController.update);
router.get('/active', apiSoQuyController.getActive);
router.post('/', upload.single('anh_so_quy'), apiSoQuyController.create);
router.put('/:id', upload.single('anh_so_quy'), apiSoQuyController.putId);
router.post('/trash/preview', apiSoQuyController.postTrashPreview);
router.post('/trash/move', apiSoQuyController.postTrashMove);
router.delete('/:id', apiSoQuyController.deleteId);

module.exports = router;
