'use strict';
const router = require('express').Router();
const { isAuthenticated } = require('../middlewares/auth.middleware');
const controller = require('../controllers/vatChuaXuat.controller');

router.use(isAuthenticated);
router.get('/', controller.index);
// Các API ghi dữ liệu hiện có vẫn ở /vat-chua/xuat (POST),
// /vat-chua/xuat/:id/edit (GET/POST). Không định nghĩa lại ở đây.
module.exports = router;
