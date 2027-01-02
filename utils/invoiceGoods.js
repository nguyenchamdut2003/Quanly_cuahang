'use strict';

const { portion } = require('../public/javascripts/return-amount');

// Chia giá trị theo tổng tích lũy thay vì làm tròn từng đơn giá rồi nhân số lượng.
function splitValue(total, weights) {
  const sum = weights.reduce((s, w) => s + w, 0);
  let position = 0, previous = 0;
  return weights.map(weight => {
    position += weight;
    const next = portion(total, position, sum);
    const share = next - previous;
    previous = next;
    return share;
  });
}

function lineSubtotal(line) {
  return Math.max(0, Number(line.thanh_tien ??
    (line.so_luong * line.don_gia - Number(line.chiet_khau || 0))));
}

// Xếp theo mã dòng cố định để phần lẻ không chuyển sang mặt hàng khác khi truy vấn lại.
function allocateInvoice(invoice, lines) {
  const sorted = [...lines].sort((a, b) => String(a._id).localeCompare(String(b._id)));
  const weights = sorted.map(lineSubtotal);
  const subtotal = weights.reduce((sum, w) => sum + w, 0);
  const goods = Math.min(subtotal, Number(invoice.tong_tien ?? subtotal));
  const net = Math.max(0, goods - Number(invoice.giam_gia || 0));
  const shares = splitValue(net, weights);
  return sorted.map((line, i) => ({ ...line, net: shares[i] }));
}

// Báo cáo theo sản phẩm/lô phải chia trên mọi dòng trước khi lọc.
function allocatedLines(invoices, details) {
  const groups = new Map();
  for (const line of details) {
    const id = String(line.hoa_don_id);
    if (!groups.has(id)) groups.set(id, []);
    groups.get(id).push(line);
  }
  return invoices.flatMap(invoice => allocateInvoice(invoice, groups.get(String(invoice._id)) || []));
}

// Doanh thu tiền hàng loại trừ phí vận chuyển thu hộ trên hóa đơn.
function invoiceGoodsTotal(invoice) {
  if (invoice.tong_tien == null) return Number(invoice.thanh_toan ?? 0);
  return Math.max(0, Number(invoice.tong_tien) - Number(invoice.giam_gia || 0));
}

function invoicePayable(invoice) {
  return Number(invoice.thanh_toan ?? invoiceGoodsTotal(invoice));
}

module.exports = { allocateInvoice, allocatedLines, invoiceGoodsTotal, invoicePayable, splitValue };
