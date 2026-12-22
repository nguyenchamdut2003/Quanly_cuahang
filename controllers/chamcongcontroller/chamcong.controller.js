const {
  NhanVien, ChamCong, PhongBan, ChucDanh, DanhMucKhoanNop, DanhMucPhuCap, BangLuong, ThanhToanLuong
} = require('../../models/chamcong.model');
const {
  getCurrentStoreId, escapeRegex, formatDateKey, formatMonthKey, attendanceWorkUnits, isValidObjectId,
  parseMonthKey, normalizeAttendanceRow, serializeAttendance, contributionFactor, buildContributionRows,
  buildMonthlyPayroll, withEmployeePayrollTransaction, nextPayrollCode, payrollMonthKey,
  loadNoiNopsWithContributionTotals, enrichDanhMucKhoanNopsWithPayrollTotals,
  buildAttendancePayrollWarnings, getSalaryMap
} = require('./chamcong.helpers');

const { paidPayrollIds, sameAttendance, sameWork, reviseMonth, writeDraft, conflict } = require('./chamcong.edit');

function attendanceVersion(day, payroll) {
  return day ? [day._id, day.updated_at ? new Date(day.updated_at).getTime() : 0, payroll?._id || '', payroll?.__v || 0].join('/') : '';
}

exports.index = async function(req, res, next) {
  try {
    var storeId = getCurrentStoreId(req, res);
    if (!storeId) return res.redirect('/cua-hang?error=missing_store');

    var activeTab = String(req.query.tab || '').trim();
    var keyword = String(req.query.keyword || '').trim();
    var keywordRegex = keyword ? new RegExp(escapeRegex(keyword), 'i') : null;

    var employeeQuery = {
      cua_hang_id: storeId,
      trang_thai: 'active'
    };
    var phongBanQuery = { cua_hang_id: storeId };
    var chucDanhQuery = { cua_hang_id: storeId };
    var khoanNopQuery = { cua_hang_id: storeId };
    var phuCapQuery = { cua_hang_id: storeId };

    if (keywordRegex && activeTab === 'departments') {
      phongBanQuery.$or = [
        { ma_phong_ban: keywordRegex },
        { ten_phong_ban: keywordRegex },
        { mo_ta: keywordRegex }
      ];
    }

    if (keywordRegex && activeTab === 'positions') {
      chucDanhQuery.$or = [
        { ma_chuc_danh: keywordRegex },
        { ten_chuc_danh: keywordRegex },
        { mo_ta: keywordRegex }
      ];
    }

    if (keywordRegex && activeTab === 'contributions') {
      khoanNopQuery.$or = [
        { ma_khoan: keywordRegex },
        { ten_khoan: keywordRegex }
      ];
    }

    if (keywordRegex && activeTab === 'allowances') {
      phuCapQuery.$or = [
        { ma_phu_cap: keywordRegex },
        { ten_phu_cap: keywordRegex },
        { mo_ta: keywordRegex }
      ];
    }

    var employees = await NhanVien.find(employeeQuery)
      .select('ma_nhan_vien ten_nhan_vien')
      .sort({ ma_nhan_vien: 1, ten_nhan_vien: 1 })
      .lean();
    var employeeIds = employees.map(function(item) { return item._id; });
    var employeeSalaryMap = await getSalaryMap(storeId, employeeIds);
    employees.forEach(function(item) {
      item.luong = employeeSalaryMap[String(item._id)] || {};
    });

    var phongBans = await PhongBan.find(phongBanQuery)
      .sort({ trang_thai: 1, ma_phong_ban: 1, ten_phong_ban: 1 })
      .lean();

    var chucDanhs = await ChucDanh.find(chucDanhQuery)
      .sort({ trang_thai: 1, ma_chuc_danh: 1, ten_chuc_danh: 1 })
      .lean();

    var danhMucKhoanNops = await enrichDanhMucKhoanNopsWithPayrollTotals(
      storeId,
      await DanhMucKhoanNop.find(khoanNopQuery)
        .populate('noi_nop_id', 'ma_noi_nop ten_noi_nop trang_thai')
        .sort({ ma_khoan: 1, ten_khoan: 1 })
        .lean()
    );

    var noiNops = await loadNoiNopsWithContributionTotals(storeId);

    var danhMucPhuCaps = await DanhMucPhuCap.find(phuCapQuery)
      .sort({ trang_thai: 1, ma_phu_cap: 1, ten_phu_cap: 1 })
      .lean();

    var selectedEmployeeId = String(req.query.nhan_vien_id || req.query.employee || '');
    if (!selectedEmployeeId && employees.length) {
      selectedEmployeeId = String(employees[0]._id);
    }

    res.render('Chamcong/chamcong/index', {
      pageTitle: 'Chấm công',
      activeMenu: 'cham-cong',
      user: req.user,
      flash: req.query || {},
      filter: { keyword: keyword },
      employees: employees,
      phongBans: phongBans,
      chucDanhs: chucDanhs,
      danhMucKhoanNops: danhMucKhoanNops,
      noiNops: noiNops,
      danhMucPhuCaps: danhMucPhuCaps,
      selectedEmployeeId: selectedEmployeeId,
      weekStart: formatDateKey(new Date())
    });
  } catch (error) {
    next(error);
  }
};

