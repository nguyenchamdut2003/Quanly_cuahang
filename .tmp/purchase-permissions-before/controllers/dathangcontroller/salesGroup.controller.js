'use strict';
const svc=require('../../services/salesGroup.service');
const {resolveStoreId}=require('./helpers/common.helper');
const handle=fn=>async(req,res,next)=>{try{await fn(req,res);}catch(e){if(e.code===11000)return res.status(409).json({success:false,message:'Phiếu nguồn đã được tổng hợp hoặc mã bị trùng. Vui lòng tải lại.'});if(e.statusCode||e.status)return res.status(e.statusCode||e.status).json({success:false,message:e.message});next(e);}};
const candidates=kind=>handle(async(req,res)=>{const data=await svc.candidates(kind,await resolveStoreId(req),{customer:req.query.khach_hang_id,status:req.query.trang_thai});res.json({success:true,data});});
const create=kind=>handle(async(req,res)=>{const group=await svc.create(kind,{store:await resolveStoreId(req),sourceIds:req.body?.[kind==='order'?'don_hang_ids':'hoa_don_ids'],user:req.user?._id,note:req.body?.ghi_chu});res.json({success:true,message:'Đã tạo phiếu tổng hợp',data:{group_id:group._id,ma_phieu_tong_hop:group.ma_phieu_tong_hop,url:listUrl(kind)+'?q='+encodeURIComponent(group.ma_phieu_tong_hop)+'&group='+group._id}});});
exports.getGopDonCandidates=candidates('order');exports.getGopHoaDonCandidates=candidates('invoice');exports.postGopDon=create('order');exports.postGopHoaDon=create('invoice');
function listUrl(kind){if(!['order','invoice'].includes(kind))throw Object.assign(new Error('Loại phiếu không hợp lệ.'),{statusCode:400});return kind==='order'?'/don-hang':'/don-hang/hoa-don';}
exports.getSalesGroupList=handle(async(req,res)=>{res.redirect(listUrl(req.params.kind)+'?doc_kind=group');});
exports.getSalesGroupDetail=handle(async(req,res)=>{const kind=req.params.kind,store=await resolveStoreId(req);const group=await svc.getGroup(kind,store,req.params.id);res.redirect(listUrl(kind)+'?q='+encodeURIComponent(group.ma_phieu_tong_hop)+'&group='+group._id);});
exports.getSalesGroupFragment=handle(async(req,res)=>{const kind=req.params.kind,store=await resolveStoreId(req);const group=await svc.getGroup(kind,store,req.params.id);res.render('don-hang/_sales-group-detail',{kind,detail:await svc.detail(kind,store,group)});});
exports.getSalesGroupHistory=handle(async(req,res)=>{const kind=req.params.kind,store=await resolveStoreId(req);const group=await svc.getGroup(kind,store,req.params.id);res.json({success:true,data:await svc.history(kind,store,group,req.params.tab)});});
exports.postSalesGroupSplit=handle(async(req,res)=>{res.json(await svc.split(req.params.kind,await resolveStoreId(req),req.params.id,req.user?._id));});

exports.getSalesGroupDelivery=handle(async(req,res)=>{res.json({success:true,data:await require('../../services/salesGroupDelivery.service').preview(req.params.id,await resolveStoreId(req))});});
exports.postSalesGroupDelivery=handle(async(req,res)=>{res.json(await require('../../services/salesGroupDelivery.service').confirm(req,await resolveStoreId(req)));});

exports.postSalesGroupOrderAction=handle(async(req,res)=>{res.json(await require('../../services/salesGroupDelivery.service').updateOrderGroup(req,await resolveStoreId(req)));});
