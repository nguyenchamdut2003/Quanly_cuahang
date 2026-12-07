'use strict';

// Trang độc lập chỉ đọc phiếu xuất vật chứa THỦ CÔNG.
// Tạo / sửa phiếu vẫn dùng controller và service hiện có của /vat-chua.
const { XuatVatChua, VatChua, NhaCungCap, KhachHang } = require('../models/kiot.model');
const { resolveStoreId } = require('../utils/storeScope');
const { loadAverageCostByVatChuaIds } = require('../services/vatChuaImport.service');

const PAGE_SIZE = 10;
const escapeRegex = value => String(value || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function normalizeFilter(query = {}) {
  const status = ['all', 'active', 'cancelled'].includes(String(query.status)) ? String(query.status) : 'all';
  const partner = ['all', 'khach_hang', 'nha_cung_cap'].includes(String(query.partner)) ? String(query.partner) : 'all';
  const createdFrom = /^\d{4}-\d{2}-\d{2}$/.test(String(query.createdFrom || '')) ? String(query.createdFrom) : '';
  const createdTo = /^\d{4}-\d{2}-\d{2}$/.test(String(query.createdTo || '')) ? String(query.createdTo) : '';
  return {
    keyword: String(query.keyword || '').trim().slice(0, 120),
    status, partner, createdFrom, createdTo
  };
}

function buildQuery(storeId, filter) {
  // Điều kiện loại trừ phiếu xuất kèm hóa đơn, trả NCC, hủy, kiểm kho,
  // trả vật chứa độc lập và mọi phiếu khác ngoài xuất thủ công cho KH/NCC.
  const conditions = [
    { cua_hang_id: storeId },
    { source_type: 'manual' },
    { loai_xuat: { $in: ['ban_hang', 'khac'] } },
    { doi_tuong_type: { $in: ['khach_hang', 'nha_cung_cap'] } },
    { deleted_at: null },
    { trang_thai_du_lieu: { $ne: 'inactive' } }
  ];
  if (filter.status !== 'all') conditions.push({ trang_thai: filter.status });
  if (filter.partner !== 'all') conditions.push({ doi_tuong_type: filter.partner });
  if (filter.keyword) {
    const pattern = { $regex: escapeRegex(filter.keyword), $options: 'i' };
    conditions.push({ $or: [
      { ma_xuat_vat_chua: pattern },
      { doi_tuong_ten: pattern },
      { 'items.ma_vat_chua': pattern },
      { 'items.ten_vat_chua': pattern }
    ] });
  }
  if (filter.createdFrom || filter.createdTo) {
    const dateFilter = {};
    if (filter.createdFrom) {
      const from = new Date(filter.createdFrom + 'T00:00:00');
      if (Number.isFinite(from.getTime())) dateFilter.$gte = from;
    }
    if (filter.createdTo) {
      const to = new Date(filter.createdTo + 'T23:59:59.999');
      if (Number.isFinite(to.getTime())) dateFilter.$lte = to;
    }
    if (Object.keys(dateFilter).length) conditions.push({ created_at: dateFilter });
  }
  return { $and: conditions };
}

async function listPeople(Model, storeId, nameField, codeField) {
  return Model.find({
    trang_thai: 'active',
    $or: [{ cua_hang_id: storeId }, { cua_hang_id: { $exists: false } }, { cua_hang_id: null }]
  }).sort({ [nameField]: 1, [codeField]: 1 }).select(nameField + ' ' + codeField).lean();
}

exports.index = async function(req, res, next) {
  try {
    const storeId = await resolveStoreId(req);
    const filter = normalizeFilter(req.query || {});
    const missingStore = !storeId;
    let documents = [];
    let suppliers = [];
    let customers = [];
    let vatChua = [];
    let total = 0;
    let page = Math.max(1, Number.parseInt(req.query.page, 10) || 1);
    let totalPages = 1;

    if (storeId) {
      const query = buildQuery(storeId, filter);
      total = await XuatVatChua.countDocuments(query);
      totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
      page = Math.min(page, totalPages);
      const [rows, supplierRows, customerRows, containerRows] = await Promise.all([
        XuatVatChua.find(query).sort({ created_at: -1, _id: -1 })
          .skip((page - 1) * PAGE_SIZE).limit(PAGE_SIZE).lean(),
        listPeople(NhaCungCap, storeId, 'ten_ncc', 'ma_ncc'),
        listPeople(KhachHang, storeId, 'ten_khach_hang', 'ma_khach_hang'),
        VatChua.find({ cua_hang_id: storeId, trang_thai: 'active' })
          .sort({ ten_vat_chua: 1 }).select('ma_vat_chua ten_vat_chua so_luong_ton').lean()
      ]);
      documents = rows;
      suppliers = supplierRows;
      customers = customerRows;
      if (containerRows.length) {
        const map = await loadAverageCostByVatChuaIds(storeId, containerRows.map(row => row._id));
        vatChua = containerRows.map(row => ({
          ...row, gia_von_trung_binh: Math.max(0, Number(map[String(row._id)] || 0))
        }));
      }
    }

    const params = new URLSearchParams();
    Object.entries(filter).forEach(([key, value]) => {
      if (value && value !== 'all') params.set(key, value);
    });
    function pageUrl(pageNumber) {
      const copy = new URLSearchParams(params);
      if (pageNumber > 1) copy.set('page', String(pageNumber));
      return '/vat-chua/xuat' + (copy.toString() ? '?' + copy.toString() : '');
    }
    return res.render('vat-chua/xuat/index', {
      pageTitle: 'Xuất vật chứa', activeMenu: 'vat-chua', user: req.user,
      documents, filter, missingStore, customers, suppliers, vatChua,
      formatDate(value) {
        if (!value) return '—';
        return new Date(value).toLocaleString('vi-VN', {
          hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit', year: 'numeric'
        });
      },
      formatNumber(value) { return Number(value || 0).toLocaleString('vi-VN'); },
      pagination: {
        total, page, totalPages,
        from: total ? ((page - 1) * PAGE_SIZE) + 1 : 0,
        to: Math.min(page * PAGE_SIZE, total),
        pageUrl
      }
    });
  } catch (error) {
    next(error);
  }
};
