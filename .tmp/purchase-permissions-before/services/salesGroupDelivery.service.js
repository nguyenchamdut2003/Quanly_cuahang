'use strict';
// One GDH delivery event = one GHD (including when only one DH is delivered).
const mongoose=require('mongoose');
const m=require('../models/kiot.model');
const {DonHangTongHop, HoaDonTongHop}=require('../models/salesGroup.model');
const containers=require('./orderContainers.service');
const {beginStockRequest,finishStockRequest,lookupStockRequest}=require('./stockRequest.service');
const {stockRequestParams}=require('./salesFifo.service');
const id=v=>String(v?._id||v||'');
const fail=(message,statusCode=400)=>Object.assign(new Error(message),{statusCode});
const scoped=(q,s)=>s?q.session(s):q;
const h=()=>require('../controllers/dathangcontroller/helpers/common.helper');
function planFor(group,orders){return group.delivery_count>0?(group.vat_chua_config||{vat_chua_items:[]}):(containers.mergePlans(orders.map(o=>o.vat_chua_config))||{vat_chua_items:[]});}
async function load(groupId,store,session){
 const group=await scoped(DonHangTongHop.findOne({_id:groupId,cua_hang_id:store,trang_thai:'active'}),session).lean();
 if(!group)throw fail('Không tìm thấy GDH đang hoạt động.',404);
 const orders=await scoped(m.DonHang.find({_id:{$in:group.phieu_nguon_ids},cua_hang_id:store,trang_thai_du_lieu:'active'}),session).sort({ngay_dat:1,_id:1}).lean();
 if(orders.length!==group.phieu_nguon_ids.length||orders.some(o=>id(o.kho_id)!==id(group.kho_id)||id(o.khach_hang_id)!==id(group.khach_hang_id)||!['draft','shipping','completed'].includes(o.trang_thai)))throw fail('Phiếu nguồn đã thay đổi hoặc không còn hợp lệ.',409);
 const details=await scoped(m.CTDonHang.find({don_hang_id:{$in:group.phieu_nguon_ids}}),session).populate('hang_hoa_id','ma_hang ten_hang').lean();
 return {group,orders,details,plan:planFor(group,orders)};
}
function remaining(d){return Math.max(0,Number(d.so_luong_dat||d.so_luong||0)-Number(d.so_luong_da_giao||0));}
async function preview(groupId,store){const {group,orders,details,plan}=await load(groupId,store);const sources=[];
 for(const o of orders){if(o.trang_thai==='completed')continue;const due=await h().computeDeliveryPaymentDue(o._id,Number.MAX_SAFE_INTEGER,o);sources.push({id:id(o._id),code:o.ma_don_hang,goodsTotal:Number(o.tong_tien_hang||0),discount:h().normalizeDiscount(o.giam_gia,o.kieu_giam_gia,Number(o.tong_tien_hang||0)),credit:due.prepayment_credit});}
 const by=new Map(sources.map(o=>[o.id,o]));return {order:{kho_id:group.kho_id,vat_chua_config:plan},groupSources:sources,items:details.filter(d=>by.has(id(d.don_hang_id))&&remaining(d)>0).sort((a,b)=>by.get(id(a.don_hang_id)).code.localeCompare(by.get(id(b.don_hang_id)).code)).map(d=>({...d,sourceCode:by.get(id(d.don_hang_id)).code,so_luong_con_thieu:remaining(d)}))};}
