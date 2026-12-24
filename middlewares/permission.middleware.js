const core=require('../public/javascripts/permission-core');
const policies=require('../services/permissionPolicy.service');
const data=require('../utils/permissionData');
const html=require('../utils/permissionHtml');
const publicPaths=/^\/(?:login|register|logout|auth\/logout|auth\/google(?:\/callback)?|forgot-password|verify-reset-code|resend-reset-code|reset-password|cho-phan-quyen|profile(?:\/(?:api|update|change-password|skip-password-change))?|auth\/current-store|healthz?)(?:\/?$)/i;
function jsonRequest(req) {
  return /(?:^|\/)api(?:\/|$)/i.test(req.path) || req.xhr ||
    (req.permissionPolicy && (!['GET','HEAD'].includes(req.method) || /\/detail\/?$/i.test(req.path))) ||
    String(req.get('accept') || '').includes('application/json');
}
function deny(req,res,status,message){
  res.set('Cache-Control','no-store');
  if(jsonRequest(req))return res.status(status).json({success:false,code:status===401?'AUTH_REQUIRED':'PERMISSION_DENIED',message});
  if(status===401)return res.redirect('/login?returnUrl='+encodeURIComponent(req.originalUrl));
  return res.status(status).render('phan-quyen/forbidden',{message,landing:core.landing(req.user)});
}
function attach(req,res,next){
  // A revoked store selection is session state, not an authorization grant.
  if (req.user?.phan_quyen && req.session && !core.storeAllowed(req.user,req.session.cua_hang_id || req.user.cua_hang_id)) {
    req.revokedStore = !!req.session.cua_hang_id;
    const selected=(req.user.phan_quyen.cua_hang_ids||[])[0]||null;
    if(selected)req.session.cua_hang_id=String(selected);else delete req.session.cua_hang_id;
    req.user.cua_hang_id=selected;
  }
  const coreContext = require('../utils/permissionRequestContext');
  const policy = policies.policy(req.method,req.path);
  if (req.user) res.set('Cache-Control','private, no-store');
  res.locals.user = req.user || null;
  req.permissionPolicy = policy;
  res.locals.can = code => core.can(req.user,code);
  res.locals.permissionContext = null;
  if (!policy || !req.user) return coreContext.run(req,next);
  const owner = req.user.vai_tro === 'super_admin';
  const prices = core.effectivePrices(req.user);
  res.locals.canPrice = () => prices.includes('purchase');
  res.locals.permissionContext = {
    permissions:core.permissions(req.user), prices, module:policy.module, price:policy.price, owner
  };
  if (owner) return coreContext.run(req,next);
  const context=policy.price;
  const restrictPrices=!prices.length;
  const originalJson=res.json,originalRender=res.render;
  res.json=function(value){
    if (policy.lookup === 'books' && Array.isArray(value?.items)) {
      // Only the fields needed by the payment selectors, never balances or bank details.
      const items=value.items.map(({_id,ten_so_quy,loai_so_quy,mac_dinh,trang_thai}) =>
        ({_id,ten_so_quy,loai_so_quy,mac_dinh,trang_thai}));
      return originalJson.call(this,{success:value.success,items});
    }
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
  return coreContext.run(req,next);
}
function authorize(req,res,next){
  if(publicPaths.test(req.path))return next();
  if (!req.user || !req.isAuthenticated()) return deny(req,res,401,'Vui lòng đăng nhập lại.');
  if (req.user.trang_thai !== 'active') return deny(req,res,403,'Tài khoản đã ngừng hoạt động hoặc bị khóa.');
  if (/^\/(?:phan-quyen-tai-khoan|system)(?:\/|$)/i.test(req.path)) {
    return req.user.vai_tro === 'super_admin' ? next() : deny(req,res,403,'Chỉ Chủ hệ thống được truy cập chức năng này.');
  }
  if (!core.hasAppAccess(req.user)) {
    if (!jsonRequest(req) && req.method === 'GET') return res.redirect('/cho-phan-quyen');
    return deny(req,res,403,'Tài khoản đang chờ cấp quyền.');
  }
  const explicit=req.session&&req.session.cua_hang_id||req.user.cua_hang_id;
  if(explicit&&!core.storeAllowed(req.user,explicit))return deny(req,res,403,'Bạn không được truy cập cửa hàng đang chọn.');
  const storePath=req.path.match(/^\/(?:api\/)?cua-hang\/(?:api\/)?([a-f\d]{24})(?:\/|$)/i);
  if(storePath&&!core.storeAllowed(req.user,storePath[1]))return deny(req,res,403,'Bạn không được truy cập cửa hàng này.');
  const supplied=req.body&&req.body.cua_hang_id||req.query&&req.query.cua_hang_id;
  if(supplied&&!core.storeAllowed(req.user,supplied))return deny(req,res,403,'Cửa hàng yêu cầu nằm ngoài phạm vi được cấp.');
  const p = req.permissionPolicy;
  if (req.user.vai_tro === 'super_admin') return next();
  if (req.path === '/' && ['GET','HEAD'].includes(req.method) && !jsonRequest(req))
    return res.redirect(core.landing(req.user));
  if (req.revokedStore && !['GET','HEAD'].includes(req.method))
    return deny(req,res,403,'Quyền cửa hàng đã thay đổi. Vui lòng tải lại trang trước khi lưu.');
  if (!p) return deny(req,res,403,'Tài khoản chưa được cấp quyền truy cập chức năng này.');
  if (!policies.allowed(req.user,p)) return deny(req,res,403,'Bạn không có quyền thực hiện thao tác này trên phiếu nhập.');
  if (!policies.priceAllowed(req.user)) {
    const filtersPrice = Object.entries(req.query || {}).some(([key,value]) => {
      const field = ['sort','sortBy','field','orderBy'].includes(key) ? String(value) : key;
      return value !== '' && value != null && (['warnOnly','warnMinDays'].includes(key) || data.typeForKey(field,p.price));
    });
    if (filtersPrice) return deny(req,res,403,'Bạn không được lọc hoặc sắp xếp theo giá nhập.');
    if (!['GET','HEAD','OPTIONS'].includes(req.method) && data.hasForbiddenPrice(req.body,req.user,p.price))
      return deny(req,res,403,'Bạn không có quyền nhập hoặc chỉnh sửa giá trên phiếu nhập.');
  }
  if (core.viewScope(req.user,'phieu_nhap') !== 'own') return next();
  return require('../services/purchasePermission.service').guard(req,require('../models/kiot.model'))
    .then(() => next(), error => error.statusCode === 403 || error.statusCode === 400
      ? deny(req,res,error.statusCode,error.message) : next(error));
}
module.exports={attach,authorize,deny};
