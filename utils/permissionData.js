const policy=require('../services/permissionPolicy.service');
function typeForKey(key,context){
  const name=String(key).replace(/([a-z])([A-Z])/g,'$1_$2').toLowerCase();
  if(['tinh_vao_cong_no','ghi_nhan_thu_chi','vat_chua_ghi_nhan_thu_chi','hach_toan'].includes(name))return null;
  if(/thuoc_tinh|ten_gia_tri|_ids?$/.test(name))return null;
  if(['vat_chua_items','vat_chua_lines','vat_chua_request_key','vat_chua_che_do_ghi_so','vat_chua_so_luong','payment_v2'].includes(name))return null;
  if(['order_total','tong_cong','tong_phai_tra','tong_thanh_toan'].includes(name))return context;
  if(/gia_von|cost|capital|profit|loi_nhuan|loi_lo|lai_lo|gia_tri_ton|inventory_value/.test(name))return 'cost';
  if(/gia_.*nhap|purchase_price|supplier_price|gia_tra_ncc|debt_supplier/.test(name))return 'purchase';
  if(/gia_.*ban|retail_price|selling_price|sale_price|gia_tra_khach|debt_customer|^gia_co_dinh$|^gia_thi_truong$|^gia_mac_dinh$|^loai_gia$/.test(name))return 'sale';
  if(/(^|_)(price|prices|amount|payment|payments|paid|payable|due|refund|cash|bank|discount|discounts|debt|debts|balance|salary|revenue|fee|phi|cod|money|gia|tien|thanh_toan|thanh_tien|doanh_thu)(_|$)|don_gia|so_du|du_no|du_co|con_no|can_tra|da_tra|can_thu|da_thu|tong_thu|tong_chi|tien_mat|chuyen_khoan|total_amount|tong_da_nhap|tong_du_kien|cong_no|gia_tri(?!_thuoc_tinh)|giam_gia|chiet_khau/.test(name))return context||'mixed';
  return null;
}
function redact(value,user,context='mixed',options={},seen=new WeakMap()){
  if(value==null||typeof value!=='object'||value instanceof Date||Buffer.isBuffer(value))return value;
  if(options.showPrice===undefined)options={...options,showPrice:policy.priceAllowed(user)};
  if(value._bsontype)return value;
  if(seen.has(value))return seen.get(value);
  if(typeof value.toObject==='function')value=value.toObject();
  const out=Array.isArray(value)?[]:{};seen.set(value,out);
  for(const [key,item]of Object.entries(value)){
    if(['password_hash','password','confirm_password','google_id','permissionCsrf'].includes(key))continue;
    // EJS helpers such as fmtMoney are callable even when price fields are redacted.
    if(options.render && typeof item==='function'){out[key]=item;continue;}
    const attributeValue=(key==='gia_tri'||key==='value')&&(value.thuoc_tinh_id||value.gia_tri_thuoc_tinh_id||typeof item==='string');
    const paginationTotal=key==='total'&&('items'in value||'rows'in value||'page'in value||'totalPages'in value);
    const aliasMoney=!paginationTotal&&['total','value','values','netRevenue','todaySale','todayReturn'].includes(key)?context:null;
    const type=attributeValue?null:typeForKey(key,context)||aliasMoney;
    if(type&&!options.showPrice){
      if(options.render)out[key]=typeof item==='number'?null:Array.isArray(item)?[]:typeof item==='object'?{}:'';
      continue;
    }
    out[key]=redact(item,user,type||context,options,seen);
  }
  return out;
}
function hasForbiddenPrice(body,user,context){
  if(!body||typeof body!=='object')return false;
  return Object.entries(body).some(([key,value])=>{
    if(['ghi_chu','mo_ta','ten_hang','ten_lo'].includes(key))return false;
    if(key==='vat_chua_che_do_ghi_so' && value && value!=='none')return true;
    if(['vat_chua_ghi_nhan_thu_chi','ghi_nhan_thu_chi'].includes(key) && [true,1,'true','1'].includes(value))return true;
    const type=typeForKey(key,context);
    if(typeof value==='string'&&['items_json','items','chi_tiet_thanh_toan','vat_chua_items','vat_chua_thanh_toan'].includes(key)){
      try{if(hasForbiddenPrice(JSON.parse(value),user,context))return true;}catch(_){return true;}
    }
    return !!type&&!policy.priceAllowed(user,type)&&value!==undefined&&value!==null&&value!==''||hasForbiddenPrice(value,user,type||context);
  });
}
module.exports={redact,typeForKey,hasForbiddenPrice};
