const bcrypt = require('bcrypt');
const mongoose = require('mongoose');
const { NguoiDung, CuaHang } = require('../models/kiot.model');
const NhomQuyen = require('../models/nhomQuyen.model');
const core = require('../public/javascripts/permission-core');
function fail(message,status=400){return Object.assign(new Error(message),{statusCode:status});}
function owner(actor){if(!actor||actor.trang_thai!=='active'||actor.vai_tro!=='super_admin')throw fail('Chỉ Chủ hệ thống được quản lý tài khoản và phân quyền.',403);}
function id(value){return String(value&&value._id||value||'').trim();}
function validId(value){return mongoose.isObjectIdOrHexString(id(value));}
async function ensureRoles(actor){
  owner(actor);
  for(const role of core.roles.filter(row=>!row.locked)) {
    await NhomQuyen.updateOne({ma_nhom_quyen:role.code},{$setOnInsert:{ten_nhom_quyen:role.name,mo_ta:'',quyen:core.defaults(role.code),trang_thai:'active',phien_ban:1,nguoi_tao_id:actor._id}},{upsert:true,runValidators:true});
  }
}
// Read configured rights even for blocked/inactive accounts: editing must not erase them.
const configuredPermissions = core.configuredPermissions;
function publicAccount(user){return {_id:user._id,email:user.email,ho_ten:user.ho_ten,sdt:user.sdt,trang_thai:user.trang_thai,vai_tro:user.vai_tro,
  role_code:core.role(user),quyen:configuredPermissions(user),quyen_gia:core.configuredPrices(user),default_store_id:user.cua_hang_id||null,
  cua_hang_ids:user.phan_quyen&&user.phan_quyen.cua_hang_ids||[],legacy:!user.phan_quyen,created_at:user.created_at};}
