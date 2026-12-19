const pathToRegexp=require('path-to-regexp');
const core=require('../public/javascripts/permission-core');
const entries=require('./permissionRoutes.json').map(entry=>({...entry,regexp:pathToRegexp(entry.path,[],{sensitive:false,end:true})}));
function route(method,path){return entries.find(entry=>(entry.method===method||method==='HEAD'&&entry.method==='GET')&&entry.regexp.test(path));}
function policy(method,path,body={},query={}){
  const found=route(String(method).toUpperCase(),path);if(!found)return null;
  const p={...found,requestPath:path,additional:[...found.additional]};
  if(['GET','HEAD'].includes(String(method).toUpperCase())&&require('./purchasePermission.service').isLookup(path)){p.purchaseLookup=true;p.price='purchase';}
  if(p.module==='stock_voucher'){
    const type=path.split('/')[2];p.module=({'tra-hang-nhap':'tra_hang_nhap','tra-hang-ban':'tra_hang','ban-hang':'hoa_don','hoa-don-ban':'hoa_don','kiem-kho':'kiem_kho','xuat-huy':'xuat_huy','xuat-noi-bo':'xuat_noi_bo','phan-bo':'hang_hoa','dieu-chinh':'hang_hoa'})[type]||'phieu_nhap';
    p.price=['phieu_nhap','tra_hang_nhap'].includes(p.module)?'purchase':['hoa_don','tra_hang'].includes(p.module)?'sale':'cost';
  }
  if(/\/don-hang\/tong-hop\/(?:invoice|return)/.test(path))p.module=path.includes('/return')?'tra_hang':'hoa_don';
  if(/\/hang-hoa\/[^/]+\/gia\/?$/.test(path))p.price='sale';
  if(p.module==='address')p.module=(body.loai_doi_tuong||query.loai_doi_tuong)==='nha_cung_cap'?'nha_cung_cap':'khach_hang';
  if(/\/kho\/phan-loai/.test(path)&&(body.nguon_thao_tac||query.nguon_thao_tac)==='phieu_nhap'){p.module='phieu_nhap';p.price='purchase';}
  if(/\/api\/phieu-nhap\/.*chi-tiet-xuat-huy|\/api\/phieu-nhap\/con-hang-xuat-huy/.test(path)){p.module='xuat_huy';p.price='cost';}
  if(/\/cua-hang\/[^/]+\/(?:warehouse|kho)|\/cua-hang\/api\/[^/]+\/warehouses/.test(path))p.module='kho';
  if(/^\/kiem-kho\/(?:preview-ton-he-thong|in-ton-he-thong-preview)(?:\/|$)/.test(path)){p.download=false;p.financial=false;}
  const customerTab=path.match(/\/khach-hang\/api\/[^/]+\/(orders|invoices|returns|vat-chua)(?:\/|$)/);
  if(customerTab)p.additional.push(({orders:'don_hang',invoices:'hoa_don',returns:'tra_hang','vat-chua':'vat_chua'})[customerTab[1]]+'.view');
  if(/\/nha-cung-cap\/api\/[^/]+\/(?:purchase|tab\/history)/.test(path))p.additional.push('phieu_nhap.view');
  if(/\/nha-cung-cap\/api\/[^/]+\/tab\/vat-chua/.test(path))p.additional.push('vat_chua.view');
  if(/\/tab\/debt|\/debts$/.test(path))p.financial=true;
  if(p.action!=='view'&&/internal-ledger|container-ledger/.test(path))p.additional.push('so_quy.create');
  if(p.action!=='view'&&/\/nhap-hang\/tong-hop\/[^/]+\/return$/.test(path))p.additional.push('tra_hang_nhap.create');
  if(p.action!=='view'&&/container-returns/.test(path))p.additional.push('vat_chua.create');
  if(/\/xac-nhan-giao$/.test(path))p.additional.push('hoa_don.create');
  p.priceWrite=['tra_hang_nhap','don_hang','hoa_don','tra_hang'].includes(p.module)&&
    (p.action==='create'&&!/copy|duplicate/.test(path)||p.action==='update'&&(/\/(save|edit)$/.test(path)||['PUT','PATCH'].includes(p.method)&&/\/detail$|\/tra-hang\/[^/]+$/.test(path)));
  p.key=p.module+'.'+p.action;
  return p;
}
function priceAllowed(user,type){return type==='all'||type==='mixed'?['sale','purchase','cost'].every(t=>core.canPrice(user,t)):core.canPrice(user,type);}
function allowed(user,p){
  if(!user||user.trang_thai!=='active'||!p)return false;
  if(user.vai_tro==='super_admin')return true;
  if(p.owner)return false;
  if(p.purchaseLookup&&require('./purchasePermission.service').canLookup(user))return true;
  if(p.module==='lookup')return core.permissions(user).length>0;
  if(p.method==='GET'&&/^\/api\/(?:kho(?:\/[^/]+)?|cua-hang\/[^/]+\/kho)$/.test(p.requestPath||p.path)&&['hang_hoa','phieu_nhap','tra_hang_nhap','kiem_kho','don_hang','hoa_don','tra_hang','xuat_noi_bo','xuat_huy'].some(m=>core.can(user,m+'.view')))return true;
  if(p.method==='GET'&&/^\/api\/nha-cung-cap\/[^/]+\/hang-hoa$/.test(p.requestPath||p.path)&&['phieu_nhap','tra_hang_nhap','xuat_huy'].some(m=>core.can(user,m+'.view')))return true;
  // Lookup endpoints expose no ledger entries; users creating documents need the book selector.
  if(/\/api\/so-quy\/(active|internal\/active)$/.test(p.requestPath||p.path)&&['phieu_nhap','tra_hang_nhap','don_hang','hoa_don','tra_hang','vat_chua'].some(m=>core.can(user,m+'.create')||core.can(user,m+'.update')))return priceAllowed(user,'sale')||priceAllowed(user,'purchase');
  return core.can(user,p.module+'.view')&&core.can(user,p.key)&&p.additional.every(k=>core.can(user,k))&&(!(p.download||p.financial||p.priceWrite)||priceAllowed(user,p.price));
}
module.exports={entries,route,policy,allowed,priceAllowed};
