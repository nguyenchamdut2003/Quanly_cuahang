const { BangLuong, ThanhToanLuong } = require('../../models/chamcong.model');
const { taoPhieuThuChi } = require('../../services/soQuy.service');
const { mongoose } = require('../../models/db.model');
const {
  getCurrentStoreId, isValidObjectId, parseMoney, normalizeUnpaidPayrollAdvances,
  normalizeMissingPayrollSalary, enrichPayrollEmployerRates, buildEmployerContributionSummary,
  calcEmployerPaymentShare, serializeBangLuong
} = require('./chamcong.helpers');
const {
  employeeContributionLines, allocateEmployeeWithholding, splitWithholding
} = require('../../services/payrollWithholding.service');

const fail = (message, statusCode = 400) => Object.assign(new Error(message), { statusCode });
const idOf = value => String(value && value._id || value || '');

function readMoney(value) {
  if (value != null && value !== '' && (typeof value === 'number'
    ? !Number.isSafeInteger(value) || value < 0
    : typeof value !== 'string' || !/^[\d.,\s]+$/.test(value))) throw fail('Số tiền thanh toán không hợp lệ.');
  const result = parseMoney(value);
  if (!Number.isSafeInteger(result) || result < 0) throw fail('Số tiền thanh toán không hợp lệ.');
  return result;
}

async function preparePayroll(storeId, payrollId, userId) {
  let payroll = await BangLuong.findOne({ _id: payrollId, cua_hang_id: storeId, trang_thai_du_lieu: 'active' })
    .populate('cham_cong_ids').lean();
  if (!payroll) throw fail('Không tìm thấy bảng lương.', 404);
  payroll = await normalizeUnpaidPayrollAdvances(storeId, payroll, userId);
  payroll = await normalizeMissingPayrollSalary(storeId, payroll, userId);
  return enrichPayrollEmployerRates(storeId, payroll, userId);
}

function paymentsQuery(storeId, payrollId, session, extra = {}) {
  return ThanhToanLuong.find({ cua_hang_id: storeId, bang_luong_id: payrollId,
    trang_thai: 'completed', trang_thai_du_lieu: { $ne: 'inactive' }, ...extra })
    .populate('phieu_chi_id', 'ma_phieu gia_tri ngay_lap')
    .populate('phieu_thu_id', 'ma_phieu gia_tri ngay_lap')
    .session(session || null).sort({ ngay_thanh_toan: -1, created_at: -1 }).lean();
}

function receiptResult(receipt, payroll) {
  return receipt && receipt._id ? { _id: idOf(receipt), ma_phieu: receipt.ma_phieu || '',
    gia_tri: Number(receipt.gia_tri || 0), ma_chung_tu_goc: payroll.ma_bang_luong || '' } : null;
}

function paymentResponse(payroll, payments, replay = false) {
  const salary = payments.find(row => !row.loai_thanh_toan || row.loai_thanh_toan === 'nhan_vien');
  const employer = payments.find(row => row.loai_thanh_toan === 'nsdld');
  const employee = payments.find(row => row.loai_thanh_toan === 'nld');
  const paymentRow = row => row ? { _id: idOf(row), so_tien: Number(row.so_tien || 0) } : null;
  return { success: true, replay, message: replay ? 'Lần thanh toán này đã được ghi nhận.'
    : 'Đã thanh toán lương' + (employee ? ', tạo phiếu thu NLĐ' : '') + (employer ? ' và phiếu chi NSDLĐ.' : '.'),
    payment: paymentRow(salary), receipt: receiptResult(salary && salary.phieu_chi_id, payroll),
    payment_nsdld: paymentRow(employer), receipt_nsdld: receiptResult(employer && employer.phieu_chi_id, payroll),
    payment_nld: paymentRow(employee), receipt_nld: receiptResult(employee && employee.phieu_thu_id, payroll),
    bang_luong: { _id: idOf(payroll), da_thanh_toan: Number(payroll.da_thanh_toan || 0),
      con_phai_tra: Number(payroll.con_phai_tra || 0), trang_thai_thanh_toan: payroll.trang_thai_thanh_toan } };
}