exports.getTuan = async function(req, res, next) {
  try {
    var storeId = getCurrentStoreId(req, res);
    var employeeId = String(req.query.nhan_vien_id || req.query.employee || '').trim();
    var monthRange = parseMonthKey(req.query.thang || req.query.month);

    if (!storeId || !employeeId || !isValidObjectId(employeeId) || !monthRange) {
      return res.status(400).json({ success: false, message: 'Dữ liệu chấm công không hợp lệ.' });
    }

    var employee = await NhanVien.findOne({
      _id: employeeId,
      cua_hang_id: storeId
    }).select('_id').lean();
    if (!employee) {
      return res.status(404).json({ success: false, message: 'Không tìm thấy nhân viên.' });
    }

    var rows = await ChamCong.find({
      cua_hang_id: storeId,
      nhan_vien_id: employeeId,
      ngay_cham_cong: {
        $gte: monthRange.start,
        $lt: monthRange.end
      }
    }).sort({ ngay_cham_cong: 1 }).lean();
    var attendanceIds = rows.map(function(row) { return row._id; });
    var payrollMap = {};
    const versions = new Map();
    if (attendanceIds.length) {
      var payrollRows = await BangLuong.find({
        cua_hang_id: storeId,
        nhan_vien_id: employeeId,
        trang_thai_du_lieu: 'active',
        cham_cong_ids: { $in: attendanceIds }
      }).select('_id ma_bang_luong cham_cong_ids trang_thai_thanh_toan da_thanh_toan __v').sort({ created_at: -1 }).lean();
      const paid = await paidPayrollIds(storeId, payrollRows);
      payrollRows.forEach(function(payroll) {
        (payroll.cham_cong_ids || []).forEach(function(attendanceId) {
          var key = String(attendanceId);
          if (!payrollMap[key]) {
            versions.set(key, payroll);
            payrollMap[key] = {
              id: String(payroll._id),
              ma_bang_luong: payroll.ma_bang_luong || '',
              trang_thai_thanh_toan: payroll.trang_thai_thanh_toan || 'chua_thanh_toan',
              khoa_cham_cong: paid.has(String(payroll._id)),
              message: paid.has(String(payroll._id)) ? 'Đã thanh toán, khóa chấm công' : 'Chưa thanh toán, có thể sửa công'
            };
          }
        });
      });
    }

    var salaryAsOf = new Date(monthRange.end.getTime() - 1);
    var salaryMap = await getSalaryMap(storeId, [employeeId], salaryAsOf);
    var salary = salaryMap[employeeId] || {};
    var salaryMonth = Number(salary.luong_thang || 0);
    var standardDays = Number(salary.so_ngay_cong_trong_thang || 0);
    var contributionRows = buildContributionRows(salary, salaryMonth);
    var overtimeFactor = contributionFactor(contributionRows);
    var hasSalary = salaryMonth > 0 && standardDays > 0;

    res.json({
      success: true,
      mode: 'ngay',
      days: rows.map(row => ({
        ...serializeAttendance(row, payrollMap), phien_ban: attendanceVersion(row, versions.get(String(row._id)))
      })),
      cach_tinh_cong: {
        nhan_vien_id: employeeId,
        thang: formatMonthKey(monthRange.start),
        luong_thang: salaryMonth,
        so_ngay_cong_trong_thang: standardDays,
        luong_mot_cong_thuong: hasSalary ? Math.round(salaryMonth / standardDays) : null,
        he_so_tang_ca: overtimeFactor,
        luong_mot_cong_tang_ca: hasSalary ? Math.round((1 / standardDays) * overtimeFactor * salaryMonth) : null,
        khoan_nop: contributionRows.map(function(row) {
          return row.ten_khoan_snapshot || row.ma_khoan_snapshot || 'Khoản nộp';
        })
      }
    });
  } catch (error) {
    next(error);
  }
};

