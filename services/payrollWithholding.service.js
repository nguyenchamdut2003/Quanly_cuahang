'use strict';

// Allocate each deduction cumulatively so instalments add up to the saved
// deduction, including rounding. Historical salary payments are not backfilled.
function amount(value) {
  const number = Number(value || 0);
  return Number.isFinite(number) ? Math.max(0, Math.round(number)) : 0;
}

function employeeContributionLines(payroll) {
  const lines = (payroll.khoan_trus || []).map(row => ({
    danh_muc_khoan_nop_id: row.danh_muc_khoan_nop_id || undefined,
    noi_nop_id: row.noi_nop_id || undefined,
    ma_khoan_snapshot: row.ma_khoan_snapshot || '',
    ten_khoan_snapshot: row.ten_khoan_snapshot || '',
    ten_noi_nop_snapshot: row.ten_noi_nop_snapshot || '',
    ti_le_snapshot: Number(row.ti_le_nld_snapshot ?? row.ti_le_snapshot ?? 0),
    muc_tinh: amount(row.muc_tinh),
    so_tien: amount(row.so_tien)
  })).filter(row => row.so_tien > 0);
  if (!lines.length && amount(payroll.tong_khoan_tru) > 0) {
    lines.push({ ten_khoan_snapshot: 'Khoản khấu trừ NLĐ', so_tien: amount(payroll.tong_khoan_tru) });
  }
  return lines;
}

function allocateEmployeeWithholding(payroll, salaryPayment) {
  const net = amount(payroll.thuc_nhan);
  const paidBefore = Math.min(net, amount(payroll.da_thanh_toan));
  const paidAfter = Math.min(net, paidBefore + amount(salaryPayment));
  if (!net || paidAfter <= paidBefore) return { total: 0, lines: [] };
  const lines = employeeContributionLines(payroll).map(row => ({
    ...row,
    so_tien: Math.round(row.so_tien * paidAfter / net) - Math.round(row.so_tien * paidBefore / net)
  })).filter(row => row.so_tien > 0);
  return { total: lines.reduce((sum, row) => sum + row.so_tien, 0), lines };
}

function splitWithholding(total, cash, transfer) {
  const paid = amount(cash) + amount(transfer);
  const cashShare = paid ? Math.round(amount(total) * amount(cash) / paid) : 0;
  return { tien_mat: cashShare, chuyen_khoan: amount(total) - cashShare };
}

module.exports = { employeeContributionLines, allocateEmployeeWithholding, splitWithholding };
