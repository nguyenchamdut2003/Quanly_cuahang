const router=require('express').Router();
const {isLoggedInActive,isSuperAdmin}=require('../middlewares/auth.middleware');
const controller=require('../controllers/accountPermission.controller');
router.use(isLoggedInActive,isSuperAdmin);
router.get('/',controller.index);
router.post('/accounts',controller.csrf,controller.create);
router.put('/accounts/:id',controller.csrf,controller.update);
router.put('/roles/:code',controller.csrf,controller.updateRole);
module.exports=router;