async function saveAttendanceBatch({ storeId, employeeId, userId, rows }, session, employee) {
  // Keep all mutable state inside the transaction callback for retries.
  const scope = { cua_hang_id: storeId, nhan_vien_id: employeeId };
  const dates = new Map();
  for (const row of rows) {
    if (!dates.has(row.ngay_key)) dates.set(row.ngay_key, row);
  }
  const filter = { ...scope, ngay_cham_cong: { $in: [...dates.values()].map(row => row.ngay_cham_cong) } };
  const existing = await ChamCong.find(filter).session(session).lean();
  const existingByDate = new Map(existing.map(row => [formatDateKey(row.ngay_cham_cong), row]));
  const used = existing.length ? await BangLuong.find({
    ...scope, trang_thai_du_lieu: 'active', cham_cong_ids: { $in: existing.map(row => row._id) }
  }).select('cham_cong_ids thang nam trang_thai_thanh_toan da_thanh_toan ma_bang_luong __v').session(session).lean() : [];
  const paid = await paidPayrollIds(storeId, used, session);
  const owners = new Map();
  for (const payroll of used) {
    for (const id of payroll.cham_cong_ids) {
      if (owners.has(String(id))) throw conflict('Một ngày công thuộc nhiều bảng lương. Vui lòng kiểm tra lại.');
      owners.set(String(id), payroll);
    }
  }
  const touched = new Map();
  const changedByMonth = new Map();
  const revisions = { updated: [], cancelled: [] };
  let saved = 0, removed = 0;
  for (const row of dates.values()) {
    const old = existingByDate.get(row.ngay_key);
    const owner = old && owners.get(String(old._id));
    const same = old && sameAttendance(old, row);
    if (owner && same) continue;
    if (owner && paid.has(String(owner._id))) {
      throw conflict('Ngày ' + row.ngay_key.split('-').reverse().join('/') + ' thuộc bảng lương ' +
        owner.ma_bang_luong + ' đã thanh toán một phần hoặc toàn bộ. Không thể sửa ngày này.');
    }
    if (row.phien_ban !== undefined && row.phien_ban !== attendanceVersion(old, owner)) {
      throw conflict('Chấm công đã thay đổi ở phiên khác. Vui lòng tải lại trước khi lưu.');
    }
    if (owner) {
      const month = payrollMonthKey(owner);
      touched.set(String(owner._id), owner);
      if (!sameWork(old, row) || !row.should_save) {
        if (!changedByMonth.has(month)) changedByMonth.set(month, new Set());
        changedByMonth.get(month).add(String(owner._id));
      }
    }
    const query = { ...scope, ngay_cham_cong: row.ngay_cham_cong };
    if (!row.should_save) {
      if (old) {
        const result = await ChamCong.deleteOne(query, { session });
        removed += result.deletedCount || 0;
      }
      continue;
    }
    const changes = {
      ca_sang: row.ca_sang, ca_chieu: row.ca_chieu, tick_tang_ca: row.tick_tang_ca,
      cong_tang_ca: row.cong_tang_ca, ghi_chu: row.ghi_chu
    };
    const initial = { ...query };
    if (userId) {
      changes.nguoi_cap_nhat_id = userId;
      initial.nguoi_tao_id = userId;
    }
    await ChamCong.updateOne(query, { $set: changes, $setOnInsert: initial },
      { upsert: true, runValidators: true, session });
    saved++;
  }

  // A note-only edit still writes the payroll version so it cannot race a payment.
  for (const [id, payroll] of touched) {
    if (!changedByMonth.get(payrollMonthKey(payroll))?.has(id)) {
      await writeDraft(scope, payroll, {}, userId, session);
    }
  }
  for (const [month, changed] of changedByMonth) {
    await reviseMonth(scope, month, changed, userId, session, revisions);
  }

  const current = await ChamCong.find(filter).sort({ ngay_cham_cong: 1 }).session(session).lean();
  const groups = new Map();
  for (const row of current) {
    if (owners.has(String(row._id)) || !(attendanceWorkUnits(row) > 0)) continue;
    const month = formatMonthKey(row.ngay_cham_cong);
    if (!groups.has(month)) groups.set(month, []);
    groups.get(month).push(row);
  }
  const payrolls = [];
  if (groups.size) {
    await NhanVien.populate(employee, [
      { path: 'phong_ban_id', select: 'ten_phong_ban ma_phong_ban', ordered: true, options: { session, lean: true } },
      { path: 'chuc_danh_id', select: 'ten_chuc_danh ma_chuc_danh', ordered: true, options: { session, lean: true } }
    ]);
    for (const [month, days] of groups) {
      const range = parseMonthKey(month);
      const salaryMap = await getSalaryMap(storeId, [employeeId], new Date(range.end.getTime() - 1), session);
      const payload = await buildMonthlyPayroll({ employeeId, employee, month, rows: days },
        salaryMap, storeId, userId, session);
      payload.ma_bang_luong = await nextPayrollCode(storeId, payload.ma_bang_luong, session);
      const [created] = await BangLuong.create([payload], { session });
      payrolls.push({ _id: String(created._id), ma_bang_luong: created.ma_bang_luong });
    }
  }

  const related = current.length ? await BangLuong.find({
    ...scope, trang_thai_du_lieu: 'active', cham_cong_ids: { $in: current.map(row => row._id) }
  }).populate('cham_cong_ids').sort({ nam: -1, thang: -1 }).session(session).lean() : [];
  const payments = related.length ? await ThanhToanLuong.find({
    cua_hang_id: storeId, bang_luong_id: { $in: related.map(row => row._id) },
    trang_thai: 'completed', trang_thai_du_lieu: { $ne: 'inactive' }
  }).populate('phieu_chi_id', 'ma_phieu gia_tri ngay_lap')
    .sort({ ngay_thanh_toan: -1, created_at: -1 }).session(session).lean() : [];
  const paymentMap = {};
  for (const payment of payments) (paymentMap[String(payment.bang_luong_id)] ||= []).push(payment);
  const warnings = buildAttendancePayrollWarnings(related, paymentMap,
    Object.fromEntries([...dates.keys()].map(key => [key, true])),
    Object.fromEntries(current.map(row => [String(row._id), row])));
  return { success: true, message: 'Đã lưu chấm công.', saved, removed, payrolls, warnings,
    updated_payrolls: revisions.updated, cancelled_payrolls: revisions.cancelled };
}