exports.getBangLuongThanhToan = async function(req, res, next) {
  try {
    const storeId = getCurrentStoreId(req, res), payrollId = String(req.params.id || '').trim();
    if (!storeId || !isValidObjectId(payrollId)) throw fail('Bảng lương không hợp lệ.');
    const payroll = await preparePayroll(storeId, payrollId, req.user && (req.user._id || req.user.id));
    const payments = await paymentsQuery(storeId, payrollId);
    const summary = serializeBangLuong(payroll, { [payrollId]: payments });
    return res.json({ success: true, bang_luong_id: payrollId, ma_bang_luong: payroll.ma_bang_luong || '',
      phien_ban_luong: Number(payroll.__v || 0),
      tong_luong: Number(payroll.thuc_nhan || 0), da_thanh_toan: summary.da_thanh_toan,
      da_tra: summary.da_tra, con_thanh_toan: summary.con_can_tra,
      tong_nsdld: summary.tong_nsdld, da_tra_nsdld: summary.da_tra_nsdld, con_nsdld: summary.con_nsdld,
      tong_nld: summary.tong_nld, da_thu_nld: summary.da_thu_nld, con_nld: summary.con_nld,
      employee_lines: employeeContributionLines(payroll), thanh_toans_nld: summary.thanh_toans_nld,
      payroll_lines: summary.payroll_lines, employer_lines: summary.employer_lines });
  } catch (error) {
    if (error.statusCode) return res.status(error.statusCode).json({ success: false, message: error.message });
    return next(error);
  }
};

