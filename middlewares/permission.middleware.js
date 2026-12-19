const core=require('../public/javascripts/permission-core');
const policies=require('../services/permissionPolicy.service');
const data=require('../utils/permissionData');
const html=require('../utils/permissionHtml');
const publicPaths=/^\/(?:login|register|logout|auth\/logout|auth\/google(?:\/callback)?|forgot-password|verify-reset-code|resend-reset-code|reset-password|cho-phan-quyen|profile(?:\/.*)?|auth\/current-store|health)(?:\/?$)/i;
function jsonRequest(req){return /^\/api(?:\/|$)|\/api\//.test(req.path)||req.xhr||String(req.get('accept')||'').includes('application/json');}
function deny(req,res,status,message){
  res.set('Cache-Control','no-store');
  if(jsonRequest(req))return res.status(status).json({success:false,code:status===401?'AUTH_REQUIRED':'PERMISSION_DENIED',message});
  if(status===401)return res.redirect('/login?returnUrl='+encodeURIComponent(req.originalUrl));
  return res.status(status).render('phan-quyen/forbidden',{message,landing:core.landing(req.user)});
}
function attach(req,res,next){
  // A revoked store selection is session state, not an authorization grant.
  if(req.user&&req.user.phan_quyen&&req.session&&!core.storeAllowed(req.user,req.session.cua_hang_id||req.user.cua_hang_id)){
    const selected=(req.user.phan_quyen.cua_hang_ids||[])[0]||null;
    if(selected)req.session.cua_hang_id=String(selected);else delete req.session.cua_hang_id;
    req.user.cua_hang_id=selected;
  }
  const keys=new Set(core.permissions(req.user));req.permissions=keys;
  req.permissionPolicy=policies.policy(req.method,req.path,req.body,req.query);
  res.locals.can=code=>Boolean(req.user?.trang_thai==='active'&&(req.user?.vai_tro==='super_admin'||keys.has(code)||core.priceCodes[code]&&core.canPrice(req.user,core.priceCodes[code])));
  res.locals.canPrice=type=>core.canPrice(req.user,type);
  res.locals.permissionContext=req.user?{permissions:[...keys],prices:core.effectivePrices(req.user),module:req.permissionPolicy?.module||'',price:req.permissionPolicy?.price||'mixed',owner:req.user.vai_tro==='super_admin'}:null;
  if(!req.user||req.user.vai_tro==='super_admin')return require('../utils/permissionRequestContext').run(req,next);
  const context=req.permissionPolicy?.price||'mixed';
  const restrictPrices=!policies.priceAllowed(req.user,'all');
  const originalJson=res.json,originalRender=res.render;
  res.json=function(value){
    const safe=restrictPrices?data.redact(value,req.user,context):value;
    if(safe&&typeof safe.html==='string')safe.html=html.filter(safe.html,req.user,req.permissionPolicy||{});
    return originalJson.call(this,safe);
  };
  res.render=function(view,options,callback){
    if(typeof options==='function'){callback=options;options={};}
    const locals={...res.locals,...options};
    const safe=restrictPrices?data.redact(locals,req.user,context,{render:true}):locals;
    // Permission helpers are functions, not part of the serializable snapshot.
    safe.can=res.locals.can;safe.canPrice=res.locals.canPrice;safe.permissionContext=res.locals.permissionContext;
    return originalRender.call(this,view,safe,(error,markup)=>{
      if(error)return callback?callback(error):next(error);
      const filtered=html.filter(markup,req.user,req.permissionPolicy||{});
      return callback?callback(null,filtered):res.send(filtered);
    });
  };
  return require('../utils/permissionRequestContext').run(req,next);
}
function authorize(req,res,next){
  if(publicPaths.test(req.path))return next();
  if(req.path.startsWith('/phan-quyen-tai-khoan')||req.path.startsWith('/system/')){
    if(!req.user||!req.isAuthenticated())return deny(req,res,401,'Vui lòng đăng nhập lại.');
    return req.user.vai_tro==='super_admin'&&req.user.trang_thai==='active'?next():deny(req,res,403,'Chỉ Chủ hệ thống được truy cập chức năng này.');
  }
  const p=req.permissionPolicy;
  if(!p)return req.user&&req.user.vai_tro!=='super_admin'?deny(req,res,403,'Chức năng này chưa được cấp quyền truy cập.'):next();
  if(!req.user||!req.isAuthenticated())return deny(req,res,401,'Vui lòng đăng nhập lại.');
  if(req.user.trang_thai!=='active')return deny(req,res,403,'Tài khoản đã ngừng hoạt động hoặc bị khóa.');
  if(req.path==='/'&&!core.can(req.user,'tong_quan.view'))return res.redirect(core.landing(req.user));
  if(!policies.allowed(req.user,p))return deny(req,res,403,'Bạn không có quyền sử dụng chức năng này.');
  const explicit=req.session&&req.session.cua_hang_id||req.user.cua_hang_id;
  if(explicit&&!core.storeAllowed(req.user,explicit))return deny(req,res,403,'Bạn không được truy cập cửa hàng đang chọn.');
  const storePath=req.path.match(/^\/(?:api\/)?cua-hang\/(?:api\/)?([a-f\d]{24})(?:\/|$)/i);
  if(storePath&&!core.storeAllowed(req.user,storePath[1]))return deny(req,res,403,'Bạn không được truy cập cửa hàng này.');
  if(req.user.vai_tro!=='super_admin'&&Object.entries(req.query||{}).some(([key,value])=>{
    const type=data.typeForKey(key,p.price)||(['sort','sortBy','field','orderBy'].includes(key)?data.typeForKey(String(value),p.price):null);
    return value!==''&&value!=null&&type&&!policies.priceAllowed(req.user,type);
  }))return deny(req,res,403,'Bạn không có quyền lọc hoặc sắp xếp theo loại giá này.');
  const supplied=req.body&&req.body.cua_hang_id||req.query&&req.query.cua_hang_id;
  if(supplied&&!core.storeAllowed(req.user,supplied))return deny(req,res,403,'Cửa hàng yêu cầu nằm ngoài phạm vi được cấp.');
  if(!['GET','HEAD','OPTIONS'].includes(req.method)&&req.user.vai_tro!=='super_admin'){
    if(/^\/kiem-kho\/preview-ton-he-thong\/?$/.test(req.path))req.body=data.redact(req.body,req.user,'cost');
    if(Number(req.body?.ton_ban_dau||0)>0&&!core.canPrice(req.user,'cost'))return deny(req,res,403,'Ghi nhận tồn ban đầu cần quyền xem giá vốn.');
    function hasCash(value){return value&&typeof value==='object'&&Object.entries(value).some(([key,item])=>['tien_mat','chuyen_khoan','tien_tra_khach'].includes(key)?Number(item)>0:hasCash(item));}
    if(p.module!=='so_quy'&&hasCash(req.body)&&!core.can(req.user,'so_quy.create'))return deny(req,res,403,'Ghi nhận thanh toán yêu cầu quyền Thêm tại Sổ quỹ.');
    if(data.hasForbiddenPrice(req.body,req.user,p.price))return deny(req,res,403,'Vai trò hiện tại không được nhập hoặc chỉnh sửa loại giá này.');
    if(/\/import(?:\/|$)/.test(req.path)&&!policies.priceAllowed(req.user,p.price))return deny(req,res,403,'Nhập file yêu cầu quyền xem các loại giá có trong biểu mẫu.');
  }
  if(p.module==='phieu_nhap')return require('../services/purchasePermission.service').guard(req,require('../models/kiot.model')).then(()=>next(),error=>deny(req,res,error.statusCode||403,error.message));
  next();
}
module.exports={attach,authorize,deny};
