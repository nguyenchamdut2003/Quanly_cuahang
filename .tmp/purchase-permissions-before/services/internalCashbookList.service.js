'use strict';
const mongoose = require('mongoose');
const { NguoiDung, NhaCungCap, KhachHang } = require('../models/kiot.model'); // register populate models
const Ledger = require('../models/giaoDichSoQuyNoiBo.model');
const Book = require('../models/soQuyNoiBo.model');
const PAGE_SIZE = 100;
const fail = message => Object.assign(new Error(message), { status: 400, statusCode: 400 });
const isInternalScope = value => typeof value === 'string' && (value === 'noi_bo' || value.startsWith('noi_bo:'));
function date(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) throw fail('Ngày lọc không hợp lệ.');
  const d = new Date(value + 'T00:00:00');
  if (!Number.isFinite(d.getTime()) || d.getFullYear() !== Number(value.slice(0,4)) || d.getMonth()+1 !== Number(value.slice(5,7)) || d.getDate() !== Number(value.slice(8,10))) throw fail('Ngày lọc không hợp lệ.');
  return d;
}
function buildScope(query, storeId, now = new Date()) {
  if (!mongoose.isObjectIdOrHexString(storeId) || !isInternalScope(query.so_quy_id)) throw fail('Phạm vi sổ nội bộ không hợp lệ.');
  const scope = query.so_quy_id;
  const base = { cua_hang_id: new mongoose.Types.ObjectId(String(storeId)) };
  if (scope !== 'noi_bo') {
    const id = scope.slice(7);
    if (!mongoose.isObjectIdOrHexString(id)) throw fail('Sổ nội bộ không hợp lệ.');
    base.so_quy_noi_bo_id = new mongoose.Types.ObjectId(id);
  }
  const q = typeof query.q === 'string' ? query.q.trim().slice(0,160) : '';
  if (q) { const match = { $regex: q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), $options: 'i' }; base.$or = [{ma_phieu:match},{source_code:match}]; }
  let start = null, end = null;
  const filters = { so_quy_id: scope, q };
  if (query.time_type === 'this_month') {
    start = new Date(now.getFullYear(), now.getMonth(), 1);
    end = new Date(now.getFullYear(), now.getMonth()+1, 1);
    filters.time_type = 'this_month';
  }
  if (query.date_from) { start = date(query.date_from); filters.date_from = query.date_from; }
  if (query.date_to) { end = date(query.date_to); end.setDate(end.getDate()+1); filters.date_to = query.date_to; }
  if (start && end && start >= end) throw fail('Khoảng ngày không hợp lệ.');
  const period = { ...base };
  if (start || end) period.ngay_giao_dich = { ...(start ? {$gte:start} : {}), ...(end ? {$lt:end} : {}) };
  const page = Math.min(100000, Math.max(1, Number.isSafeInteger(Number(query.internal_page)) ? Number(query.internal_page) : 1));
  return { base, period, start, end, filters, page };
}
function summaryPipeline({ base, start, end }) {
  const current = { $and: [ ...(start ? [{$gte:['$ngay_giao_dich',start]}] : []), ...(end ? [{$lt:['$ngay_giao_dich',end]}] : []), true ] };
  const signed = { $cond: [{$eq:['$loai_giao_dich','tang']}, '$gia_tri', {$multiply:['$gia_tri',-1]}] };
  return [{$match:{...base,trang_thai:'active',...(end ? {ngay_giao_dich:{$lt:end}} : {})}}, {$group:{_id:null,
    opening: {$sum: start ? {$cond:[{$lt:['$ngay_giao_dich',start]},signed,0]} : 0},
    increase: {$sum:{$cond:[{$and:[current,{$eq:['$loai_giao_dich','tang']}]},'$gia_tri',0]}},
    decrease: {$sum:{$cond:[{$and:[current,{$eq:['$loai_giao_dich','giam']}]},'$gia_tri',0]}}
  }}];
}
function formatSummary(row = {}) {
  const opening = row.opening || 0, increase = row.increase || 0, decrease = row.decrease || 0;
  return {opening, increase, decrease, balance:opening+increase-decrease};
}
function rowsQuery(scope) {
  return Ledger.find(scope.period).select('ma_phieu so_quy_noi_bo_id loai_giao_dich gia_tri source_type source_id source_code phieu_nhap_id nha_cung_cap_id khach_hang_id nguoi_tao_id ghi_chu trang_thai ngay_giao_dich')
    .populate('so_quy_noi_bo_id','ten_so_quy')
    .populate('nha_cung_cap_id','ten_ncc')
    .populate('khach_hang_id','ten_khach_hang')
    .populate('nguoi_tao_id','ho_ten username')
    .sort({ngay_giao_dich:-1,_id:-1});
}
async function listBookOptions() {
  return Book.find({}).select('ten_so_quy trang_thai').sort({ten_so_quy:1,_id:1}).lean();
}
async function load(query, storeId) {
  const scope = buildScope(query,storeId);
  const [rows, totals, books] = await Promise.all([
    rowsQuery(scope).skip((scope.page-1)*PAGE_SIZE).limit(PAGE_SIZE+1).lean(),
    Ledger.aggregate(summaryPipeline(scope)), listBookOptions()
  ]);
  return { internalView:true, internalRows:rows.slice(0,PAGE_SIZE), internalBooks:books, internalSummary:formatSummary(totals[0]), internalPage:scope.page, internalHasNext:rows.length>PAGE_SIZE, filters:scope.filters };
}
const sourceLabel = type => ({nhap_vat_chua:'Nhập vật chứa',xuat_vat_chua:'Xuất/trả vật chứa'}[type] || type || 'Khác');
// Detail is read-only, using the same store scope as the list. No real cashbook lookup.
async function detail(id, storeId) {
  if (!mongoose.isObjectIdOrHexString(id) || !mongoose.isObjectIdOrHexString(storeId)) throw fail('Giao dịch nội bộ không hợp lệ.');
  const row = await Ledger.findOne({_id:id,cua_hang_id:storeId})
    .select('ma_phieu so_quy_noi_bo_id cua_hang_id loai_giao_dich gia_tri source_type source_id source_code phieu_nhap_id nha_cung_cap_id khach_hang_id nguoi_tao_id ghi_chu trang_thai ngay_giao_dich ngay_huy')
    .populate('so_quy_noi_bo_id','ten_so_quy')
    .populate('cua_hang_id','ten_cua_hang')
    .populate('nha_cung_cap_id','ten_ncc')
    .populate('khach_hang_id','ten_khach_hang')
    .populate('nguoi_tao_id','ho_ten username')
    .populate({path:'phieu_nhap_id',select:'ma_phieu_nhap',match:{cua_hang_id:storeId}})
    .lean();
  if (!row) throw Object.assign(new Error('Không tìm thấy giao dịch nội bộ.'),{status:404,statusCode:404});
  return {
    code:row.ma_phieu || 'Chưa cấp mã', sourceCode:row.source_code || String(row.source_id), sourceLabel:sourceLabel(row.source_type), sourceType:row.source_type,
    sourceId:String(row.source_id), purchaseId:row.phieu_nhap_id ? String(row.phieu_nhap_id._id) : '', purchaseCode:row.phieu_nhap_id?.ma_phieu_nhap || '',
    book:row.so_quy_noi_bo_id?.ten_so_quy || 'Sổ không còn trong danh mục', store:row.cua_hang_id?.ten_cua_hang || '—',
    supplier:row.nha_cung_cap_id?.ten_ncc || '', customer:row.khach_hang_id?.ten_khach_hang || '', creator:row.nguoi_tao_id?.ho_ten || row.nguoi_tao_id?.username || '—',
    direction:row.loai_giao_dich, amount:row.gia_tri, status:row.trang_thai, date:row.ngay_giao_dich, cancelledAt:row.ngay_huy, note:row.ghi_chu || ''
  };
}
function csvCell(value) {
  let text=String(value??'');
  if (/^[\s\uFEFF]*[=+\-@\t\r\n]/.test(text) && typeof value !== 'number') text="'"+text;
  return '"'+text.replace(/"/g,'""')+'"';
}
async function exportCsv(query,storeId) {
  const scope=buildScope(query,storeId);
  const rows=await rowsQuery(scope).lean();
  return '\uFEFF'+[
    ['ma_phieu','ma_chung_tu','thoi_gian','nghiep_vu','so_noi_bo','nguoi_nop_nhan','nguoi_tao','tang','giam','trang_thai','ghi_chu'],
    ...rows.map(r=>[r.ma_phieu || '',r.source_code,r.ngay_giao_dich?.toISOString(),sourceLabel(r.source_type),r.so_quy_noi_bo_id?.ten_so_quy,r.nha_cung_cap_id?.ten_ncc || r.khach_hang_id?.ten_khach_hang,r.nguoi_tao_id?.ho_ten || r.nguoi_tao_id?.username,r.loai_giao_dich==='tang'?r.gia_tri:0,r.loai_giao_dich==='giam'?r.gia_tri:0,r.trang_thai,r.ghi_chu])
  ].map(r=>r.map(csvCell).join(',')).join('\n');
}
module.exports={isInternalScope,buildScope,summaryPipeline,formatSummary,listBookOptions,load,exportCsv,sourceLabel,detail};
