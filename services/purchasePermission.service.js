'use strict';
const core = require('../public/javascripts/permission-core');
const id = value => String(value?._id || value || '').trim();
const valid = value => /^[a-f\d]{24}$/i.test(id(value));
function error(message,statusCode=403){return Object.assign(new Error(message),{status:statusCode,statusCode});}
function storeFilter(storeId){return {$or:[{cua_hang_id:storeId},{cua_hang_id:null}]};}
async function guard(req, models){
  if(req.permissionPolicy?.module!=='phieu_nhap'||core.viewScope(req.user,'phieu_nhap')!=='own')return;
  const store=id(req.session?.cua_hang_id||req.user?.cua_hang_id),user=id(req.user);
  if(!valid(store)||!valid(user))throw error('Chưa có phạm vi cửa hàng hoặc tài khoản hợp lệ.');
  const targets=[];
  const path=req.path;
  let match=path.match(/^\/(?:api\/)?nhap-hang\/(tong-hop\/)?([a-f\d]{24})(?:\/|$)/i);
  if(match)targets.push([match[1]?'PhieuNhapTongHop':'PhieuNhap',match[2]]);
  match=path.match(/^\/nhap-hang\/api\/([a-f\d]{24})(?:\/|$)/i);
  if(match){
    const group=req.query?.kind==='group' && /\/list-detail\/?$/i.test(req.path);
    targets.push([group?'PhieuNhapTongHop':'PhieuNhap',match[1]]);
  }
  match=path.match(/^\/(?:phieu-nhap|nha-cung-cap\/api\/[^/]+\/purchase)\/([a-f\d]{24})(?:\/|$)/i);
  if(match)targets.push(['PhieuNhap',match[1]]);
  for(const source of [req.body,req.query]){
    if(!source)continue;
    if(valid(source.group))targets.push(['PhieuNhapTongHop',id(source.group)]);
    for(const key of ['phieu_nhap_id','purchase','purchase_id','purchaseId','copy_from','phieu_nhap_ids','phieu_nguon_ids','ids']){
      let values=source[key];if(values===undefined)continue;
      if(typeof values==='string'&&values.startsWith('[')){try{values=JSON.parse(values);}catch(_){throw error('Danh sách phiếu không hợp lệ.',400);}}
      for(const value of Array.isArray(values)?values:[values])if(valid(value))targets.push(['PhieuNhap',id(value)]);
    }
  }
  for(const name of ['PhieuNhap','PhieuNhapTongHop']){
    const ids=[...new Set(targets.filter(row=>row[0]===name).map(row=>row[1]))];if(!ids.length)continue;
    const rows=await models[name].find({_id:{$in:ids},cua_hang_id:store,nguoi_tao_id:user}).select('_id phieu_nguon_ids').lean();
    if(rows.length!==ids.length)throw error('Bạn chỉ được truy cập phiếu nhập do chính tài khoản mình tạo.');
    if(name==='PhieuNhapTongHop'){
      const sources=[...new Set(rows.flatMap(row=>row.phieu_nguon_ids||[]).map(id))];
      const count=await models.PhieuNhap.countDocuments({_id:{$in:sources},cua_hang_id:store,nguoi_tao_id:user});
      if(count!==sources.length)throw error('Phiếu tổng hợp có phiếu nguồn nằm ngoài phạm vi được xem.');
    }
  }
}
function rawItems(body){let value=body.items_json??body.items;if(typeof value==='string'){try{value=JSON.parse(value);}catch(_){throw error('Danh sách hàng hóa không hợp lệ.',400);}}return Array.isArray(value)?value:[];}
function missing(value){return value===undefined||value===null||value==='';}
async function prepareCreate(body,storeId,models,session){
  const items=rawItems(body),ids=[...new Set(items.map(row=>id(row.hang_hoa_id)))];
  if(ids.some(value=>!valid(value)))throw error('Hàng hóa không hợp lệ.',400);
  const query=models.HangHoa.find({_id:{$in:ids},trang_thai:'active',...storeFilter(storeId)}).select('_id gia_nhap_cuoi gia_von');
  if(session)query.session(session);const products=await query.lean(),byId=new Map(products.map(row=>[id(row),row]));
  if(products.length!==ids.length)throw error('Hàng hóa không thuộc cửa hàng hoặc đã ngừng hoạt động.',400);
  for(const row of items){
    if(!missing(row.don_gia_nhap??row.don_gia))continue;
    const product=byId.get(id(row.hang_hoa_id)),price=product.gia_nhap_cuoi??product.gia_von;
    if(missing(price)||!Number.isFinite(Number(price))||Number(price)<0)throw error('Có hàng hóa chưa có đơn giá nhập mặc định. Vui lòng nhờ tài khoản được cấp quyền xem giá nhập bổ sung.',400);
    row.don_gia_nhap=row.don_gia=Number(price);
    for(const info of [row.lo_info,row.lot_info])if(info){
      info.don_gia_nhap=Number(price);
      for(const variant of info.quy_cach_items||[])if(missing(variant.don_gia_nhap))variant.don_gia_nhap=Number(price);
    }
  }
  return {...body,items,items_json:JSON.stringify(items)};
}
function preserveHiddenPrices(body,loaded){
  const old=loaded.ticket.toObject?loaded.ticket.toObject():loaded.ticket,byId=new Map(loaded.items.map(row=>[id(row),row.toObject?row.toObject():row]));
  const result={...body};
  // The restricted edit form omits the linked container valuation and payment.
  for (const key of Object.keys(result)) if (key.startsWith('vat_chua_')) delete result[key];
  for(const key of ['giam_gia','kieu_giam_gia','can_tra_ncc'])if(missing(result[key]))result[key]=old[key];
  result.items=(body.items||[]).map(raw=>{
    const before=byId.get(id(raw));if(!before)return raw;
    const next={...raw,don_gia_nhap:before.don_gia_nhap,giam_gia_dong:before.giam_gia_dong,kieu_giam_gia_dong:before.kieu_giam_gia_dong};
    if(raw.lot_info){
      const oldVariants=before.lot_info?.quy_cach_items||[];
      next.lot_info={...raw.lot_info,don_gia_nhap:before.don_gia_nhap,quy_cach_items:(raw.lot_info.quy_cach_items||[]).map(row=>({...row,don_gia_nhap:oldVariants.find(item=>item.ten_quy_cach===row.ten_quy_cach)?.don_gia_nhap??before.don_gia_nhap}))};
    }
    return next;
  });
  return result;
}
module.exports={storeFilter,guard,prepareCreate,preserveHiddenPrices,rawItems};
