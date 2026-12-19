'use strict';

const mongoose = require('mongoose');
const { NhapVatChua, XuatVatChua, VatChua, PhieuTraHangTongHop, NhaCungCap, KhachHang } = require('../models/kiot.model');
const { resolveCurrentStoreId } = require('../utils/storeScope');
const { loadAverageCostByVatChuaIds } = require('../services/vatChuaImport.service');
const PAGE_SIZE = 10;
// Classify by actual movement and business source, never by code prefix.
// Manual purchases/sales keep their existing separate screens. Manual returns
// and independent returns share the appropriate counterparty return screen.
const configs = {
  'nhap-tu-ncc': { title: 'Nhập vật chứa từ NCC', linkedOnly: true, direction: 'supplier', sourcePage: '/nhap-hang', sourceLabel: 'Nhập hàng', sources: [{ kind: 'nhap', match: { source_type: 'phieu_nhap', loai_nhap: 'kem_phieu_nhap_hang' } }] },
  'xuat-tu-khach-hang': { title: 'Xuất vật chứa từ khách hàng', linkedOnly: true, direction: 'customer', sourcePage: '/don-hang/hoa-don', sourceLabel: 'Hóa đơn', sources: [{ kind: 'xuat', match: { source_type: { $in: ['don_hang', 'hoa_don', 'hoa_don_tong_hop', 'tra_hang_ban'] } } }] },
  'tra-ncc': { title: 'Trả vật chứa từ NCC', create: 'Trả vật chứa NCC', direction: 'supplier', mixed: true, sources: [{ kind: 'xuat', match: { loai_xuat: 'tra_hang_nhap', $or: [{ source_type: { $in: ['phieu_tra_hang_nhap', 'phieu_nhap_tong_hop', 'phieu_tra_hang_tong_hop'] } }, { source_type: { $in: ['independent_return', 'manual'] }, doi_tuong_type: 'nha_cung_cap' }] } }] },
  'khach-tra': { title: 'Nhập vật chứa từ khách hàng', create: 'Nhận vật chứa khách trả', direction: 'customer', mixed: true, sources: [{ kind: 'nhap', match: { loai_nhap: { $in: ['khach_tra_lai', 'doi_tra_hang'] }, $or: [{ source_type: 'tra_hang_ban' }, { source_type: { $in: ['independent_return', 'manual'] }, doi_tuong_type: 'khach_hang' }] } }] },
  'kiem-kho': { title: 'Kiểm kho vật chứa', create: 'Kiểm kho vật chứa', sources: [{ kind: 'nhap', match: { source_type: 'manual', loai_nhap: 'dieu_chinh_tang' } }, { kind: 'xuat', match: { source_type: 'manual', loai_xuat: 'dieu_chinh_giam' } }] },
  'xuat-huy': { title: 'Xuất hủy vật chứa', create: 'Xuất hủy vật chứa', sources: [{ kind: 'xuat', match: { source_type: 'manual', loai_xuat: 'hong_mat' } }] }
};
const ref = v => String(v?._id || v || '');
const validId = v => /^[a-f0-9]{24}$/i.test(ref(v));
const linked = doc => !['manual', 'independent_return'].includes(doc.source_type);
const originLabel = doc => doc.phieu_tra_tong_hop_id ? 'Trả nhập tổng hợp' : ({ phieu_nhap: 'Nhập hàng', phieu_tra_hang_nhap: 'Trả hàng nhập', phieu_nhap_tong_hop: 'Trả trực tiếp theo GPN', phieu_tra_hang_tong_hop: 'Trả nhập tổng hợp', don_hang: 'Đặt hàng', hoa_don: 'Hóa đơn', hoa_don_tong_hop: 'Hóa đơn tổng hợp', tra_hang_ban: 'Trả hàng bán', independent_return: 'Trả độc lập', manual: 'Thủ công' }[doc.source_type] || 'Khác');
function sourceHref(doc) {
  const id = ref(doc.source_id);
  if (!validId(id)) return '';
  const q = encodeURIComponent(doc.source_code || '');
  const i = encodeURIComponent(id);
  switch (doc.source_type) {
    case 'phieu_nhap': return '/nhap-hang?purchase=' + i;
    case 'phieu_nhap_tong_hop': return '/nhap-hang?group=' + i;
    case 'phieu_tra_hang_nhap': case 'phieu_tra_hang_tong_hop': return '/tra-hang-nhap?q=' + q + '&openReturn=' + i;
    case 'don_hang': return '/don-hang?doc_kind=source&q=' + q + '&order=' + i;
    case 'hoa_don': return '/don-hang/hoa-don?doc_kind=source&q=' + q + '&invoice=' + i;
    case 'hoa_don_tong_hop': return '/don-hang/hoa-don?q=' + q + '&group=' + i;
    case 'tra_hang_ban': return '/don-hang/tra-hang?return=' + i;
    default: return '';
  }
}
// Keep an explicitly zero transaction price (free containers) separate from cost.
function linePrice(doc, item) {
  return Number((doc.source_type === 'manual' ? item.gia_von : item.don_gia_giao_dich ?? item.gia_von) || 0);
}
function lineValue(doc, item) {
  return Number((doc.source_type === 'manual' ? item.thanh_tien : item.thanh_tien_giao_dich) ?? (Number(item.so_luong || 0) * linePrice(doc, item)));
}
const documentValue = doc => (doc.items || []).reduce((sum, item) => sum + lineValue(doc, item), 0);
const ledgerLabel = doc => doc.source_type === 'manual' ? 'Xem thanh toán tại chứng từ nguồn' : ({ none: 'Không ghi sổ', thuc_te: 'Sổ quỹ thực tế', noi_bo: 'Sổ quỹ nội bộ' }[doc.che_do_ghi_so] || (doc.ghi_nhan_thu_chi ? 'Sổ quỹ thực tế' : 'Không ghi sổ'));
const modelFor = kind => kind === 'nhap' ? NhapVatChua : XuatVatChua;
const date = value => {
  const s = String(value || '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return '';
  const d = new Date(s + 'T00:00:00Z');
  return Number.isFinite(+d) && d.toISOString().slice(0, 10) === s ? s : '';
};
const regex = value => String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
function normalizeFilter(query = {}) {
  return { keyword: String(query.keyword || '').trim().slice(0, 120),
    status: ['active', 'cancelled'].includes(query.status) ? query.status : 'all',
    movement: ['nhap', 'xuat'].includes(query.movement) ? query.movement : 'all',
    origin: ['linked', 'independent'].includes(query.origin) ? query.origin : 'all',
    createdFrom: date(query.createdFrom), createdTo: date(query.createdTo) };
}
function sourcePipeline(source, storeId, filter) {
  const match = { cua_hang_id: new mongoose.Types.ObjectId(String(storeId)), ...source.match,
    deleted_at: null, trang_thai_du_lieu: { $ne: 'inactive' } };
  if (filter.status !== 'all') match.trang_thai = filter.status;
  if (filter.origin === 'linked') match.$and = [{ source_type: { $nin: ['manual', 'independent_return'] } }];
  if (filter.origin === 'independent') match.$and = [{ source_type: { $in: ['manual', 'independent_return'] } }];
  if (filter.keyword) {
    const pattern = { $regex: regex(filter.keyword), $options: 'i' };
    (match.$and ||= []).push({ $or: [{ ma_nhap_vat_chua: pattern }, { ma_xuat_vat_chua: pattern }, { doi_tuong_ten: pattern },
      { 'items.ten_vat_chua': pattern }, { 'items.ma_vat_chua': pattern }, { source_code: pattern }, { ghi_chu: pattern }] });
  }
  const stages = [{ $match: match }, { $addFields: { listKind: { $literal: source.kind },
    listDate: { $ifNull: ['$ngay_thuc_hien', '$created_at'] } } }];
  const range = {};
  if (filter.createdFrom) range.$gte = new Date(filter.createdFrom + 'T00:00:00+07:00');
  if (filter.createdTo) range.$lte = new Date(filter.createdTo + 'T23:59:59.999+07:00');
  if (Object.keys(range).length) stages.push({ $match: { listDate: range } });
  return stages;
}
// Merge both adjustment collections before sorting/paging; do not invent a batch ID for legacy documents.
function buildListPipeline(config, storeId, filter, page) {
  const sources = config.sources.filter(s => config.sources.length === 1 || filter.movement === 'all' || s.kind === filter.movement);
  const first = sources[0];
  const pipeline = sourcePipeline(first, storeId, filter);
  for (const source of sources.slice(1)) pipeline.push({ $unionWith: { coll: modelFor(source.kind).collection.name,
    pipeline: sourcePipeline(source, storeId, filter) } });
  pipeline.push({ $facet: { count: [{ $count: 'total' }], rows: [{ $sort: { listDate: -1, _id: -1 } },
    { $skip: (page - 1) * PAGE_SIZE }, { $limit: PAGE_SIZE }] } });
  return { Model: modelFor(first.kind), pipeline };
}
async function loadPage(config, storeId, filter, page) {
  const { Model, pipeline } = buildListPipeline(config, storeId, filter, page);
  const [result] = await Model.aggregate(pipeline);
  return { rows: result?.rows || [], total: result?.count?.[0]?.total || 0 };
}
// Only enrich the current page, never query one source per movement.
async function enrichRows(rows, storeId, config) {
  if (!config.direction || !rows.length) return;
  const partyModel = config.direction === 'supplier' ? NhaCungCap : KhachHang;
  const nameField = config.direction === 'supplier' ? 'ten_ncc' : 'ten_khach_hang';
  const partyIds = [...new Set(rows.filter(d => !d.doi_tuong_ten && validId(d.doi_tuong_id)).map(d => ref(d.doi_tuong_id)))];
  const groupIds = [...new Set(rows.filter(d => validId(d.phieu_tra_tong_hop_id)).map(d => ref(d.phieu_tra_tong_hop_id)))];
  const [parties, groups] = await Promise.all([
    partyIds.length ? partyModel.find({ _id: { $in: partyIds }, $or: [{ cua_hang_id: storeId }, { cua_hang_id: null }] }).select(nameField).lean() : [],
    groupIds.length ? PhieuTraHangTongHop.find({ _id: { $in: groupIds }, cua_hang_id: storeId }).select('ma_phieu_tra_tong_hop').lean() : []
  ]);
  const names = new Map(parties.map(p => [ref(p._id), p[nameField]]));
  const codes = new Map(groups.map(g => [ref(g._id), g.ma_phieu_tra_tong_hop]));
  for (const doc of rows) {
    if (!doc.doi_tuong_ten) doc.doi_tuong_ten = names.get(ref(doc.doi_tuong_id)) || '';
    const groupId = ref(doc.phieu_tra_tong_hop_id), code = codes.get(groupId);
    if (code) {
      doc.returnGroupCode = code;
      doc.returnGroupHref = '/tra-hang-nhap?q=' + encodeURIComponent(code) + '&openReturn=' + encodeURIComponent(groupId);
    }
  }
}
exports.index = type => async (req, res, next) => {
  try {
    const config = configs[type], filter = normalizeFilter(req.query);
    if (!config.mixed) filter.origin = 'all';
    let storeId = '', warning = '';
    try { storeId = await resolveCurrentStoreId(req); }
    catch (error) {
      if (!['STORE_SELECTION_REQUIRED', 'STORE_UNAVAILABLE'].includes(error.code)) throw error;
      warning = error.message;
    }
    const readOnly = !storeId || req.storeHistory === true;
    let page = Math.min(1000000, Math.max(1, parseInt(req.query.page, 10) || 1));
    let rows = [], total = 0, totalPages = 1, containers = [];
    if (storeId) {
      let result = await loadPage(config, storeId, filter, page);
      totalPages = Math.max(1, Math.ceil(result.total / PAGE_SIZE));
      if (page > totalPages) { page = totalPages; result = await loadPage(config, storeId, filter, page); }
      ({ rows, total } = result);
      await enrichRows(rows, storeId, config);
      totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
      if (!config.direction && !readOnly) {
        const list = await VatChua.find({ cua_hang_id: storeId, trang_thai: 'active', deleted_at: null })
          .sort({ ten_vat_chua: 1, ma_vat_chua: 1 }).select('ma_vat_chua ten_vat_chua so_luong_ton').lean();
        const costs = list.length ? await loadAverageCostByVatChuaIds(storeId, list.map(x => x._id)) : {};
        containers = list.map(x => ({ ...x, gia_von_trung_binh: Math.max(0, Number(costs[String(x._id)] || 0)) }));
      }
    } else page = 1;
    const path = '/vat-chua/' + type;
    const params = new URLSearchParams(Object.entries(filter).filter(([,v]) => v && v !== 'all'));
    const pageUrl = n => { const p = new URLSearchParams(params); if (n > 1) p.set('page', n); return path + (p.size ? '?' + p : ''); };
    res.render('vat-chua/movement-list', { type, config, path, activeMenu: 'vat-chua', user: req.user, filter,
      rows, total, totalPages, page, pageUrl, containers, readOnly, warning, storeId,
      linked, originLabel, sourceHref, linePrice, lineValue, documentValue, ledgerLabel,
      from: total ? (page - 1) * PAGE_SIZE + 1 : 0, to: Math.min(page * PAGE_SIZE, total),
      formatNumber: n => Number(n || 0).toLocaleString('vi-VN'),
      formatDate: n => n ? new Date(n).toLocaleString('vi-VN', { timeZone: 'Asia/Bangkok' }) : '—' });
  } catch (error) { next(error); }
};
exports.normalizeFilter = normalizeFilter;
exports.buildListPipeline = buildListPipeline;
exports.configs = configs;

Object.assign(exports, { linked, originLabel, sourceHref, linePrice, lineValue, documentValue, ledgerLabel });