async function list(actor){
  owner(actor);await ensureRoles(actor);
  const [users,roles,stores]=await Promise.all([
    NguoiDung.find({vai_tro:{$ne:'super_admin'}}).select('email ho_ten sdt trang_thai vai_tro cua_hang_id created_at +phan_quyen').sort({created_at:-1,_id:1}).lean(),
    NhomQuyen.find({}).sort({ma_nhom_quyen:1}).lean(),
    CuaHang.find({trang_thai:'active',deleted_at:null}).setOptions({strictQuery:false}).select('ma_cua_hang ten_cua_hang').sort({ma_cua_hang:1}).lean()
  ]);
  const purchaseRoles = roles.map(role => {
    const quyen = core.storedPermissions(role.quyen);
    const prices = role.quyen_gia === undefined ? core.defaultPricePermissions(role.ma_nhom_quyen) : core.storedPrices(role.quyen_gia);
    return {...role, quyen, quyen_gia:quyen.length ? prices : []};
  });
  return {users:users.map(publicAccount),roles:purchaseRoles,stores};
}
function fields(body,creating){
  const ho_ten=String(body.ho_ten||'').trim(),sdt=String(body.sdt||'').trim(),role=String(body.ma_vai_tro||'user');
  if(!ho_ten||ho_ten.length>120)throw fail('Họ tên phải từ 1 đến 120 ký tự.');
  if(sdt.length>30||sdt&&!/^[+()\d .-]+$/.test(sdt))throw fail('Số điện thoại không hợp lệ.');
  if(!['user',...core.roles.filter(r=>!r.locked).map(r=>r.code)].includes(role))throw fail('Vai trò không hợp lệ.');
  const status=body.trang_thai||'active';if(!['active','inactive','blocked'].includes(status))throw fail('Trạng thái không hợp lệ.');
  // Scope is resolved from the header context, never from account form input.
  if(body.cua_hang_ids!==undefined||body.tat_ca_cua_hang!==undefined)throw fail('Chọn cửa hàng làm việc tại góc phải phía trên, không gửi phạm vi cửa hàng trong biểu mẫu.');
  let quyen;
  if(body.quyen!==undefined){try{quyen=core.normalize(body.quyen,{strict:true});}catch(error){throw fail(error.message);}}
  let quyen_gia;
  if(body.quyen_gia!==undefined){try{quyen_gia=core.normalizePrices(body.quyen_gia);}catch(error){throw fail(error.message);}}
  if(role==='user'&&quyen&&quyen.length)throw fail('Tài khoản chờ cấp quyền không được gán quyền chức năng.');
  if(role==='user'&&quyen_gia?.length)throw fail('Tài khoản chờ cấp quyền không được gán quyền xem giá.');
  const result={ho_ten,sdt,vai_tro:role,trang_thai:status,quyen,quyen_gia};
  if(creating){
    const email=String(body.email||'').trim().toLowerCase(),password=String(body.password||'');
    if(email.length>254||!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))throw fail('Email đăng nhập không hợp lệ.');
    if(password.length<8||Buffer.byteLength(password,'utf8')>72)throw fail('Mật khẩu phải có ít nhất 8 ký tự và không quá 72 byte.');
    if(password!==String(body.confirm_password||''))throw fail('Nhập lại mật khẩu không khớp.');
    Object.assign(result,{email,password});
  }
  return result;
}
async function snapshot(data,actor,session,context,user){
  let role=null;
  if(data.vai_tro!=='user'){
    role=await NhomQuyen.findOne({ma_nhom_quyen:data.vai_tro}).session(session).lean();
    if(!role||role.trang_thai!=='active'&&(!user||core.role(user)!==data.vai_tro))throw fail('Vai trò đang ngừng hoạt động. Vui lòng chọn vai trò khác.',409);
  }
  let quyen=data.quyen;
  // Missing rights on a same-role update preserves that user's configuration.
  if(quyen===undefined)quyen=user&&core.role(user)===data.vai_tro?configuredPermissions(user):role?core.storedPermissions(role.quyen):[];
  if(data.vai_tro==='user')quyen=[];
  let pricePermissions=data.quyen_gia;
  if(pricePermissions===undefined)pricePermissions=user&&core.role(user)===data.vai_tro?core.configuredPrices(user):role?.quyen_gia===undefined?core.defaultPricePermissions(data.vai_tro):core.storedPrices(role.quyen_gia);
  if(!quyen.length)pricePermissions=[];
  const previous=user&&user.phan_quyen;
  const globalScope=!!(previous&&previous.tat_ca_cua_hang||user&&!previous&&user.vai_tro==='admin');
  let stores=previous?(previous.cua_hang_ids||[]).map(id):user&&validId(user.cua_hang_id)?[id(user.cua_hang_id)]:[];
  let selected=user&&id(user.cua_hang_id)||null;
  if(!user||!globalScope&&!stores.length){
    const current=id(context.currentStoreId===undefined?actor.cua_hang_id:context.currentStoreId);
    if(current){
      if(!validId(current))throw fail('Cửa hàng đang chọn không hợp lệ.',409);
      const count=await CuaHang.countDocuments({_id:current,trang_thai:'active',deleted_at:null}).setOptions({strictQuery:false}).session(session);
      if(count!==1)throw fail('Cửa hàng đang chọn đã ngừng hoạt động hoặc không còn tồn tại.',409);
      stores=[current];selected=current;
    }else if(data.vai_tro!=='user')throw fail('Chọn cửa hàng làm việc tại góc phải phía trên trước khi cấp quyền.',409);
  }
  return {selected,permissions:{ma_vai_tro:data.vai_tro,nhom_quyen_id:role&&role._id||null,quyen_hieu_luc:quyen,quyen_gia:pricePermissions,
    cua_hang_ids:stores,tat_ca_cua_hang:globalScope,nhom_hoat_dong:data.vai_tro!=='user',phien_ban_nhom:role&&role.phien_ban||0,cap_nhat_luc:new Date(),cap_nhat_boi:actor._id}};
}
function checkContext(body,actor,context){
  if(body.current_store_id!==undefined&&id(body.current_store_id)!==id(context.currentStoreId===undefined?actor.cua_hang_id:context.currentStoreId))throw fail('Cửa hàng làm việc đã thay đổi. Vui lòng tải lại trang trước khi lưu tài khoản.',409);
}
async function transaction(fn){const session=await mongoose.startSession();try{let result;await session.withTransaction(async()=>{result=await fn(session);});return result;}finally{await session.endSession();}}
async function create(actor,body,context={}){
  owner(actor);const data=fields(body,true);checkContext(body,actor,context);
  const password_hash=await bcrypt.hash(data.password,12);
  return transaction(async session=>{
    if(await NguoiDung.findOne({email:data.email}).select('_id').session(session).lean())throw fail('Email này đã được sử dụng.',409);
    const binding=await snapshot(data,actor,session,context);const phan_quyen=binding.permissions;
    const [user]=await NguoiDung.create([{email:data.email,password_hash,ho_ten:data.ho_ten,sdt:data.sdt,vai_tro:data.vai_tro,trang_thai:data.trang_thai,
      cua_hang_id:binding.selected,phan_quyen,must_change_password:false}],{session});
    return publicAccount(user);
  });
}
async function update(actor,userId,body,context={}){
  owner(actor);if(!validId(userId))throw fail('Tài khoản không hợp lệ.');const data=fields(body,false);checkContext(body,actor,context);
  return transaction(async session=>{
    const user=await NguoiDung.findOne({_id:userId,vai_tro:{$ne:'super_admin'}}).select('+phan_quyen').session(session).lean();
    if(!user)throw fail('Không tìm thấy tài khoản hoặc tài khoản Chủ hệ thống được bảo vệ.',404);
    const binding=await snapshot(data,actor,session,context,user);const phan_quyen=binding.permissions,selected=binding.selected;
    const saved=await NguoiDung.findOneAndUpdate({_id:userId,vai_tro:{$ne:'super_admin'}},{$set:{ho_ten:data.ho_ten,sdt:data.sdt,vai_tro:data.vai_tro,trang_thai:data.trang_thai,cua_hang_id:selected,phan_quyen}},{new:true,session,runValidators:true}).select('+phan_quyen').lean();
    if(!saved)throw fail('Tài khoản vừa thay đổi, vui lòng tải lại.',409);
    return publicAccount(saved);
  });
}
async function updateRole(actor,code,body){
  owner(actor);if(!core.roles.some(r=>r.code===code&&!r.locked))throw fail('Vai trò này không được chỉnh sửa.',403);
  const name=String(body.ten_nhom_quyen||'').trim(),description=String(body.mo_ta||'').trim();
  if(!name||name.length>120||description.length>1000)throw fail('Kiểm tra tên vai trò và mô tả.');
  if(!['active','inactive'].includes(body.trang_thai))throw fail('Trạng thái vai trò không hợp lệ.');
  let permissions,pricePermissions;try{permissions=core.normalize(body.quyen,{strict:true});if(body.quyen_gia!==undefined)pricePermissions=core.normalizePrices(body.quyen_gia);}catch(error){throw fail(error.message);}
  if(!permissions.length)pricePermissions=[];
  const expected=Number(body.phien_ban);if(!Number.isSafeInteger(expected)||expected<1)throw fail('Thiếu phiên bản vai trò. Vui lòng tải lại.',409);
  return transaction(async session=>{
    const role=await NhomQuyen.findOneAndUpdate({ma_nhom_quyen:code,phien_ban:expected},{$set:{ten_nhom_quyen:name,mo_ta:description,quyen:permissions,...(pricePermissions===undefined?{}:{quyen_gia:pricePermissions}),trang_thai:body.trang_thai,nguoi_cap_nhat_id:actor._id},$inc:{phien_ban:1,__v:1}},{session,new:true,runValidators:true}).lean();
    if(!role)throw fail('Vai trò đã được người khác chỉnh sửa. Vui lòng tải lại.',409);
    // A role is a preset only. Existing account snapshots are independent.
    return {...role,quyen:permissions,quyen_gia:role.quyen_gia===undefined?core.defaultPricePermissions(code):core.storedPrices(role.quyen_gia)};
  });
}
module.exports={list,create,update,updateRole,ensureRoles,fields,publicAccount};
