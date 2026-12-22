'use strict';
const { PhieuTraHangNhap, PhieuTraHangTongHop, XuatVatChua } = require('../models/kiot.model');
const Ledger = require('../models/giaoDichSoQuyNoiBo.model');
const ref = value => String(value && value._id || value || '');
const valid = value => /^[0-9a-f]{24}$/i.test(String(value || ''));
const fail = (message, statusCode = 400) => Object.assign(new Error(message), { statusCode });

function describeItems(doc) {
  const items = (doc.items || []).map(item => {
    const qty = item.so_luong == null ? null : Number(item.so_luong);
    const price = item.don_gia_giao_dich == null ? null : Number(item.don_gia_giao_dich);
    const q = Number.isSafeInteger(qty) && qty > 0 ? qty : null;
    const p = Number.isSafeInteger(price) && price >= 0 ? price : null;
    const allocation = {};
    if (typeof doc.tu_dong_phan_bo === 'boolean' && q !== null) {
      allocation.da_phan_bo = (doc.return_allocations || [])
        .filter(a => ref(a.vat_chua_id) === ref(item.vat_chua_id))
        .reduce((sum, a) => sum + a.so_luong, 0);
      allocation.chua_phan_bo = q - allocation.da_phan_bo;
    }
    return { ...allocation, vat_chua_id: ref(item.vat_chua_id), ma_vat_chua: item.ma_vat_chua || '', ten_vat_chua: item.ten_vat_chua || '', so_luong: q, don_gia_giao_dich: p, thanh_tien_giao_dich: q !== null && p !== null && Number.isSafeInteger(q*p) ? q*p : null };
  });
  const total = items.length && items.every(i => i.thanh_tien_giao_dich !== null) ? items.reduce((s,i)=>s+i.thanh_tien_giao_dich,0) : null;
  return {items,items_total:Number.isSafeInteger(total)?total:null};
}
async function context(id, storeId, kind, isGroup = false) {
  if (!valid(id) || !valid(storeId) || !['containers','internal'].includes(kind)) throw fail('Thông tin phiếu trả không hợp lệ.');
  const scope = {cua_hang_id:storeId, trang_thai_du_lieu:{$ne:'inactive'}, deleted_at:null};
  let sources, group;
  if (isGroup) {
    group = await PhieuTraHangTongHop.findOne({_id:id,cua_hang_id:storeId}).select('_id phieu_nhap_tong_hop_id ma_phieu_tra_tong_hop').lean();
    if (!group) throw fail('Không tìm thấy phiếu trả tổng hợp.',404);
    sources = await PhieuTraHangNhap.find({...scope,phieu_tra_tong_hop_id:id}).select('_id ma_phieu_tra_nhap').lean();
  } else {
    const source = await PhieuTraHangNhap.findOne({...scope,_id:id}).select('_id ma_phieu_tra_nhap').lean();
    if (!source) throw fail('Không tìm thấy phiếu trả hàng nhập.',404);
    sources = [source];
  }
  const byReturn = new Map(sources.map(row=>[ref(row._id),row]));
  if (!sources.length) return kind==='internal'?{history:[]}:{documents:[]};
  // Only movements belonging to this return (or its own child returns), never all returns of the original purchase.
  const sourceFilter={source_type:'phieu_tra_hang_nhap',source_id:{$in:sources.map(s=>s._id)}};
  const movementFilter=isGroup?{$or:[sourceFilter,{source_type:'phieu_nhap_tong_hop',source_id:group.phieu_nhap_tong_hop_id,phieu_tra_tong_hop_id:group._id}]}:sourceFilter;
  const docs = await XuatVatChua.find({cua_hang_id:storeId,...movementFilter})
    .select('_id source_id source_code phieu_tra_tong_hop_id ma_xuat_vat_chua tu_dong_phan_bo return_allocations items trang_thai created_at deleted_at').sort({created_at:-1,_id:-1}).lean();
  const byDoc = new Map(docs.map(d=>[ref(d._id),d]));
  if (kind==='containers') return {documents:docs.map(d=>({
    source_code: d.phieu_tra_tong_hop_id ? group?.ma_phieu_tra_tong_hop || d.source_code : byReturn.get(ref(d.source_id))?.ma_phieu_tra_nhap || d.source_code || '',
    source_id:ref(d.source_id), doc_id:ref(d._id), ma_phieu:d.ma_xuat_vat_chua, created_at:d.created_at,
    trang_thai:d.deleted_at?'cancelled':d.trang_thai, ...describeItems(d)
  }))};
  if (!docs.length) return {history:[]};
  const rows = await Ledger.find({cua_hang_id:storeId,source_type:'xuat_vat_chua',source_id:{$in:docs.map(d=>d._id)}})
    .select('ma_phieu source_code source_type source_id loai_giao_dich gia_tri trang_thai ngay_giao_dich so_quy_noi_bo_id nguoi_tao_id ghi_chu')
    .populate('so_quy_noi_bo_id','ten_so_quy').populate('nguoi_tao_id','ho_ten username').sort({ngay_giao_dich:-1,_id:-1}).lean();
  return {history:rows.map(row=>{
    const detail=describeItems(byDoc.get(ref(row.source_id)) || {});
    return {...row,...detail,items_match:detail.items_total===null?null:detail.items_total===Number(row.gia_tri)};
  })};
}
module.exports={context,describeItems};