exports.saveTuan = async function(req, res, next) {
  try {
    const storeId = getCurrentStoreId(req, res);
    const userId = req.user && (req.user._id || req.user.id);
    const employeeId = String((req.body && req.body.nhan_vien_id) || '').trim();
    const rows = Array.isArray(req.body && req.body.days) ? req.body.days.map(day => {
      const row = normalizeAttendanceRow(day);
      if (row && day.phien_ban !== undefined) row.phien_ban = day.phien_ban;
      return row;
    }) : [];
    if (!storeId || !isValidObjectId(employeeId) || !rows.length ||
        rows.some(row => !row || !Number.isFinite(row.cong_tang_ca))) {
      return res.status(400).json({ success: false, message: 'Dữ liệu chấm công không hợp lệ.' });
    }
    const result = await withEmployeePayrollTransaction(storeId, employeeId, (session, employee) =>
      saveAttendanceBatch({ storeId, employeeId, userId, rows }, session, employee));
    return res.json(result);
  } catch (error) {
    if (error.statusCode === 409) {
      return res.status(409).json({ success: false, reload: true, message: error.message });
    }
    if (error.code === 11000) {
      return res.status(409).json({ success: false, message: 'Dữ liệu bị trùng, vui lòng tải lại trang và lưu lại.' });
    }
    if ([20, 303].includes(error.code) || /Transaction numbers are only allowed|replica set member/i.test(error.message)) {
      return res.status(503).json({ success: false,
        message: 'Chưa lưu chấm công. MongoDB cần hỗ trợ giao dịch (replica set hoặc cụm phân mảnh).' });
    }
    if (error.statusCode === 404) return res.status(404).json({ success: false, message: error.message });
    return next(error);
  }
};
