(function(){
  'use strict';
  const node=document.getElementById('kvPermissionContext');
  const context=node?JSON.parse(node.textContent):null;
  const allowed=()=>!!context && (context.owner||(context.prices||[]).includes('purchase'));
  function typeOf(key){
    if(['tinh_vao_cong_no','ghi_nhan_thu_chi','vat_chua_ghi_nhan_thu_chi','hach_toan'].includes(key))return null;
    if(/thuoc_tinh|_ids?$/.test(key))return null;
    if(/gia_von|cost|profit|loi_nhuan/.test(key))return 'cost';
    if(/gia_ban|retail|sale_price/.test(key))return 'sale';
    if(/don_gia|gia_nhap|gia_tri|thanh_tien|tong_tien|giam_gia|chiet_khau|can_tra|con_no|da_tra|thanh_toan|tien_mat|chuyen_khoan|so_du/.test(key))return 'purchase';
    return null;
  }
  function payload(value){
    if(Array.isArray(value))return value.map(payload);
    if(!value||typeof value!=='object')return value;
    const result={};
    for(const [key,item] of Object.entries(value)){
      const type=typeOf(key);if(type&&!allowed(type))continue;
      if((key==='items_json'||key==='vat_chua_items')&&typeof item==='string'&&item.trim()){result[key]=JSON.stringify(payload(JSON.parse(item)));continue;}
      result[key]=payload(item);
    }
    return result;
  }
  function price(value){return !allowed('purchase')||value===null||value===undefined||value===''||!Number.isFinite(Number(value))?null:Number(value);}
  window.KVPurchaseAccess={canPrice:allowed,price,payload,priceText:(value,format)=>price(value)===null?'—':format(price(value))};
  if(!allowed('purchase'))document.body.setAttribute('data-purchase-hide-price','1');
})();
