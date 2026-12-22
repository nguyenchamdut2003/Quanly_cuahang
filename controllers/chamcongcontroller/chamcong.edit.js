'use strict';

const { BangLuong, ChamCong, PhuCapNhanVien, TamUngNhanVien, ThanhToanLuong } = require('../../models/chamcong.model');
const { advanceBalances, allocateAdvances, deductedAdvanceTotal } = require('../../services/payrollAllocation.service');
const {
  attendanceWorkUnits, attendanceRegularWorkUnits, attendanceOvertimeWorkUnits,
  buildPayrollPayloadFromGroup, getSalaryMap, parseMonthKey
} = require('./chamcong.helpers');

const conflict = message => Object.assign(new Error(message), { statusCode: 409 });
const key = row => String(row._id);

async function paidPayrollIds(storeId, payrolls, session) {
  const ids = new Set(payrolls.filter(row => Number(row.da_thanh_toan) > 0 ||
    ['thanh_toan_mot_phan', 'da_thanh_toan'].includes(row.trang_thai_thanh_toan)).map(key));
  // A completed payment also locks legacy payrolls whose summary is out of date.
  const pending = payrolls.filter(row => !ids.has(key(row)));
  if (pending.length) {
    const payments = await ThanhToanLuong.find({
      cua_hang_id: storeId, bang_luong_id: { $in: pending.map(row => row._id) },
      trang_thai: 'completed', trang_thai_du_lieu: { $ne: 'inactive' }
    }).select('bang_luong_id').session(session || null).lean();
    for (const payment of payments) ids.add(String(payment.bang_luong_id));
  }
  return ids;
}

function sameAttendance(old, row) {
  return !!old.ca_sang === row.ca_sang && !!old.ca_chieu === row.ca_chieu &&
    !!old.tick_tang_ca === row.tick_tang_ca && Number(old.cong_tang_ca || 0) === row.cong_tang_ca &&
    String(old.ghi_chu || '').trim() === row.ghi_chu;
}

function sameWork(old, row) {
  return attendanceRegularWorkUnits(old) === attendanceRegularWorkUnits(row) &&
    attendanceOvertimeWorkUnits(old) === attendanceOvertimeWorkUnits(row);
}

function salaryFromPayroll(payroll) {
  return {
    luong_thang: payroll.luong_thang,
    so_ngay_cong_trong_thang: payroll.so_ngay_cong_trong_thang,
    khoan_nop_ids: (payroll.khoan_trus || []).map(line => ({
      _id: line.danh_muc_khoan_nop_id, ma_khoan: line.ma_khoan_snapshot, ten_khoan: line.ten_khoan_snapshot,
      ti_le_nld: line.ti_le_nld_snapshot ?? line.ti_le_snapshot, ti_le_nsdld: line.ti_le_nsdld_snapshot,
      noi_nop_id: line.noi_nop_id ? { _id: line.noi_nop_id, ma_noi_nop: line.ma_noi_nop_snapshot,
        ten_noi_nop: line.ten_noi_nop_snapshot } : undefined
    }))
  };
}

function allowanceFromLine(line) {
  return {
    danh_muc_phu_cap_id: { _id: line.danh_muc_phu_cap_id, ma_phu_cap: line.ma_phu_cap_snapshot,
      ten_phu_cap: line.ten_phu_cap_snapshot },
    kieu_tinh: line.kieu_tinh_snapshot, muc_phu_cap: line.muc_phu_cap_snapshot
  };
}

const calculationFields = [
  'luong_thang', 'so_ngay_cong_trong_thang', 'cham_cong_ids', 'ngay_cong_thuc_te', 'so_ngay_di_lam',
  'luong_thuc_te', 'cong_tang_ca', 'luong_tang_ca', 'phu_caps', 'tong_phu_cap', 'tong_luong',
  'khoan_trus', 'tong_khoan_tru'
];

async function writeDraft(scope, payroll, changes, userId, session) {
  const result = await BangLuong.updateOne({
    ...scope, _id: payroll._id, trang_thai_du_lieu: 'active',
    trang_thai_thanh_toan: { $nin: ['da_thanh_toan', 'thanh_toan_mot_phan'] },
    da_thanh_toan: { $not: { $gt: 0 } }
  }, { $set: { ...changes, nguoi_cap_nhat_id: userId }, $inc: { __v: 1 } }, { runValidators: true, session });
  if (!result.matchedCount) throw conflict('Bảng lương đã thay đổi. Vui lòng tải lại chấm công.');
}

