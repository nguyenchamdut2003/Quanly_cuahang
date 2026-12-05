'use strict';

const mongoose = require('mongoose');
const { NhapVatChua, XuatVatChua, VatChua } = require('../models/kiot.model');
const { resolveCurrentStoreId } = require('../utils/storeScope');
const { loadAverageCostByVatChuaIds } = require('../services/vatChuaImport.service');
const PAGE_SIZE = 10;
const configs = {
  'nhap-tu-ncc': { title: 'Nhập vật chứa từ NCC', linkedOnly: true, direction: 'supplier', sources: [{ kind: 'nhap', match: { source_type: 'phieu_nhap', loai_nhap: 'kem_phieu_nhap_hang', doi_tuong_type: 'nha_cung_cap' } }] },
  'xuat-tu-khach-hang': { title: 'Xuất vật chứa từ khách hàng', linkedOnly: true, direction: 'customer', sources: [{ kind: 'xuat', match: { source_type: { $in: ['don_hang', 'hoa_don', 'tra_hang_ban'] }, doi_tuong_type: 'khach_hang' } }] },
  'tra-ncc': { title: 'Trả vật chứa từ NCC', create: 'Trả vật chứa NCC', direction: 'supplier', sources: [{ kind: 'xuat', match: { source_type: { $in: ['independent_return', 'manual'] }, loai_xuat: 'tra_hang_nhap', doi_tuong_type: 'nha_cung_cap' } }] },
  'khach-tra': { title: 'Nhập vật chứa từ khách hàng', create: 'Nhận vật chứa khách trả', direction: 'customer', sources: [{ kind: 'nhap', match: { source_type: { $in: ['independent_return', 'manual'] }, loai_nhap: { $in: ['khach_tra_lai', 'doi_tra_hang'] }, doi_tuong_type: 'khach_hang' } }] },
  'kiem-kho': { title: 'Kiểm kho vật chứa', create: 'Kiểm kho vật chứa', sources: [{ kind: 'nhap', match: { source_type: 'manual', loai_nhap: 'dieu_chinh_tang' } }, { kind: 'xuat', match: { source_type: 'manual', loai_xuat: 'dieu_chinh_giam' } }] },
  'xuat-huy': { title: 'Xuất hủy vật chứa', create: 'Xuất hủy vật chứa', sources: [{ kind: 'xuat', match: { source_type: 'manual', loai_xuat: 'hong_mat' } }] }
};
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
    createdFrom: date(query.createdFrom), createdTo: date(query.createdTo) };
}
function sourcePipeline(source, storeId, filter) {
  const match = { cua_hang_id: new mongoose.Types.ObjectId(String(storeId)), ...source.match,
    deleted_at: null, trang_thai_du_lieu: { $ne: 'inactive' } };
  if (filter.status !== 'all') match.trang_thai = filter.status;
  if (filter.keyword) {
    const pattern = { $regex: regex(filter.keyword), $options: 'i' };
    match.$or = [{ ma_nhap_vat_chua: pattern }, { ma_xuat_vat_chua: pattern }, { doi_tuong_ten: pattern },
      { 'items.ten_vat_chua': pattern }, { 'items.ma_vat_chua': pattern }, { source_code: pattern }, { ghi_chu: pattern }];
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
exports.index = type => async (req, res, next) => {
  try {
    const config = configs[type], filter = normalizeFilter(req.query);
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
      from: total ? (page - 1) * PAGE_SIZE + 1 : 0, to: Math.min(page * PAGE_SIZE, total),
      formatNumber: n => Number(n || 0).toLocaleString('vi-VN'),
      formatDate: n => n ? new Date(n).toLocaleString('vi-VN', { timeZone: 'Asia/Bangkok' }) : '—' });
  } catch (error) { next(error); }
};
exports.normalizeFilter = normalizeFilter;
exports.buildListPipeline = buildListPipeline;
exports.configs = configs;