exports.createBangLuongPhieuChi = async function(req, res, next) {
  let session;
  try {
    const storeId = getCurrentStoreId(req, res), payrollId = String(req.params.id || '').trim();
    if (!storeId || !isValidObjectId(payrollId)) throw fail('Bảng lương không hợp lệ.');
    const body = req.body || {}, userId = req.user && (req.user._id || req.user.id);
    if (body.payment_request_key != null && typeof body.payment_request_key !== 'string') throw fail('Mã lần thanh toán không hợp lệ.');
    const requestKey = String(body.payment_request_key || '').trim();
    if (requestKey.length > 120) throw fail('Mã lần thanh toán không hợp lệ.');
    const cash = readMoney(body.tien_mat), transfer = readMoney(body.chuyen_khoan), amount = cash + transfer;
    const employerCash = readMoney(body.nsdld_tien_mat), employerTransfer = readMoney(body.nsdld_chuyen_khoan);
    if (!Number.isSafeInteger(amount) || !Number.isSafeInteger(employerCash + employerTransfer)) throw fail('Số tiền thanh toán không hợp lệ.');
    const cashBook = String(body.so_quy_tien_mat_id || '').trim(), bankBook = String(body.so_quy_chuyen_khoan_id || '').trim();
    const employerCashBook = String(body.nsdld_so_quy_tien_mat_id || '').trim();
    const employerBankBook = String(body.nsdld_so_quy_chuyen_khoan_id || '').trim();
    await preparePayroll(storeId, payrollId, userId);
    session = await mongoose.startSession();
    let response;
    await session.withTransaction(async () => {
      // Serialize with other payments and payroll deletion before checking balances.
      let payroll = await BangLuong.findOneAndUpdate({ _id: payrollId, cua_hang_id: storeId, trang_thai_du_lieu: 'active' },
        { $inc: { __v: 1 } }, { returnDocument: 'after', session }).lean();
      if (!payroll) throw fail('Không tìm thấy bảng lương.', 404);
      if (requestKey) {
        const existing = await paymentsQuery(storeId, payrollId, session, { request_key: requestKey });
        const original = existing.find(row => row.loai_thanh_toan === 'nhan_vien');
        if (original) {
          const originalEmployer = existing.find(row => row.loai_thanh_toan === 'nsdld') || {};
          if (Number(original.tien_mat || 0) !== cash || Number(original.chuyen_khoan || 0) !== transfer
            || cash > 0 && idOf(original.so_quy_tien_mat_id) !== cashBook
            || transfer > 0 && idOf(original.so_quy_chuyen_khoan_id) !== bankBook
            || Number(originalEmployer.tien_mat || 0) !== employerCash || Number(originalEmployer.chuyen_khoan || 0) !== employerTransfer
            || employerCash > 0 && idOf(originalEmployer.so_quy_tien_mat_id) !== employerCashBook
            || employerTransfer > 0 && idOf(originalEmployer.so_quy_chuyen_khoan_id) !== employerBankBook) {
            throw fail('Mã lần thanh toán đã được dùng cho dữ liệu khác.', 409);
          }
          response = paymentResponse(payroll, existing, true);
          return;
        }
      }
      // A successful retry with the same request key is handled above. The write
      // lock already incremented __v, so compare with the pre-lock revision.
      if (body.phien_ban_luong != null && Number(body.phien_ban_luong) !== payroll.__v - 1) {
        throw fail('Bảng lương đã thay đổi. Vui lòng mở lại thanh toán để xem số tiền mới.', 409);
      }
      payroll = await enrichPayrollEmployerRates(storeId, payroll, userId, { session });
      const due = Math.max(0, Number(payroll.thuc_nhan || 0) - Number(payroll.da_thanh_toan || 0));
      if (!(amount > 0)) throw fail('Số tiền thanh toán phải lớn hơn 0.');
      if (amount > due) throw fail('Số tiền thanh toán không được vượt số còn phải trả.');
      if (cash > 0 && !cashBook || transfer > 0 && !bankBook) throw fail('Vui lòng chọn sổ quỹ cho tiền thanh toán lương.');
      const previous = await paymentsQuery(storeId, payrollId, session);
      const paidEmployer = previous.filter(row => row.loai_thanh_toan === 'nsdld').reduce((sum, row) => sum + Number(row.so_tien || 0), 0);
      const expectedEmployer = calcEmployerPaymentShare(buildEmployerContributionSummary(payroll).tong, paidEmployer, due, amount);
      if (employerCash + employerTransfer !== expectedEmployer) throw fail('Số tiền chi NSDLĐ phải bằng ' + expectedEmployer.toLocaleString('vi-VN') + ' (theo tỷ lệ lần thanh toán lương).');
      if (employerCash > 0 && !employerCashBook || employerTransfer > 0 && !employerBankBook) throw fail('Vui lòng chọn sổ quỹ cho chi NSDLĐ.');
      const withholding = allocateEmployeeWithholding(payroll, amount);
      const split = splitWithholding(withholding.total, cash, transfer);
      if (![withholding.total, expectedEmployer, cash + split.tien_mat, transfer + split.chuyen_khoan, amount + withholding.total].every(Number.isSafeInteger)) {
        throw fail('Số tiền trên chứng từ vượt giới hạn cho phép.');
      }
      const employeeLabel = [payroll.ma_nhan_vien_snapshot, payroll.ten_nhan_vien_snapshot].filter(Boolean).join(' - ');
      const now = new Date(), sourceCode = payroll.ma_bang_luong || '';
      const commonReceipt = { ngay_lap: now, cua_hang_id: storeId, chi_nhanh_id: req.session && req.session.chi_nhanh_id,
        nguoi_tao_id: userId, hach_toan: false, nhom_doi_tuong: 'nhan_vien', nhan_vien_id: payroll.nhan_vien_id,
        bang_luong_id: payroll._id, doi_tuong: employeeLabel, document_type: 'khac', payment_v2: true,
        ma_chung_tu_goc: sourceCode, chung_tu_khac: sourceCode };
      const receiptMoney = (cashAmount, bankAmount, cashId, bankId) => ({
        gia_tri: cashAmount + bankAmount, so_quy_id: cashAmount > 0 ? cashId : bankId,
        so_quy_tien_mat_id: cashId || undefined, so_quy_chuyen_khoan_id: bankId || undefined,
        phuong_thuc_thanh_toan: bankAmount > 0 && !cashAmount ? 'chuyen_khoan' : 'tien_mat',
        chi_tiet_thanh_toan: { tien_mat: cashAmount, chuyen_khoan: bankAmount, tien_tra_khach: 0,
          so_quy_tien_mat_id: cashAmount > 0 ? cashId : undefined, so_quy_chuyen_khoan_id: bankAmount > 0 ? bankId : undefined }
      });
      const commonPayment = { cua_hang_id: storeId, bang_luong_id: payroll._id, ngay_thanh_toan: now,
        nguoi_thanh_toan_id: userId, request_key: requestKey || undefined, trang_thai: 'completed', trang_thai_du_lieu: 'active' };
      // Gross outflow plus the matching withheld receipt equals the actual net
      // salary on each selected book. Never add a receipt to a net-only outflow.
      const salaryReceipt = await taoPhieuThuChi({ ...commonReceipt,
        ...receiptMoney(cash + split.tien_mat, transfer + split.chuyen_khoan, cashBook, bankBook),
        loai_phieu: 'chi', loai_thu_chi: 'Thanh toán lương nhân viên',
        ghi_chu: 'Thanh toán lương ' + sourceCode + '; thực trả ' + amount + '; khấu trừ NLĐ ' + withholding.total
      }, { session });
      const [salaryPayment] = await ThanhToanLuong.create([{ ...commonPayment, loai_thanh_toan: 'nhan_vien',
        so_tien: amount, tien_mat: cash, chuyen_khoan: transfer, so_quy_tien_mat_id: cashBook || undefined,
        so_quy_chuyen_khoan_id: bankBook || undefined, ma_tham_chieu: salaryReceipt.ma_phieu,
        phieu_chi_id: salaryReceipt._id, ghi_chu: 'Thanh toán lương ' + sourceCode }], { session });
      const resultPayments = [{ ...salaryPayment.toObject(), phieu_chi_id: salaryReceipt }];
      if (withholding.total > 0) {
        const employeeReceipt = await taoPhieuThuChi({ ...commonReceipt,
          ...receiptMoney(split.tien_mat, split.chuyen_khoan, cashBook, bankBook),
          loai_phieu: 'thu', loai_thu_chi: 'Thu khoản khấu trừ NLĐ',
          ghi_chu: 'Khấu trừ NLĐ theo bảng lương ' + sourceCode + ': ' + withholding.lines.map(row =>
            (row.ten_khoan_snapshot || row.ma_khoan_snapshot || 'Khoản trừ') + ' ' + row.so_tien).join('; ')
        }, { session });
        const [employeePayment] = await ThanhToanLuong.create([{ ...commonPayment, loai_thanh_toan: 'nld',
          thanh_toan_luong_goc_id: salaryPayment._id, so_tien: withholding.total,
          tien_mat: split.tien_mat, chuyen_khoan: split.chuyen_khoan, so_quy_tien_mat_id: split.tien_mat > 0 ? cashBook : undefined,
          so_quy_chuyen_khoan_id: split.chuyen_khoan > 0 ? bankBook : undefined,
          ma_tham_chieu: employeeReceipt.ma_phieu, phieu_thu_id: employeeReceipt._id,
          chi_tiet_khoan_nop: withholding.lines, ghi_chu: 'Thu khấu trừ NLĐ theo bảng lương ' + sourceCode
        }], { session });
        resultPayments.push({ ...employeePayment.toObject(), phieu_thu_id: employeeReceipt });
      }
      if (expectedEmployer > 0) {
        const employerReceipt = await taoPhieuThuChi({ ...commonReceipt,
          ...receiptMoney(employerCash, employerTransfer, employerCashBook, employerBankBook),
          nhom_doi_tuong: 'khac', doi_tuong: 'Người sử dụng lao động - ' + employeeLabel,
          loai_phieu: 'chi', loai_thu_chi: 'Chi khoản nộp NSDLĐ', ghi_chu: 'Chi NSDLĐ theo bảng lương ' + sourceCode
        }, { session });
        const [employerPayment] = await ThanhToanLuong.create([{ ...commonPayment, loai_thanh_toan: 'nsdld',
          thanh_toan_luong_goc_id: salaryPayment._id, so_tien: expectedEmployer, tien_mat: employerCash,
          chuyen_khoan: employerTransfer, so_quy_tien_mat_id: employerCashBook || undefined,
          so_quy_chuyen_khoan_id: employerBankBook || undefined, ma_tham_chieu: employerReceipt.ma_phieu,
          phieu_chi_id: employerReceipt._id, ghi_chu: 'Chi NSDLĐ theo bảng lương ' + sourceCode
        }], { session });
        resultPayments.push({ ...employerPayment.toObject(), phieu_chi_id: employerReceipt });
      }
      const nextPaid = Number(payroll.da_thanh_toan || 0) + amount;
      const nextDue = Math.max(0, Number(payroll.thuc_nhan || 0) - nextPaid);
      Object.assign(payroll, { da_thanh_toan: nextPaid, con_phai_tra: nextDue,
        trang_thai_thanh_toan: nextDue > 0 ? 'thanh_toan_mot_phan' : 'da_thanh_toan' });
      await BangLuong.updateOne({ _id: payrollId, cua_hang_id: storeId }, { $set: {
        da_thanh_toan: nextPaid, con_phai_tra: nextDue, trang_thai_thanh_toan: payroll.trang_thai_thanh_toan,
        nguoi_cap_nhat_id: userId } }, { session, runValidators: true });
      response = paymentResponse(payroll, resultPayments);
    });
    return res.json(response);
  } catch (error) {
    if (error.statusCode) return res.status(error.statusCode).json({ success: false, message: error.message });
    if (error.code === 11000) return res.status(409).json({ success: false, message: 'Có chứng từ thanh toán trùng. Vui lòng tải lại bảng lương.' });
    return next(error);
  } finally {
    if (session) await session.endSession();
  }
};