// Rebuild a batch from all its days, including days omitted from a partial POST.
// Preserve identity, salary terms and contribution rates. Never reprice a paid batch.
async function reviseMonth(scope, month, changed, userId, session, result) {
  const [year, monthNumber] = month.split('-').map(Number);
  const payrolls = await BangLuong.find({ ...scope, nam: year, thang: monthNumber, trang_thai_du_lieu: 'active' })
    .sort({ created_at: 1, _id: 1 }).session(session).lean();
  const paid = await paidPayrollIds(scope.cua_hang_id, payrolls, session);
  const drafts = payrolls.filter(row => !paid.has(key(row)));
  const members = drafts.flatMap(row => row.cham_cong_ids);
  const days = await ChamCong.find({ ...scope, _id: { $in: members } })
    .sort({ ngay_cham_cong: 1 }).session(session).lean();
  const dayMap = new Map(days.map(row => [key(row), row]));
  const jobs = drafts.map(payroll => {
    // A day can still carry a note or a Sunday flag after both shifts are removed.
    // Keep that record in attendance, but release it from the payroll.
    const rows = payroll.cham_cong_ids.map(id => dayMap.get(String(id)))
      .filter(day => day && attendanceWorkUnits(day) > 0);
    const edited = changed.has(key(payroll));
    const hasWork = rows.length > 0;
    return { payroll, rows, hasWork, edited, cancelled: edited && !hasWork, changes: {},
      allowances: (payroll.phu_caps || []).map(allowanceFromLine) };
  });
  if (jobs.filter(job => job.edited).length !== changed.size) {
    throw conflict('Bảng lương đã thay đổi. Vui lòng tải lại chấm công.');
  }

  // Only move a fixed allowance when its owning batch is cleared.
  const active = jobs.filter(job => !job.cancelled && job.hasWork);
  const fixed = new Map();
  const claimed = new Set();
  for (const payroll of payrolls) {
    const cancelled = jobs.some(job => job.cancelled && key(job.payroll) === key(payroll));
    for (const line of payroll.phu_caps || []) {
      if (line.kieu_tinh_snapshot !== 'co_dinh_thang') continue;
      const id = String(line.danh_muc_phu_cap_id);
      if (cancelled) fixed.set(id, allowanceFromLine(line));
      else claimed.add(id);
    }
  }
  const employeeId = String(scope.nhan_vien_id);
  let salaryMap, allowanceConfig;
  for (const job of active) {
    if (job === active[0]) {
      for (const [id, allowance] of fixed) {
        if (claimed.has(id)) continue;
        job.allowances.push(allowance);
        job.edited = true;
      }
    }
    if (!job.edited) continue;
    const { payroll, rows } = job;
    let salary = salaryFromPayroll(payroll);
    if (!(salary.luong_thang > 0 && salary.so_ngay_cong_trong_thang > 0)) {
      salaryMap ||= await getSalaryMap(scope.cua_hang_id, [employeeId], new Date(parseMonthKey(month).end - 1), session);
      salary = salaryMap[employeeId] || salary;
    }
    // A batch previously consisting only of overtime has no per-day lines.
    if (!payroll.ngay_cong_thuc_te && rows.some(day => attendanceRegularWorkUnits(day) > 0)) {
      allowanceConfig ||= await PhuCapNhanVien.find({ ...scope, trang_thai: 'active' })
        .populate('danh_muc_phu_cap_id', 'ma_phu_cap ten_phu_cap').session(session).lean();
      job.allowances.push(...allowanceConfig.filter(row => ['theo_ngay_di_lam', 'theo_cong'].includes(row.kieu_tinh)));
    }
    const calculated = buildPayrollPayloadFromGroup({ employeeId, month, rows },
      { [employeeId]: salary }, { [employeeId]: job.allowances }, {}, scope.cua_hang_id, userId);
    job.changes = Object.fromEntries(calculationFields.map(field => [field, calculated[field]]));
  }

  // Protect all existing allocations first. Only redistribute outstanding or
  // released portions of advances already linked to this month's payrolls.
  const ids = payrolls.flatMap(p => [...(p.tam_ung_ids || []),
    ...(p.chi_tiet_tam_ung || []).map(line => line.tam_ung_id)]);
  const advances = ids.length ? await TamUngNhanVien.find({ ...scope, _id: { $in: ids }, trang_thai: 'active' })
    .sort({ ngay_tam_ung: 1, created_at: 1, _id: 1 }).session(session).lean() : [];
  const balances = advanceBalances(advances, [...payrolls.filter(row => paid.has(key(row))), ...drafts]);
  for (const job of jobs) {
    const updated = { ...job.payroll, ...job.changes };
    job.capacity = job.hasWork ? Math.max(0, updated.tong_luong - updated.tong_khoan_tru) : 0;
    job.lines = [];
    for (const balance of balances.values()) {
      const original = balance.payrolls.find(line => line._id === key(job.payroll));
      if (!original) continue;
      const keep = Math.min(original.so_tien, job.capacity);
      if (keep > 0) job.lines.push({ tam_ung_id: balance.advance._id,
        ma_tam_ung_snapshot: balance.advance.ma_tam_ung || '', so_tien: keep });
      balance.remaining += original.so_tien - keep;
      job.capacity -= keep;
    }
  }
  for (const job of jobs) {
    const { payroll, changes } = job;
    const ref = { _id: key(payroll), ma_bang_luong: payroll.ma_bang_luong };
    if (job.cancelled) {
      await writeDraft(scope, payroll, { trang_thai_du_lieu: 'inactive' }, userId, session);
      result.cancelled.push(ref);
      continue;
    }
    if (!job.hasWork) continue;
    const available = Array.from(balances.values(), item => ({ ...item.advance, so_tien: item.remaining }));
    for (const extra of allocateAdvances(available, job.capacity)) {
      balances.get(String(extra.tam_ung_id)).remaining -= extra.so_tien;
      const line = job.lines.find(item => String(item.tam_ung_id) === String(extra.tam_ung_id));
      if (line) line.so_tien += extra.so_tien;
      else job.lines.push(extra);
    }
    const total = job.lines.reduce((sum, line) => sum + line.so_tien, 0);
    if (!job.edited && total === deductedAdvanceTotal(payroll)) continue;
    const gross = changes.tong_luong ?? payroll.tong_luong;
    const deductions = changes.tong_khoan_tru ?? payroll.tong_khoan_tru;
    const net = Math.max(0, gross - deductions - total);
    await writeDraft(scope, payroll, {
      ...changes, chi_tiet_tam_ung: job.lines, tam_ung_ids: job.lines.map(line => line.tam_ung_id),
      tong_tam_ung: total, thuc_nhan: net, con_phai_tra: net
    }, userId, session);
    result.updated.push(ref);
  }
}

module.exports = { paidPayrollIds, sameAttendance, sameWork, reviseMonth, writeDraft, conflict };
