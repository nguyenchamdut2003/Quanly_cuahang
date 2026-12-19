const crypto = require('node:crypto');
const service = require('../services/accountPermission.service');
const core = require('../public/javascripts/permission-core');
function fail(res,error){return res.status(error.code===11000?409:error.statusCode||500).json({success:false,message:error.code===11000?'Email này đã được sử dụng.':error.statusCode?error.message:'Không thể lưu thay đổi. Vui lòng thử lại.'});}
function context(req){return {currentStoreId:req.currentStore?._id||req.session?.cua_hang_id||req.user?.cua_hang_id||null};}
exports.index=async(req,res,next)=>{
  try{
    const data=await service.list(req.user);
    if(!req.session.permissionCsrf)req.session.permissionCsrf=crypto.randomBytes(32).toString('hex');
    res.set('Cache-Control','no-store');
    res.render('phan-quyen/index',{...data,defaultStore:data.stores.find(store=>String(store._id)===String(context(req).currentStoreId))||null,modules:core.modules,rolesCatalog:core.roles,pricePolicy:core.pricePolicy,csrf:req.session.permissionCsrf});
  }catch(error){next(error);}
};
exports.csrf=(req,res,next)=>{
  const supplied=String(req.get('x-csrf-token')||''),expected=String(req.session&&req.session.permissionCsrf||'');
  if(!expected||Buffer.byteLength(supplied)!==Buffer.byteLength(expected)||!crypto.timingSafeEqual(Buffer.from(supplied),Buffer.from(expected)))return res.status(403).json({success:false,message:'Phiên biểu mẫu không hợp lệ. Vui lòng tải lại trang.'});
  next();
};
exports.create=async(req,res)=>{try{return res.status(201).json({success:true,message:'Đã tạo tài khoản.',data:await service.create(req.user,req.body||{},context(req))});}catch(error){return fail(res,error);}};
exports.update=async(req,res)=>{try{return res.json({success:true,message:'Đã cập nhật tài khoản.',data:await service.update(req.user,req.params.id,req.body||{},context(req))});}catch(error){return fail(res,error);}};
exports.updateRole=async(req,res)=>{try{return res.json({success:true,message:'Đã cập nhật quyền mặc định của vai trò. Quyền riêng của các tài khoản được giữ nguyên.',data:await service.updateRole(req.user,req.params.code,req.body||{})});}catch(error){return fail(res,error);}};
