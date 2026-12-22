'use strict';

const ref = value => String(value && value._id || value || '');
const amount = value => Math.max(0, Number(value || 0));
const active = row => row.trang_thai_du_lieu !== 'inactive';

// Callers supply the active payrolls of a single store, employee and month.
// The first batch with work takes each fixed allowance once. Other types
// keep their original per-day/per-unit calculation.
function eligibleAllowances(allowances, payrolls) {
  const used = new Set();
  for (const payroll of payrolls.filter(active)) {
    for (const line of payroll.phu_caps || []) {
      if (line.kieu_tinh_snapshot === 'co_dinh_thang' && amount(line.so_tien)) {
        used.add(ref(line.danh_muc_phu_cap_id));
      }
    }
  }
  return allowances.filter(row => {
    if (row.kieu_tinh && row.kieu_tinh !== 'co_dinh_thang') return true;
    const key = ref(row.danh_muc_phu_cap_id);
    if (!key || used.has(key) || !amount(row.muc_phu_cap)) return false;
    used.add(key);
    return true;
  });
}

// Older payrolls stored the full face value even when the net pay hit zero.
// Read only the amount absorbed by that salary, without rewriting history.
function deductedAdvanceTotal(payroll) {
  const total = amount(payroll.tong_tam_ung);
  if (payroll.tong_luong == null || Array.isArray(payroll.chi_tiet_tam_ung)) return total;
  return Math.min(total, amount(payroll.tong_luong - amount(payroll.tong_khoan_tru) - amount(payroll.thuc_nhan)));
}

// Count a deduction as soon as its payroll exists, even if unpaid. Cancelling
// a payroll releases exactly its allocations without a second balance counter.
function advanceBalances(advances, payrolls) {
  const balances = new Map();
  for (const advance of advances) {
    if (advance.trang_thai === 'cancelled') continue;
    balances.set(ref(advance), { advance, deducted: 0, remaining: amount(advance.so_tien), payrolls: [] });
  }
  function apply(payroll, id, requested) {
    const balance = balances.get(ref(id));
    if (!balance || ref(balance.advance.nhan_vien_id) !== ref(payroll.nhan_vien_id)
      || ref(balance.advance.cua_hang_id) !== ref(payroll.cua_hang_id)) return 0;
    const used = Math.min(balance.remaining, amount(requested));
    if (used > 0) {
      balance.deducted += used;
      balance.remaining -= used;
      balance.payrolls.push({
        _id: ref(payroll), ma_bang_luong: payroll.ma_bang_luong || '',
        trang_thai_thanh_toan: payroll.trang_thai_thanh_toan || '', so_tien: used
      });
    }
    return used;
  }
  for (const payroll of payrolls.filter(active)) {
    if (Array.isArray(payroll.chi_tiet_tam_ung)) {
      for (const line of payroll.chi_tiet_tam_ung) apply(payroll, line.tam_ung_id, line.so_tien);
    } else {
      // Old records have IDs only. Distribute their capped total in saved order.
      let left = deductedAdvanceTotal(payroll);
      for (const id of payroll.tam_ung_ids || []) {
        if (left <= 0) break;
        left -= apply(payroll, id, left);
      }
    }
  }
  return balances;
}

function allocateAdvances(advances, available) {
  const lines = [];
  let left = amount(available);
  // Input is ordered by advance date, creation time and ID.
  for (const row of advances) {
    if (left <= 0) break;
    const used = Math.min(left, amount(row.so_tien));
    if (used <= 0) continue;
    lines.push({ tam_ung_id: row._id, ma_tam_ung_snapshot: row.ma_tam_ung || '', so_tien: used });
    left -= used;
  }
  return lines;
}

module.exports = { eligibleAllowances, deductedAdvanceTotal, advanceBalances, allocateAdvances };