// Split actual tender over source invoice dues, retaining exact gross cash,
// bank, and cash change totals. No money is created for the group itself.
function allocatePayment(payment,dues){
 const gross=payment.tien_mat+payment.chuyen_khoan,change=payment.tien_thua,net=gross-change;
 if(![payment.tien_mat,payment.chuyen_khoan,change].every(x=>Number.isSafeInteger(x)&&x>=0)||!dues.every(x=>Number.isFinite(x)&&x>=0)||net<0||(gross>0&&net<=0)||net>dues.reduce((a,b)=>a+Math.floor(b),0))throw fail('Tiền thực thu vượt số phải thu hoặc không hợp lệ.');
 const extraCash=Math.min(payment.tien_mat,change),extraBank=change-extraCash;
 let cash=payment.tien_mat-extraCash,bank=payment.chuyen_khoan-extraBank;
 const result=dues.map(d=>{d=Math.floor(d);const c=Math.min(cash,d);cash-=c;const b=Math.min(bank,d-c);bank-=b;return {tien_mat_khach_dua:c,chuyen_khoan_khach_dua:b,tien_thua_tra_khach:0};});
 if(cash||bank)throw fail('Không phân bổ hết số tiền.');
 if(change){const first=result.find(r=>r.tien_mat_khach_dua+r.chuyen_khoan_khach_dua>0);if(!first)throw fail('Tiền thừa không hợp lệ.');first.tien_mat_khach_dua+=extraCash;first.chuyen_khoan_khach_dua+=extraBank;first.tien_thua_tra_khach=change;}
 return result;
}
function deliveryBatches(orders,details,items,discount){
 if(!Array.isArray(items)||!items.length)throw fail('Chưa có hàng giao.');
 const by=new Map(details.map(d=>[id(d._id),d])), used=new Set(), batches=new Map(orders.map(o=>[id(o._id),{order:o,items:[],total:0}]));
 for(const l of items){const d=by.get(id(l.ct_don_hang_id)),qty=Number(l.so_luong_giao),price=Number(l.don_gia_giao);if(!d||used.has(id(d._id))||!Number.isFinite(qty)||qty<=0||qty>remaining(d)||!Number.isFinite(price)||price<0)throw fail('Dòng hàng giao không hợp lệ hoặc vượt số còn thiếu.',409);used.add(id(d._id));const b=batches.get(id(d.don_hang_id));if(!b||!['draft','shipping'].includes(b.order.trang_thai))throw fail('Đơn nguồn không còn được giao.');const base=qty*price;b.total+=Math.max(0,base-discount(d.chiet_khau,d.kieu_chiet_khau,base));b.items.push({ct_don_hang_id:id(d._id),so_luong_giao:qty,don_gia_giao:price});}
 return [...batches.values()].filter(b=>b.items.length).map(b=>{const total=Number(b.order.tong_tien_hang||0);const disc=discount(b.order.giam_gia,b.order.kieu_giam_gia,total);return {...b,payable:Math.max(0,b.total-(total>0?Math.round(disc*b.total/total):0))};});
}
async function confirm(req,store){
 const body=req.body||{},groupId=req.params.id;
 const request=stockRequestParams(req,store,`deliver_sales_group:${groupId}`);
 if(!request.key||request.key.length>120)throw fail('Thiếu mã yêu cầu giao hàng.');
 const replay=await lookupStockRequest(request);if(replay.replay)return replay.result;
 if(body.vat_chua_che_do_ghi_so==='noi_bo')await require('./giaoDichSoQuyNoiBo.service').ensureReady();
 await HoaDonTongHop.init();
 const session=await mongoose.startSession();let result;
 try{await session.withTransaction(async()=>{
  const previous=await beginStockRequest({...request,session});if(previous.replay){result=previous.result;return;}
  const locked=await DonHangTongHop.updateOne({_id:groupId,cua_hang_id:store,trang_thai:'active'},{$inc:{__v:1}},{session});if(locked.matchedCount!==1)throw fail('GDH không còn hiệu lực.',409);
  const {group,orders,details,plan}=await load(groupId,store,session);
  if(id(body.kho_id)!==id(group.kho_id))throw fail('Kho giao không khớp GDH.');
  const batches=deliveryBatches(orders,details,body.items,h().normalizeDiscount);
  const dues=[];for(const b of batches){dues.push((await h().computeDeliveryPaymentDue(b.order._id,b.payable,b.order,{session})).amount_due);}
  const payment=h().parseCustomerPaymentFromRequest(body,dues.reduce((a,b)=>a+b,0),false);
  if(!payment.valid)throw fail(payment.errors.join('. '));const errors=h().validatePaymentBooksForCustomer(payment,h().resolvePaymentBooksFromBody(body));if(errors.length)throw fail(errors.join('. '));
  const allocations=allocatePayment(payment,dues);
  if(!containers.isMulti(body))throw fail('Thiếu danh sách vật chứa của GDH.');
  const parsed=containers.parse(body,{allowInternalBook:true});
  const invoiceIds=[];const deliver=require('../controllers/dathangcontroller/order.controller').deliverOrderInSession;
  for(let i=0;i<batches.length;i++){const b=batches[i];const response=await deliver({params:{id:id(b.order._id)},user:req.user,body:{kho_id:group.kho_id,items:b.items,payment_v2:true,so_quy_tien_mat_id:h().resolvePaymentBooksFromBody(body).so_quy_tien_mat_id,so_quy_chuyen_khoan_id:h().resolvePaymentBooksFromBody(body).so_quy_chuyen_khoan_id,...allocations[i],vat_chua_items:[]}},store,session,groupId);invoiceIds.push(response.data.hoa_don_id);}
  const seq=await m.Counter.findOneAndUpdate({_id:'sales_group_code:GHD'},{$inc:{seq:1}},{upsert:true,new:true,session}).lean();
  const [ghd]=await HoaDonTongHop.create([{ma_phieu_tong_hop:'GHD'+String(seq.seq).padStart(6,'0'),cua_hang_id:store,kho_id:group.kho_id,khach_hang_id:group.khach_hang_id,phieu_nguon_ids:invoiceIds,don_hang_tong_hop_id:group._id,nguoi_tao_id:req.user?._id,ghi_chu:'Giao hàng từ '+group.ma_phieu_tong_hop}],{session});
  if(parsed.hasItems){const customer=await m.KhachHang.findById(group.khach_hang_id).session(session).select('ten_khach_hang').lean();await containers.exportGroupDelivery(ghd.toObject(),{...body,khach_hang_ten:customer?.ten_khach_hang||'',nguoi_tao_id:req.user?._id},session);}
  const latest=await m.DonHang.find({_id:{$in:group.phieu_nguon_ids},cua_hang_id:store}).session(session).lean();
  const complete=latest.every(o=>o.trang_thai==='completed');
  const next=containers.remainingPlan(plan,parsed.lines,complete)||{vat_chua_items:[]};
  await DonHangTongHop.updateOne({_id:group._id},{$set:{vat_chua_config:next},$inc:{delivery_count:1}},{session});
  result={success:true,message:'Đã giao hàng và tạo '+ghd.ma_phieu_tong_hop,data:{group_id:ghd._id,ma_phieu_tong_hop:ghd.ma_phieu_tong_hop,invoice_ids:invoiceIds},url:'/don-hang/hoa-don?q='+encodeURIComponent(ghd.ma_phieu_tong_hop)+'&group='+ghd._id};
  await finishStockRequest({...request,session,documentId:ghd._id,result});
 });return result;}finally{await session.endSession();}
}
async function updateOrderGroup(req,store){
 const action=req.body?.action;if(!['process','finish','save'].includes(action))throw fail('Thao tác không hợp lệ.');
 const session=await mongoose.startSession();try{await session.withTransaction(async()=>{
  const lock=await DonHangTongHop.updateOne({_id:req.params.id,cua_hang_id:store,trang_thai:'active'},{$inc:{__v:1}},{session});if(lock.matchedCount!==1)throw fail('GDH không còn hiệu lực.',409);
  const {group,orders}=await load(req.params.id,store,session);
  if(action==='save'){await DonHangTongHop.updateOne({_id:group._id},{$set:{ghi_chu:String(req.body.ghi_chu||'').slice(0,1000)}},{session});return;}
  if(action==='finish'&&orders.some(o=>o.trang_thai_giao_hang!=='giao_du')&&req.body.force_complete_short!==true)throw fail('Còn hàng chưa giao; cần xác nhận kết thúc thiếu.');
  for(const o of orders){if(o.trang_thai==='completed')continue;const doc=await m.DonHang.findOneAndUpdate({_id:o._id,cua_hang_id:store,trang_thai_du_lieu:'active'},{$inc:{__v:1}},{new:true,session});if(!doc)throw fail('Đơn nguồn không còn hiệu lực.',409);doc.trang_thai=action==='process'?'shipping':'completed';if(action==='finish'){if(doc.trang_thai_giao_hang!=='giao_du')doc.trang_thai_giao_hang='giao_thieu';doc.vat_chua_config=undefined;}await doc.save({session});await require('./salesFifo.service').syncOrderReservations(doc,{session});}
  if(action==='finish')await DonHangTongHop.updateOne({_id:group._id},{$set:{vat_chua_config:{vat_chua_items:[]}}},{session});
 });return {success:true};}finally{await session.endSession();}
}
module.exports={preview,confirm,allocatePayment,deliveryBatches,planFor,updateOrderGroup};
