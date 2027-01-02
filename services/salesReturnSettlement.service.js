'use strict';

const { PhieuThuChi, PhieuTraHang, HoaDonBanHang, CongNoKhachHang, DonHang } = require('../models/kiot.model');
const { receiptRowsForNetPaidFilter, parsePaymentNumber } = require('../utils/customerPayment');

const id = value => String(value?._id || value || '');
const active = { trang_thai: { $ne: 'cancelled' }, trang_thai_du_lieu: { $in: ['active', null, ''] } };

async function loadReturnOffsets(invoices, session = null) {
  const offsets = new Map();
  if (!invoices.length) return offsets;
  const rows = await PhieuTraHang.find({
    ...active, hoa_don_id: { $in: invoices.map(inv => inv._id) }, gia_tri_can_tru_cong_no: { $gt: 0 }
  }).select('hoa_don_id gia_tri_can_tru_cong_no').session(session).lean();
  for (const row of rows) {
    const key = id(row.hoa_don_id);
    offsets.set(key, (offsets.get(key) || 0) + row.gia_tri_can_tru_cong_no);
  }
  return offsets;
}

// Tiền thu thật và phần đã cấn là hai khoản riêng. Không dùng tổng nợ của
// khách để cấn cho một hóa đơn, cũng không tính tiền đổi hàng vào phiếu gốc.
async function loadInvoiceBalances(invoices, session = null) {
  const totals = new Map();
  if (!invoices.length) return totals;
  const orderIds = [...new Set(invoices.map(inv => id(inv.don_hang_id)).filter(Boolean))];
  // Phân bổ tiền đã thu trước theo thứ tự giao, kể cả khi đang xem một hóa đơn.
  const related = orderIds.length ? await HoaDonBanHang.find({ ...active,
    trang_thai: { $nin: ['cancelled','merged'] }, don_hang_id: { $in: orderIds } })
    .select('don_hang_id thanh_toan tong_tien').sort({ created_at: 1, _id: 1 }).session(session).lean() : [];
  const docs = new Map(related.concat(invoices).map(inv => [id(inv), inv]));
  const ids = [...docs.keys()];
  for (const [key, inv] of docs) {
    totals.set(key, { payable: Number(inv.thanh_toan ?? inv.tong_tien ?? 0), paid: 0, deposit: 0, advance: 0 });
  }
  const receipts = await PhieuThuChi.find(receiptRowsForNetPaidFilter({
    ...active, phieu_tra_hang_id: null, nhap_vat_chua_id: null, xuat_vat_chua_id: null, $or: [{ hoa_don_id: { $in: ids } },
      { 'allocations.hoa_don_id': { $in: ids } }, { don_hang_id: { $in: orderIds } }]
  })).select('hoa_don_id don_hang_id loai_phieu gia_tri allocations').session(session).lean();
  const deposits = new Map();
  const split = new Map();
  if (orderIds.length) {
    const ledger = await CongNoKhachHang.find({ hoa_don_id: { $in: ids }, phieu_thu_chi_id: { $ne: null },
      loai: { $in: ['giam_no','thanh_toan'] } }).select('hoa_don_id phieu_thu_chi_id so_tien').session(session).lean();
    for (const part of ledger) {
      const key = id(part.phieu_thu_chi_id);
      if (!split.has(key)) split.set(key, []);
      split.get(key).push(part);
    }
  }
  for (const row of receipts) {
    const sign = row.loai_phieu === 'thu' ? 1 : -1;
    let parts = (row.allocations || []).filter(a => a?.hoa_don_id);
    if (!parts.length && split.get(id(row))?.length > 1) parts = split.get(id(row));
    if (parts.length) {
      for (const part of parts) {
        const target = totals.get(id(part.hoa_don_id));
        if (target) target.paid += sign * Number(part.so_tien || 0);
      }
    } else if (row.hoa_don_id) {
      const target = totals.get(id(row.hoa_don_id));
      if (target) target.paid += sign * Number(row.gia_tri || 0);
    } else {
      const key = id(row.don_hang_id);
      deposits.set(key, (deposits.get(key) || 0) + sign * Number(row.gia_tri || 0));
    }
  }
  const entries = await require('../models/advanceEntry.model').find({ hoa_don_id: { $in: ids },
    loai: { $in: ['hoa_don','nhan','huy'] } }).select('hoa_don_id so_tien').session(session).lean();
  for (const entry of entries) totals.get(id(entry.hoa_don_id)).advance += entry.so_tien;
  const offsets = await loadReturnOffsets([...docs.values()], session);
  for (const [key, total] of totals) {
    const order = id(docs.get(key).don_hang_id);
    const available = Math.max(0, deposits.get(order) || 0);
    total.offset = offsets.get(key) || 0;
    total.paid = Math.max(0, total.paid) + total.advance;
    total.deposit = Math.min(available, Math.max(0, total.payable - total.paid - total.offset));
    deposits.set(order, available - total.deposit);
    total.paid += total.deposit;
    total.remaining = Math.max(0, total.payable - total.paid - total.offset);
  }
  return new Map(invoices.map(inv => [id(inv), totals.get(id(inv))]));
}

