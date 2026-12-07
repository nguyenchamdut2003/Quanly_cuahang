'use strict';
const groups = require('../models/salesGroup.model');
const id = v => String(v?._id || v || '');
const num = v => Number(v) || 0;
const active = r => r.trang_thai_du_lieu === 'active' && r.trang_thai !== 'cancelled';
function withoutCode(filter, code) {
    const out = {...filter}; delete out[code];
    for (const op of ['$and', '$or']) if (Array.isArray(out[op])) out[op] = out[op].map(f => withoutCode(f, code));
    return out;
}
function paginate(rows,page,pageSize) {
    rows.sort((a,b) => new Date(b.created_at || 0)-new Date(a.created_at || 0) || id(b._id).localeCompare(id(a._id)));
    const total=rows.length,totalPages=Math.max(1,Math.ceil(total/pageSize));page=Math.min(Math.max(1,page),totalPages);
    const skip=(page-1)*pageSize;
    return {rows:rows.slice(skip,skip+pageSize),pagination:{total,page,limit:pageSize,totalPages,from:total?skip+1:0,to:Math.min(skip+pageSize,total)}};
}
function groupRow(kind,g,members) {
    const live=members.filter(active), order=kind==='order';
    const sum=fn=>live.reduce((a,r)=>a+num(fn(r)),0);
    const statuses=[...new Set(live.map(r=>r.trang_thai_chuan || r.trang_thai))];
    let status= statuses.length===1 ? statuses[0] : (live.length?'mixed':'cancelled');
    const delivery=[...new Set(live.map(r=>r.trang_thai_giao_hang))];
    let deliveryState=delivery.length===1?delivery[0]:'mixed';
    if(order&&g.delivery_count>0&&live.length){status=live.every(r=>r.trang_thai==='completed')?'completed':'shipping';deliveryState=live.every(r=>r.trang_thai_giao_hang==='giao_du')?'giao_du':status==='completed'?'giao_thieu':'giao_mot_phan';}
    const result={_id:g._id,is_sales_group:true,ma_phieu_tong_hop:g.ma_phieu_tong_hop,created_at:g.created_at,khach_hang_id:g.khach_hang_id,trang_thai:status,trang_thai_chuan:status,source_count:g.phieu_nguon_ids.length};
    if(order) Object.assign(result,{ma_don_hang:g.ma_phieu_tong_hop,ngay_dat:g.created_at,tong_thanh_toan:sum(r=>r.tong_thanh_toan??r.tong_tien),khach_thanh_toan:sum(r=>r.khach_thanh_toan),trang_thai_giao_hang:deliveryState});
    else Object.assign(result,{ma_hoa_don:g.ma_phieu_tong_hop,ngay_ban:g.created_at,tong_tien:sum(r=>r.tong_tien),thanh_toan:sum(r=>r.thanh_toan),khach_da_tra:sum(r=>r.khach_da_tra),con_no:sum(r=>r.con_no??Math.max(0,num(r.thanh_toan)-num(r.khach_da_tra))),debt_warning:live.some(r=>r.debt_warning),so_ngay_no:Math.max(0,...live.map(r=>num(r.so_ngay_no)))});
    return result;
}
async function loadGroupedSalesPage({kind,Model,store,filter,query,page,pageSize,decorate,applyWarnings,filterWarnings,settings}) {
    const order=kind==='order',mode=query.doc_kind||((order?query.order:query.invoice)?'source':'combined'),code=order?'ma_don_hang':'ma_hoa_don';
    const Group=order?groups.DonHangTongHop:groups.HoaDonTongHop;
    if(mode==='source') return null; // retain normal list path for individual/source view
    const membership=await Group.find({cua_hang_id:store,trang_thai:'active'}).populate('khach_hang_id','ma_khach_hang ten_khach_hang').lean();
    if(!membership.length)return mode==='group'?paginate([],page,pageSize):null;
    const memberIds=membership.flatMap(g=>g.phieu_nguon_ids);
    const memberSet=new Set(memberIds.map(id));
    const search=String(query.q||'').trim().toLowerCase();
    const codeGroups=search?membership.filter(g=>String(g.ma_phieu_tong_hop).toLowerCase().includes(search)):[];
    const extraIds=codeGroups.flatMap(g=>g.phieu_nguon_ids);
    const scope={cua_hang_id:store};
    // Preserve the existing source-list scope. Group membership itself is store-scoped.
    const matched=await Model.find(filter).select('_id').lean();
    const matchedIds=new Set(matched.map(id));
    const codeMatchIds=new Set(extraIds.length?(await Model.find({$and:[scope,withoutCode(filter,code),{_id:{$in:extraIds}}]}).select('_id').lean()).map(id):[]);
    const requestedGroup=String(query.group||'');
    const candidateGroups=membership.filter(g=>id(g._id)===requestedGroup||g.phieu_nguon_ids.some(v=>matchedIds.has(id(v)))||(codeGroups.includes(g)&&g.phieu_nguon_ids.some(v=>codeMatchIds.has(id(v)))));
    const allIds=[...new Set([...(mode==='group'?[]:matchedIds),...candidateGroups.flatMap(g=>g.phieu_nguon_ids.map(id))])];
    let docs=[];
    if(allIds.length){
      const q=Model.find({$or:[{$and:[filter,{_id:{$in:allIds}}]},{cua_hang_id:store,_id:{$in:candidateGroups.flatMap(g=>g.phieu_nguon_ids)}}]}).populate('khach_hang_id','ma_khach_hang ten_khach_hang sdt dien_thoai').sort({created_at:-1,_id:-1});
      if(!order)q.populate('don_hang_id').populate('kho_id').populate('nguoi_ban_id');
      docs=await q.lean();
    }
    if(!order&&docs.length)docs=applyWarnings(await decorate(docs),settings);
    const byId=new Map(docs.map(r=>[id(r._id),r]));
    const warnings=r=>order||!settings?.warnOnly||filterWarnings([r],settings).length>0;
    const rows=mode==='group'?[]:docs.filter(r=>matchedIds.has(id(r._id))&&!memberSet.has(id(r._id))&&warnings(r));
    for(const g of candidateGroups){const members=g.phieu_nguon_ids.map(v=>byId.get(id(v))).filter(r=>r&&id(r.cua_hang_id)===id(store));if(!order&&settings?.warnOnly&&!members.some(r=>active(r)&&warnings(r)))continue;rows.push(groupRow(kind,g,members));}
    return paginate(rows,page,pageSize);
}
module.exports={loadGroupedSalesPage,groupRow,paginate,withoutCode};
