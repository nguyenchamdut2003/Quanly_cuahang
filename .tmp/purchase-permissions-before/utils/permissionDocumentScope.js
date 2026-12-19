'use strict';
const core = require('../public/javascripts/permission-core');
const context = require('./permissionRequestContext');

// Catalogs and physical stock are shared. Only vouchers have an author scope.
const documents = {
  PhieuNhap: ['phieu_nhap', 'nguoi_tao_id', 'phieu_nhap'],
  PhieuNhapTongHop: ['phieu_nhap', 'nguoi_tao_id', 'phieu_nhap_tong_hop'],
  GopPhieuNhap: ['phieu_nhap', 'nguoi_tao_id', 'gop_phieu_nhap'],
  PhieuTraHangNhap: ['tra_hang_nhap', 'nguoi_tao_id', 'phieu_tra_hang_nhap'],
  PhieuTraHangTongHop: ['tra_hang_nhap', 'nguoi_tao_id', 'phieu_tra_hang_tong_hop'],
  DonHang: ['don_hang', 'nguoi_tao_id', 'don_hang'],
  DonHangTongHop: ['don_hang', 'nguoi_tao_id', 'don_hang_tong_hop'],
  GopDonHang: ['don_hang', 'nguoi_tao_id', 'gop_don_hang'],
  HoaDonBanHang: ['hoa_don', 'nguoi_ban_id', 'hoa_don_ban_hang'],
  HoaDonTongHop: ['hoa_don', 'nguoi_tao_id', 'hoa_don_tong_hop'],
  GopHoaDon: ['hoa_don', 'nguoi_tao_id', 'gop_hoa_don'],
  PhieuTraHang: ['tra_hang', 'nguoi_tao_id', 'phieu_tra_hang'],
  PhieuKiemKho: ['kiem_kho', 'nguoi_tao_id', 'phieu_kiem_kho'],
  PhieuXuatNoiBo: ['xuat_noi_bo', 'nguoi_tao_id', 'phieu_xuat_noi_bo'],
  PhieuXuatHuy: ['xuat_huy', 'nguoi_tao_id', 'phieu_xuat_huy'],
  NhapVatChua: ['vat_chua', 'nguoi_tao_id', 'nhap_vat_chua'],
  XuatVatChua: ['vat_chua', 'nguoi_tao_id', 'xuat_vat_chua'],
  PhieuThuChi: ['so_quy', 'nguoi_tao_id', 'phieu_thu_chi'],
  GiaoDichSoQuyNoiBo: ['so_quy', 'nguoi_tao_id', 'giao_dich_so_quy_noi_bo'],
  VanDon: ['giao_hang', 'nguoi_tao_id', 'van_don'],
  ChuyenXe: ['giao_hang', 'nguoi_tao_id', 'chuyen_xe'],
  ChamCong: ['cham_cong', 'nguoi_tao_id', 'cham_cong'],
  TamUngNhanVien: ['cham_cong', 'nguoi_tao_id', 'tam_ung_nhan_vien'],
  BangLuong: ['cham_cong', 'nguoi_tao_id', 'bang_luong'],
  ThanhToanLuong: ['cham_cong', 'nguoi_thanh_toan_id', 'thanh_toan_luong']
};
const details = {
  CTPhieuNhap: ['PhieuNhap', 'phieu_nhap_id'],
  CTPhieuTraHangNhap: ['PhieuTraHangNhap', 'phieu_tra_nhap_id'],
  CTDonHang: ['DonHang', 'don_hang_id'],
  CTHoaDonBanHang: ['HoaDonBanHang', 'hoa_don_id'],
  CTPhieuTraHang: ['PhieuTraHang', 'phieu_tra_hang_id'],
  CTPhieuKiemKho: ['PhieuKiemKho', 'phieu_kiem_kho_id'],
  CTXuatNoiBo: ['PhieuXuatNoiBo', 'phieu_xuat_id'],
  CTXuatHuy: ['PhieuXuatHuy', 'phieu_xuat_huy_id']
};
const reports = new Set(['tong_quan', 'bao_cao', 'bao_cao_58']);
const textId = value => String(value?._id || value || '');
function denied() { return Object.assign(new Error('Bạn chỉ được xem và thao tác với phiếu do chính tài khoản mình tạo.'), {status:403,statusCode:403,code:'DOCUMENT_SCOPE_FORBIDDEN'}); }
function own(req, moduleCode) {
  if (!req?.user || req.user.vai_tro === 'super_admin') return false;
  const current = req.permissionPolicy?.module;
  return core.viewScope(req.user, reports.has(current) ? current : moduleCode) === 'own';
}
function isRead(req) { return ['GET','HEAD'].includes(req?.method) || req?.permissionPolicy?.action === 'view'; }
function author(model, req) {
  const value = textId(req?.user);
  return model.db.base.isObjectIdOrHexString(value) ? new model.db.base.Types.ObjectId(value) : null;
}
async function filter(model, req, session) {
  const root = documents[model.modelName];
  if (root) return own(req, root[0]) ? {[root[1]]: author(model, req) || {$in:[]}} : null;
  const child = details[model.modelName];
  if (!child || !own(req, documents[child[0]][0])) return null;
  const parent = model.db.model(child[0]);
  const query = parent.find({[documents[child[0]][1]]: author(parent, req) || {$in:[]}})
    .select('_id').setOptions({_skipDocumentScope:true}).lean();
  if (session) query.session(session);
  const rows = await query;
  return {[child[1]]: {$in: rows.map(row => row._id)}};
}
function trustedSkip(operation) {
  const options = operation.getOptions ? operation.getOptions() : operation.options;
  if (!options?._skipDocumentScope) return false;
  delete options._skipDocumentScope;
  return true;
}
async function scopePipeline(pipeline, model, req, session, matchRoot = true) {
  const boundary = matchRoot && await filter(model, req, session);
  if (boundary) pipeline.splice(pipeline[0] && ('$search' in pipeline[0] || '$geoNear' in pipeline[0]) ? 1 : 0, 0, {$match:boundary});
  for (const stage of pipeline) {
    for (const key of ['$lookup', '$unionWith', '$graphLookup']) {
      const item = stage[key];
      if (!item) continue;
      const collection = typeof item === 'string' ? item : item.from || item.coll;
      const foreign = Object.values(model.db.models).find(candidate => candidate.collection.name === collection);
      if (!foreign) continue;
      if (key === '$graphLookup') {
        const restriction = await filter(foreign, req, session);
        if (restriction) item.restrictSearchWithMatch = {$and:[item.restrictSearchWithMatch || {}, restriction]};
      } else {
        const target = typeof item === 'string' ? (stage[key] = {coll:item,pipeline:[]}) : item;
        target.pipeline ||= [];
        await scopePipeline(target.pipeline, foreign, req, session);
      }
    }
    if (stage.$facet) for (const nested of Object.values(stage.$facet)) await scopePipeline(nested, model, req, session, false);
  }
}
function plugin(schema) {
  const descriptor = Object.values(documents).find(row => row[2] === schema.options.collection);
  if (descriptor && !schema.path(descriptor[1])) schema.add({[descriptor[1]]:{type:schema.base.Schema.Types.ObjectId,ref:'NguoiDung'}});
  if (descriptor) schema.path(descriptor[1]).immutable(true);
  schema.pre(/^(find|count|distinct|update|delete|replace)/, async function() {
    if (trustedSkip(this)) return;
    const req = context.current();
    // Business mutations need complete stock/reservation/debt calculations.
    // Their write targets are guarded separately below and at the HTTP boundary.
    const mutation = /^(update|delete|replace|findOneAnd)/.test(this.op);
    if (!isRead(req) && !mutation) return;
    const boundary = await filter(this.model, req, this.getOptions().session);
    if (boundary) this.setQuery({$and:[this.getFilter(), boundary]});
    const root = documents[this.model.modelName], update = this.getUpdate?.();
    if (!root || !req?.user || !update) return;
    const field = root[1];
    if (Array.isArray(update)) throw denied();
    if ([update,update.$set,update.$setOnInsert].some(part => part && field in part && textId(part[field]) !== textId(req.user))) throw denied();
    if (update.$unset && field in update.$unset || update.$rename && (field in update.$rename || Object.values(update.$rename).includes(field))) throw denied();
  });
  schema.pre('aggregate', async function() {
    if (trustedSkip(this)) return;
    const req = context.current();
    if (isRead(req)) await scopePipeline(this.pipeline(), this._model, req, this.options.session);
  });
  schema.pre('estimatedDocumentCount', function() {
    const req = context.current(), root = documents[this.model.modelName];
    if (isRead(req) && root && own(req, root[0])) throw denied();
  });
  function stamp(model, doc) {
    const req = context.current(), root = documents[model.modelName];
    if (root && req?.user) doc[root[1]] = author(model, req);
  }
  schema.pre('validate', function() { if (this.isNew) stamp(this.constructor, this); });
  schema.pre('insertMany', function(rows) { for (const row of rows) stamp(this, row); });
  schema.pre('save', function() {
    const req = context.current(), root = documents[this.constructor.modelName];
    if (!this.isNew && root && own(req, root[0]) && textId(this[root[1]]) !== textId(req.user)) throw denied();
  });
  schema.pre('bulkWrite', async function(operations) {
    const req = context.current();
    for (const operation of operations) {
      if (operation.insertOne) { stamp(this, operation.insertOne.document); continue; }
      const entry = Object.values(operation)[0], boundary = await filter(this, req);
      if (boundary) entry.filter = {$and:[entry.filter || {}, boundary]};
      const root = documents[this.modelName], update = entry.update || entry.replacement;
      if (root && req?.user && update) {
        const field = root[1];
        if (Array.isArray(update) || [update,update.$set,update.$setOnInsert].some(part => part && field in part && textId(part[field]) !== textId(req.user)) || update.$unset && field in update.$unset || update.$rename && (field in update.$rename || Object.values(update.$rename).includes(field))) throw denied();
      }
    }
  });
}
module.exports = {plugin, documents, details, own, filter, denied, isRead};