async function invoiceBalance(invoice, session) {
  return (await loadInvoiceBalances([invoice], session)).get(id(invoice._id));
}

// Chỉ thay số dư của đơn. Tiền cấn không phải khoản khách đã nộp.
async function syncOrderDebt(invoice, session) {
  if (!invoice.don_hang_id) return;
  await require('./customerAdvance.service').syncById(invoice.don_hang_id, session);
}

function invalid(message, statusCode = 400) {
  throw Object.assign(new Error(message), { statusCode });
}

function readAmount(value) {
  if (value == null || value === '') return 0;
  if (typeof value !== 'number' && (typeof value !== 'string' || !/^(?:\d+|\d{1,3}(?:\.\d{3})+|\d{1,3}(?:,\d{3})+)$/.test(value.trim()))) {
    invalid('Số tiền hoàn không hợp lệ.');
  }
  const amount = parsePaymentNumber(value);
  if ((typeof value === 'number' && !Number.isFinite(value)) || !Number.isFinite(amount) || amount < 0 || amount > Number.MAX_SAFE_INTEGER) {
    invalid('Số tiền hoàn không hợp lệ.');
  }
  return amount;
}

function settleReturn(value, debt, body, defaultTransfer = false) {
  if (![value, debt].every(x => Number.isFinite(x) && x >= 0)) invalid('Giá trị trả hàng hoặc công nợ không hợp lệ.');
  const cash = body.tien_mat_khach_dua ?? body.tien_mat;
  const bank = body.chuyen_khoan_khach_dua ?? body.chuyen_khoan;
  const auto = cash == null && bank == null;
  const hoan_tam_ung = readAmount(body.hoan_tam_ung);
  if (!Number.isSafeInteger(hoan_tam_ung) || hoan_tam_ung > value) invalid('Tiền hoàn về tạm ứng không hợp lệ.');
  const due = Math.max(0, value - debt - hoan_tam_ung);
  const tien_mat_hoan = auto && !defaultTransfer ? due : readAmount(cash);
  const chuyen_khoan_hoan = auto && defaultTransfer ? due : readAmount(bank);
  const thuc_hoan = tien_mat_hoan + chuyen_khoan_hoan;
  if (readAmount(body.tien_thua_tra_khach ?? body.tien_thua) > 0) invalid('Không nhập tiền thừa khi hoàn tiền.');
  if (thuc_hoan + hoan_tam_ung > value) invalid('Tiền thực hoàn vượt giá trị cần trả khách.');
  const offset = value - thuc_hoan - hoan_tam_ung;
  if ((body.no_hoa_don_truoc != null && readAmount(body.no_hoa_don_truoc) !== debt) ||
      (body.gia_tri_can_tru_cong_no != null && readAmount(body.gia_tri_can_tru_cong_no) !== offset)) {
    invalid('Công nợ hoặc giá trị trả đã thay đổi. Vui lòng tải lại hóa đơn.', 409);
  }
  if (offset > debt) invalid('Phần cấn vượt nợ hóa đơn gốc. Cần hoàn ít nhất ' + due.toLocaleString('vi-VN') + ' đ.');
  return { hoan_tam_ung, tien_mat_hoan, chuyen_khoan_hoan, thuc_hoan, gia_tri_can_tru_cong_no: offset,
    no_hoa_don_truoc: debt, no_hoa_don_sau: debt - offset };
}

module.exports = { settleReturn, invoiceBalance, syncOrderDebt, loadInvoiceBalances, loadReturnOffsets };
