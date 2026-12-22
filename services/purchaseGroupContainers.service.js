'use strict';
const crypto = require('node:crypto');
const M = require('../models/kiot.model');
const Ledger = require('../models/giaoDichSoQuyNoiBo.model');
const linked = require('./vatChuaLinkedMoney.service');
const internal = require('./giaoDichSoQuyNoiBo.service');
const {parsePurchaseContainers, lineSignature} = require('./purchaseContainers.service');
const {acquirePurchaseGroupMutationLock} = require('./purchaseGroup.service');
const {lockWarehouseForWrite} = require('./warehouseWriteGuard.service');
const ref = v => String(v?._id || v || '');
const valid = v => /^[a-f0-9]{24}$/i.test(ref(v));
const fail = (msg,status=400) => Object.assign(new Error(msg),{status});
const TYPE = 'phieu_nhap_tong_hop';
const live = row => row.trang_thai==='active' && row.trang_thai_du_lieu!=='inactive' && !row.deleted_at;
const active = {trang_thai:'active',trang_thai_du_lieu:{$ne:'inactive'},deleted_at:null};
const scoped = (q,s) => s ? q.session(s) : q;
async function group(groupId,storeId,session) {
  if (!valid(groupId)||!valid(storeId)) throw fail('Phiếu tổng hợp hoặc cửa hàng không hợp lệ.');
  const g=await scoped(M.PhieuNhapTongHop.findOne({_id:groupId,cua_hang_id:storeId}),session).lean();
  if(!g) throw fail('Không tìm thấy phiếu tổng hợp.',404);
  return g;
}
async function imports(g,session,all=false){
  const sources=await scoped(M.PhieuNhap.find({_id:{$in:g.phieu_nguon_ids},cua_hang_id:g.cua_hang_id}),session).select('trang_thai trang_thai_du_lieu deleted_at').lean();
  const ids=sources.filter(s=>all||s.trang_thai==='completed'&&s.trang_thai_du_lieu!=='inactive'&&!s.deleted_at).map(s=>s._id);
  return scoped(M.NhapVatChua.find({cua_hang_id:g.cua_hang_id,source_type:'phieu_nhap',source_id:{$in:ids},...(all?{}:active)}),session).lean();
}
function summarize(incoming, outgoing){
  const rows=new Map();
  function add(items,field){for(const i of items||[]){const id=ref(i.vat_chua_id);if(!id)continue;const r=rows.get(id)||{id,name:i.ten_vat_chua||i.ma_vat_chua||id,received:0,returned:0,amount:0};r[field]+=Number(i.so_luong||0);if(field==='received')r.amount+=Number(i.so_luong||0)*Number(i.don_gia_giao_dich||0);rows.set(id,r);}}
  incoming.filter(live).forEach(d=>add(d.items,'received'));outgoing.filter(live).forEach(d=>add(d.items,'returned'));
  return [...rows.values()].map(r=>({...r,remaining:r.received-r.returned,price:r.received?Math.round(r.amount/r.received):0}));
}
async function movements(g,received,forLedger=false){
  const headers=await M.PhieuTraHangNhap.find({cua_hang_id:g.cua_hang_id,phieu_nhap_id:{$in:g.phieu_nguon_ids}}).select('_id trang_thai trang_thai_du_lieu deleted_at').lean();
  const headerMap=new Map(headers.map(h=>[ref(h._id),h]));
  const docIds=received.map(d=>d._id), receivedIds=new Set(docIds.map(ref));
  const docs=await M.XuatVatChua.find({cua_hang_id:g.cua_hang_id,$or:[{source_type:TYPE,source_id:g._id},{source_type:'phieu_tra_hang_nhap',source_id:{$in:headers.map(h=>h._id)}},{source_type:'independent_return','return_allocations.movement_id':{$in:docIds}},{source_type:'manual',loai_xuat:'tra_hang_nhap',source_id:{$in:docIds}}]}).sort({created_at:-1}).lean();
  return docs.map(d=>{
    if(d.deleted_at||d.trang_thai_du_lieu==='inactive')d={...d,trang_thai:'cancelled'};
    if(d.source_type==='phieu_tra_hang_nhap'){const h=headerMap.get(ref(d.source_id));if(!h||h.trang_thai!=='completed'||h.trang_thai_du_lieu==='inactive'||h.deleted_at)d={...d,trang_thai:'cancelled'};}
    // Count only the portion assigned to imports in this group. The actual
    // shipment and its value remain unchanged on the THN and supplier account.
    const allocatedReturn = d.source_type === 'phieu_tra_hang_nhap' && typeof d.tu_dong_phan_bo === 'boolean';
    if (!forLedger && (d.source_type === 'independent_return' || allocatedReturn)) {
      const priced = d.source_type === 'independent_return' && d.return_allocations?.length
        && d.return_allocations.every(a => a.don_gia_giao_dich != null);
      const itemKey = item => ref(item.vat_chua_id) + (priced ? ':' + item.don_gia_giao_dich : '');
      const quantities = new Map();
      for (const a of d.return_allocations || []) {
        if (!receivedIds.has(ref(a.movement_id)) || !a.so_luong) continue;
        const key = itemKey(a);
        quantities.set(key, (quantities.get(key) || 0) + Number(a.so_luong));
      }
      const items = (d.items || []).filter(i => quantities.has(itemKey(i))).map(i => {
        const qty = quantities.get(itemKey(i));
        return { ...i, so_luong: qty, thanh_tien_giao_dich: qty * Number(i.don_gia_giao_dich || 0) };
      });
      if (!items.length) return null;
      d = { ...d, items, tong_so_luong: items.reduce((sum, i) => sum + i.so_luong, 0) };
    }
    return d;
  }).filter(Boolean);
}
async function history(groupId,storeId){
  const g=await group(groupId,storeId);const received=await imports(g);const outgoing=await movements(g,received);
  const ambiguous=await M.XuatVatChua.exists({cua_hang_id:storeId,doi_tuong_type:'nha_cung_cap',doi_tuong_id:g.nha_cung_cap_id,source_type:'manual',loai_xuat:'tra_hang_nhap',source_id:null,...active});
  const catalog=await M.VatChua.find({cua_hang_id:storeId,trang_thai:'active'}).select('ten_vat_chua ma_vat_chua so_luong_ton').lean();
  return {rows:summarize(received,outgoing),history:outgoing,catalog,warning:ambiguous?'Có lượt trả thủ công chưa xác định nguồn; số đối chiếu chỉ gồm các lượt đã xác định.':'',allowed:g.trang_thai==='active'&&received.length>0};
}
async function ledgerHistory(groupId,storeId){
  const g=await group(groupId,storeId);const received=await imports(g,null,true);const outgoing=await movements(g,received,true);
  const docs=new Map([...received,...outgoing].map(d=>[ref(d._id),d]));
  const rows=await Ledger.find({cua_hang_id:storeId,$or:[{source_type:'nhap_vat_chua',source_id:{$in:received.map(d=>d._id)}},{source_type:'xuat_vat_chua',source_id:{$in:outgoing.map(d=>d._id)}}]}).populate('so_quy_noi_bo_id','ten_so_quy').populate('nguoi_tao_id','ho_ten username').sort({ngay_giao_dich:-1}).lean();
  return {history:rows.map(r=>{const items=(docs.get(ref(r.source_id))?.items||[]).map(i=>({...i,thanh_tien_giao_dich:Number(i.so_luong)*Number(i.don_gia_giao_dich||0)}));const sum=items.reduce((n,i)=>n+i.thanh_tien_giao_dich,0);return {...r,items,items_total:sum,items_match:items.length?sum===r.gia_tri:null};})};
}
async function create({groupId,storeId,userId,data}, {session: outerSession, returnGroup} = {}){
  if(!valid(userId))throw fail('Vui lòng đăng nhập.',403);
  const p=parsePurchaseContainers(data,{allowInternalBook:true});
  if(!p.isMulti||!p.hasItems)throw fail('Vui lòng chọn vật chứa cần trả.');
  const key=String(data.request_key||'');
  if(!returnGroup && !/^[a-zA-Z0-9_-]{16,100}$/.test(key))throw fail('Mã yêu cầu không hợp lệ.');
  if(returnGroup && (!outerSession || !outerSession.inTransaction() || !valid(returnGroup._id) || ref(returnGroup.phieu_nhap_tong_hop_id)!==ref(groupId) || ref(returnGroup.cua_hang_id)!==ref(storeId)))throw fail('Phiếu trả tổng hợp không hợp lệ.');
  const requestKey=returnGroup?'thg:'+ref(returnGroup._id):'gpn:'+ref(groupId)+':'+key;
  const hash=crypto.createHash('sha256').update(JSON.stringify([ref(groupId),lineSignature(p.lines),p.mode,p.bookId,p.payment])).digest('hex');
  if(!outerSession){if(p.mode==='noi_bo')await internal.ensureReady();await M.XuatVatChua.init();}
  const write=async session=>{
    if(!returnGroup)await acquirePurchaseGroupMutationLock(storeId,session);
    const g=await group(groupId,storeId,session);
    const old=await M.XuatVatChua.findOne({cua_hang_id:storeId,return_request_key:requestKey}).session(session).lean();
    if(old){if(old.return_payload_hash!==hash||old.source_type!==TYPE||ref(old.source_id)!==ref(groupId)||!live(old))throw fail('Mã yêu cầu đã sử dụng hoặc chứng từ không còn hiệu lực.',409);return old;}
    if(g.trang_thai!=='active')throw fail('Phiếu tổng hợp đã tách.',409);
    if(!returnGroup && !(await imports(g,session)).length)throw fail('Phiếu tổng hợp chưa có chứng từ nhập vật chứa còn hiệu lực.');
    await lockWarehouseForWrite({warehouseId:g.kho_id,storeId,session,connection:M.Kho.db});
    const party=await M.NhaCungCap.findOne({_id:g.nha_cung_cap_id,$or:[{cua_hang_id:storeId},{cua_hang_id:null}],trang_thai:'active',deleted_at:null}).session(session).lean();
    if(!party)throw fail('Nhà cung cấp không hợp lệ hoặc đã ngừng sử dụng.');
    const ids=p.lines.map(i=>i.vat_chua_id);
    const stock=await M.VatChua.find({_id:{$in:ids},cua_hang_id:storeId,trang_thai:'active'}).session(session).lean();
    const map=new Map(stock.map(s=>[ref(s._id),s]));
    for(const i of p.lines){const s=map.get(i.vat_chua_id);if(!s||Number(s.so_luong_ton||0)<i.so_luong)throw fail('Tồn vật chứa không đủ: '+(s?.ten_vat_chua||i.vat_chua_id));}
    if(p.mode==='noi_bo')await internal.assertActiveBook(p.bookId,session);
    if(p.recognizeCash)await linked.validateLinkedPayment(p.payment,storeId,'thu',p.total,session);
    const costs=await require('./vatChuaImport.service').loadAverageCostByVatChuaIds(storeId,ids,session);
    const items=p.lines.map(i=>{const s=map.get(i.vat_chua_id),cost=Math.max(0,Number(costs[i.vat_chua_id]||0));return {...i,ma_vat_chua:s.ma_vat_chua,ten_vat_chua:s.ten_vat_chua,gia_von:cost,thanh_tien:Math.round(cost*i.so_luong),thanh_tien_giao_dich:i.so_luong*i.don_gia_giao_dich};});
    const totalCost=items.reduce((n,i)=>n+i.thanh_tien,0);if(!Number.isSafeInteger(totalCost))throw fail('Giá vốn vật chứa vượt giới hạn.');
    for(const i of [...items].sort((a,b)=>a.vat_chua_id.localeCompare(b.vat_chua_id))){const result=await M.VatChua.updateOne({_id:i.vat_chua_id,cua_hang_id:storeId,trang_thai:'active',so_luong_ton:{$gte:i.so_luong}},{$inc:{so_luong_ton:-i.so_luong}},{session});if(result.modifiedCount!==1)throw fail('Tồn vật chứa đã thay đổi, vui lòng tải lại.');}
    const [doc]=await M.XuatVatChua.create([{cua_hang_id:storeId,kho_id:g.kho_id,nguoi_tao_id:userId,ngay_thuc_hien:new Date(),source_type:TYPE,source_id:g._id,source_code:g.ma_phieu_tong_hop,phieu_tra_tong_hop_id:returnGroup?returnGroup._id:undefined,return_request_key:requestKey,return_payload_hash:hash,ma_xuat_vat_chua:await require('./vatChuaExport.service').makeXuatVatChuaCode(storeId,session,TYPE),loai_xuat:'tra_hang_nhap',doi_tuong_type:'nha_cung_cap',doi_tuong_id:g.nha_cung_cap_id,doi_tuong_ten:party.ten_ncc,ghi_nhan_thu_chi:p.recognizeCash,che_do_ghi_so:p.mode,so_quy_noi_bo_id:p.bookId||undefined,items,tong_so_luong:p.quantity,tong_tien:totalCost,trang_thai:'active',ghi_chu:'Trả vật chứa theo '+g.ma_phieu_tong_hop+(returnGroup?' / '+returnGroup.ma_phieu_tra_tong_hop:'')}],{session});
    if(p.mode==='noi_bo')await internal.recordPurchaseReturn(doc,p.bookId,userId,null,session);
    else if(p.recognizeCash)await linked.createLinkedContainerReceipt(doc,'xuat',{linkedPayment:p.payment,userId},session);
    return doc;
  };
  return outerSession?write(outerSession):linked.inTransaction(null,write);
}
async function createForReturnGroup(returnGroup,userId,session){
  if(!returnGroup.vat_chua_config)return null;
  return create({groupId:returnGroup.phieu_nhap_tong_hop_id,storeId:returnGroup.cua_hang_id,userId,data:returnGroup.vat_chua_config},{session,returnGroup});
}
async function returnContext(groupId,storeId){
  const data=await history(groupId,storeId);
  return {stock:data.catalog,group_rows:data.rows.map(r=>({vat_chua_id:r.id,da_nhap:r.received,da_tra:r.returned}))};
}
module.exports={history,ledgerHistory,create,createForReturnGroup,returnContext,summarize};
