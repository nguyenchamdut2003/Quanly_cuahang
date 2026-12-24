require('dotenv').config();
var createError = require('http-errors');
var express = require('express');
var path = require('path');
var cookieParser = require('cookie-parser');
var logger = require('morgan');
var session = require('express-session');
var passport = require('./config/passport');
var { CuaHang } = require('./models/kiot.model');
var { dbWriteRequestContext } = require('./utils/dbWriteLogger');
var { createStoreHistoryMiddleware, isStoreHistoryControl } = require('./middlewares/storeHistory.middleware');
var { findSelectedStoreForSalesRead } = require('./middlewares/salesReadStore.middleware');

var healthRouter = require('./routes/health');
var indexRouter = require('./routes/index');
var authRouter = require('./routes/auth');
var profileRouter = require('./routes/profile');
var accountPermissionRouter = require('./routes/accountPermission');
var cuaHangRouter = require('./routes/cuaHang');
var hangHoaRouter = require('./routes/hangHoa');
var vatChuaRouter = require('./routes/vatChua');
var nhaCungCapRouter = require('./routes/nhaCungCap');
var nhapHangRouter = require('./routes/nhapHang');
var kiemKhoRouter = require('./routes/kiemKho');
var banHangRouter = require('./routes/banHang');
var donHangRouter = require('./routes/donHang');
var doiTacGiaoHangRouter = require('./routes/doitacgiaohang/doitacgiaohang');
var doiTacGiaoHangExportRouter = require('./routes/doitacgiaohang/export_doitacgiaohang');
var soQuyRouter = require('./routes/soQuy');
var baoCaoRouter = require('./routes/baoCao');
var khachHangRouter = require('./routes/khachHang');
var xuatDungNoiBoRouter = require('./routes/xuatDungNoiBo');
var xuatHuyRouter = require('./routes/xuatHuy');
var stockVoucherRouter = require('./routes/stockVoucher');
var apiHangHoaNhapRouter = require('./routes/apiHangHoaNhap');
var apiNhaCungCapNhapRouter = require('./routes/apiNhaCungCapNhap');
var apiNhapHangRouter = require('./routes/apiNhapHang');
var apiKhoNghiepVuRouter = require('./routes/apiKhoNghiepVu');
var apiPhieuNhapRouter = require('./routes/apiPhieuNhap');
var apiXuatHuyRouter = require('./routes/apiXuatHuy');
var phieuNhapPrintRouter = require('./routes/phieuNhapPrint');
var thuocTinhApiRouter = require('./routes/thuocTinhApi');
var apiKhoRouter = require('./routes/apiKho');
var apiAddressRouter = require('./routes/apiAddress');
var traHangNhapRouter = require('./routes/traHangNhap');
var apiSoQuyRouter = require('./routes/apiSoQuy');
var shortcutRouter = require('./routes/shortcut');
var systemRouter = require('./routes/system');
var chamCongDanhMucNhanSuRouter = require('./routes/chamcongroutes/danhmuc-nhansu.routes');
var chamCongKhoanNopRouter = require('./routes/chamcongroutes/khoannop.routes');
var chamCongRouter = require('./routes/chamcongroutes/chamcong.routes');
var chamCongNhanVienRouter = require('./routes/chamcongroutes/nhanvien.routes');
var { isPerformanceEnabled } = require('./utils/performance.util');

var app = express();

function isStaticAssetRequestPath(requestPath) {
  return /\.(css|js|png|jpg|jpeg|gif|svg|ico|woff|woff2|ttf|map)$/i.test(requestPath || '');
}

function isDisabledDeleteOrTrashRequest(req) {
  var method = String(req.method || 'GET').toUpperCase();
  var requestPath = String(req.path || '').toLowerCase();
  if (requestPath === '/system/reset-data') return false;
  if (method === 'POST' && /^\/hang-hoa\/groups\/[a-f0-9]{24}\/delete\/?$/.test(requestPath)) return false;
  if (method === 'POST' && /^\/(khach-hang|nha-cung-cap)\/address-types\/[a-f0-9]{24}\/delete\/?$/.test(requestPath)) return false;
  if (method === 'POST' && /^\/hang-hoa\/[a-f0-9]{24}\/delete\/?$/.test(requestPath)) return false;
  if (method === 'POST' && /^\/hang-hoa\/delete-selected\/?$/.test(requestPath)) return false;
  if (method === 'POST' && /^\/nha-cung-cap\/[a-f0-9]{24}\/delete\/?$/.test(requestPath)) return false;
  if (method === 'POST' && /^\/nha-cung-cap\/delete-selected\/?$/.test(requestPath)) return false;
  if (method === 'POST' && /^\/cua-hang\/[a-f0-9]{24}\/delete\/?$/.test(requestPath)) return false;
  // Warehouse lifecycle endpoints enforce authorization and dependencies in a transaction.
  if (method === 'POST' && /^\/cua-hang\/[a-f0-9]{24}\/warehouse\/[a-f0-9]{24}\/delete\/?$/.test(requestPath)) return false;
  if (method === 'DELETE' && /^\/api\/kho\/[a-f0-9]{24}\/?$/.test(requestPath)) return false;
  if (method === 'DELETE' && /^\/chamcongmoi\/api\/bang-luong\/[^/]+$/.test(requestPath)) return false;
  if (requestPath === '/thung-rac' || requestPath.indexOf('/thung-rac/') === 0) return true;
  if (method === 'DELETE') return true;
  return /(^|\/)(delete|delete-selected|trash)(\/|$)/.test(requestPath);
}

function isHeaderStoreDataRequired(req) {
  var requestPath = String(req.path || '');
  return requestPath.indexOf('/cua-hang/api/') !== 0
    && requestPath.indexOf('/api/address/') !== 0;
}

// view engine setup
app.set('views', path.join(__dirname, 'views'));
app.set('view engine', 'ejs');

app.use(function(req, res, next) {
  var render = res.render;
  res.render = function() {
    // A render callback can embed an HTML fragment in a JSON response.
    if (typeof arguments[arguments.length - 1] !== 'function') {
      res.set('Content-Type', 'text/html; charset=utf-8');
    }
    return render.apply(res, arguments);
  };
  next();
});

app.use(logger('dev', {
  skip: function(req) {
    return isStaticAssetRequestPath(req.path);
  }
}));
app.use(dbWriteRequestContext);
app.use(express.json());
app.use(express.urlencoded({ extended: false }));
app.use(cookieParser());
app.get('/favicon.ico', function(req, res) {
  res.status(204).end();
});
app.use(express.static(path.join(__dirname, 'public')));

app.use(session({
  secret: process.env.SESSION_SECRET || 'fallback_secret',
  resave: false,
  saveUninitialized: false,
  cookie: {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production'
  }
}));

app.use(passport.initialize());
app.use(passport.session());
// Uses the account already read by Passport; no role lookup on business requests.
app.use(require('./middlewares/permission.middleware').attach);
app.use(require('./middlewares/permission.middleware').authorize);

if (isPerformanceEnabled()) {
  app.use(function requestTiming(req, res, next) {
    var startedAt = process.hrtime.bigint();

    res.on('finish', function() {
      var durationMs = Number(process.hrtime.bigint() - startedAt) / 1000000;
      var isStaticAsset = isStaticAssetRequestPath(req.path);

      if (isStaticAsset) return;

      var level = durationMs >= 2000
        ? 'VERY SLOW'
        : durationMs >= 1000
          ? 'SLOW'
          : durationMs >= 500
            ? 'WARN'
            : 'OK';

      console.log(
        '[' + level + '] ' + req.method + ' ' + req.originalUrl +
        ' | ' + res.statusCode +
        ' | ' + durationMs.toFixed(2) + ' ms'
      );
    });

    next();
  });
}

app.use('/healthz', healthRouter);

app.use(function(req, res, next) {
  res.locals.originalUrl = req.originalUrl || '/';
  res.locals.query = req.query || {};
  res.locals.refUrl = function(type, id) {
    var safeId = String(id || '').trim();
    if (!safeId) return '';
    const purchaseLink = ['purchase','phieu_nhap','phieu_nhap_tong_hop'].includes(type);
    if (purchaseLink ? !res.locals.can('phieu_nhap.view') : req.user?.vai_tro !== 'super_admin') return '';
    var map = {
      product: '/hang-hoa/' + safeId,
      hang_hoa: '/hang-hoa/' + safeId,
      supplier: '/nha-cung-cap/' + safeId,
      nha_cung_cap: '/nha-cung-cap/' + safeId,
      customer: '/khach-hang/' + safeId,
      khach_hang: '/khach-hang/' + safeId,
      purchase: '/nhap-hang?purchase=' + encodeURIComponent(safeId),
      phieu_nhap: '/nhap-hang?purchase=' + encodeURIComponent(safeId),
      phieu_nhap_tong_hop: '/nhap-hang/tong-hop/' + encodeURIComponent(safeId),
      order: '/don-hang?order=' + encodeURIComponent(safeId),
      don_hang: '/don-hang?order=' + encodeURIComponent(safeId),
      invoice: '/don-hang/hoa-don?invoice=' + encodeURIComponent(safeId),
      hoa_don: '/don-hang/hoa-don?invoice=' + encodeURIComponent(safeId),
      customer_return: '/don-hang/tra-hang?return=' + encodeURIComponent(safeId),
      phieu_tra_hang: '/don-hang/tra-hang?return=' + encodeURIComponent(safeId),
      supplier_return: '/tra-hang-nhap?openReturn=' + encodeURIComponent(safeId),
      phieu_tra_hang_nhap: '/tra-hang-nhap?openReturn=' + encodeURIComponent(safeId),
      stock_check: '/kiem-kho/' + safeId + '/export.csv',
      phieu_kiem_kho: '/kiem-kho/' + safeId + '/export.csv',
      stock_disposal: '/xuat-huy/' + safeId,
      phieu_xuat_huy: '/xuat-huy/' + safeId,
      internal_issue: '/xuat-dung-noi-bo/' + safeId + '/export.xlsx',
      phieu_xuat_noi_bo: '/xuat-dung-noi-bo/' + safeId + '/export.xlsx',
      lot: '/lo-hang/' + safeId,
      lo_hang: '/lo-hang/' + safeId,
      receipt: '/so-quy/phieu-thu-chi/' + safeId,
      phieu_thu_chi: '/so-quy/phieu-thu-chi/' + safeId,
      warehouse: '/cua-hang?kho=' + encodeURIComponent(safeId),
      kho: '/cua-hang?kho=' + encodeURIComponent(safeId),
      cashbook: '/so-quy?so_quy_id=' + encodeURIComponent(safeId),
      so_quy: '/so-quy?so_quy_id=' + encodeURIComponent(safeId),
      nhap_vat_chua: '/vat-chua?nhap_vat_chua=' + encodeURIComponent(safeId),
      xuat_vat_chua: '/vat-chua?xuat_vat_chua=' + encodeURIComponent(safeId),
      payroll: '/cham-cong?tab=payroll&bang_luong=' + encodeURIComponent(safeId),
      bang_luong: '/cham-cong?tab=payroll&bang_luong=' + encodeURIComponent(safeId),
      advance: '/cham-cong?tab=employees&tam_ung=' + encodeURIComponent(safeId),
      tam_ung: '/cham-cong?tab=employees&tam_ung=' + encodeURIComponent(safeId)
    };
    return map[type] || '';
  };
  res.locals.refLink = function(type, doc, text, attrs) {
    var id = doc && doc._id ? doc._id : doc;
    var label = String(text || (doc && (doc.ma_hang || doc.ma_ncc || doc.ma_khach_hang || doc.ma_phieu_nhap || doc.ma_nhap_vat_chua || doc.ma_xuat_vat_chua || doc.ma_don_hang || doc.ma_hoa_don || doc.ma_lo || doc.ma_van_don || doc.ma_phieu || doc.ma_kho || doc.ten_so_quy)) || '--');
    var escape = function(value) {
      return String(value).replace(/[&<>"']/g, function(char) {
        return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char];
      });
    };
    var href = res.locals.refUrl(type, id);
    if (!href) return escape(label);
    return '<a class="ref-link" href="' + escape(href) + '"' + (attrs ? ' ' + attrs : '') + '>' + escape(label) + '</a>';
  };
  next();
});

app.use(createStoreHistoryMiddleware(CuaHang));

app.use(async (req, res, next) => {
  res.locals.user = req.user || null;
  res.locals.forcePasswordChange = !!(req.user && req.user.must_change_password);
  res.locals.currentStore = null;
  req.currentStore = null;
  res.locals.availableStores = [];

  if (!req.user) {
    return next();
  }

  if (!isHeaderStoreDataRequired(req) && !req.storeHistory) {
    return next();
  }

  try {
    const selectedForSalesRead = await findSelectedStoreForSalesRead(req, CuaHang);
    if (selectedForSalesRead && !selectedForSalesRead.deleted_at) {
      const selectedId = String(selectedForSalesRead._id);
      req.user.cua_hang_id = selectedId;
      if (req.session) req.session.cua_hang_id = selectedId;
      req.currentStore = res.locals.currentStore = selectedForSalesRead;
      return next();
    }
    // Missing or inactive selection follows the original fallback and guard.
    const scopeFilter = {};
    if (req.user.vai_tro !== 'super_admin' && !req.user.phan_quyen?.tat_ca_cua_hang) scopeFilter._id = { $in: req.user.phan_quyen?.cua_hang_ids || [] };
    const stores = (await CuaHang.find({
      ...scopeFilter,
      trang_thai: 'active',
      $or: [
        { deleted_at: null },
        { deleted_at: { $exists: false } }
      ]
    })
      .sort({ ma_cua_hang: 1, created_at: 1 })
      .lean()).filter(function(store) { return !store.deleted_at; });
    res.locals.availableStores = stores;

    if (req.storeHistory) {
      res.locals.currentStore = res.locals.historyStore;
      req.currentStore = res.locals.currentStore;
      return next();
    }

    const activeIds = new Set(stores.map(function(s) { return String(s._id); }));
    const uid = req.user.cua_hang_id ? String(req.user.cua_hang_id._id || req.user.cua_hang_id) : '';
    const sessionStore = req.session && req.session.cua_hang_id;
    const sid = sessionStore ? String(sessionStore._id || sessionStore).trim() : '';
    const isCashbookRequest = /^\/(?:api\/)?so-quy(?:\/|$)/i.test(String(req.path || ''));
    if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) && !isStoreHistoryControl(req)
      && ((sid && !activeIds.has(sid)) || (!sid && uid && !activeIds.has(uid)))) {
      if (req.session) delete req.session.cua_hang_id;
      req.user.cua_hang_id = null;
      return res.status(409).json({ success: false, code: 'STORE_UNAVAILABLE', message: 'Cửa hàng đang chọn đã ngừng hoạt động hoặc không còn tồn tại. Vui lòng chọn cửa hàng đang hoạt động trước khi ghi dữ liệu.' });
    }

    var selectedId = '';
    // An explicit selection belongs to this session; the account value is its
    // fallback after login. Cashbook requests must never silently pick a
    // different store when the selected one disappeared or became inactive.
    if (sid && activeIds.has(sid)) selectedId = sid;
    else if (uid && activeIds.has(uid) && (!isCashbookRequest || !sid)) selectedId = uid;
    else if (!isCashbookRequest && stores.length) selectedId = String(stores[0]._id);

    // The header and business controllers must share the same active store,
    // including the default chosen after creating/importing stores or a reset.
    req.user.cua_hang_id = selectedId || null;
    if (req.session) {
      if (selectedId) req.session.cua_hang_id = selectedId;
      else delete req.session.cua_hang_id;
    }

    res.locals.currentStore = selectedId
      ? stores.find(function(s) { return String(s._id) === selectedId; }) || null
      : null;
    req.currentStore = res.locals.currentStore;
    if (!selectedId && req.permissionPolicy && req.user.vai_tro !== 'super_admin') {
      return require('./middlewares/permission.middleware').deny(req,res,403,'Bạn chưa được cấp cửa hàng đang hoạt động.');
    }
    next();
  } catch (error) {
    next(error);
  }
});

app.use(function(req, res, next) {
  res.locals.trashCount = 0;
  next();
});

app.use(function(req, res, next) {
  if (!isDisabledDeleteOrTrashRequest(req)) return next();
  var message = 'Chức năng xóa dữ liệu và thùng rác đã được tắt. Chỉ giữ chức năng reset dữ liệu.';
  if (req.xhr || (req.headers.accept || '').indexOf('application/json') !== -1) {
    return res.status(410).json({ success: false, message: message });
  }
  return next(createError(410, message));
});

app.use('/', authRouter);
app.use('/', indexRouter);
app.use('/profile', profileRouter);
app.use('/phan-quyen-tai-khoan', accountPermissionRouter);
app.use('/cua-hang', cuaHangRouter);
app.use('/hang-hoa', hangHoaRouter);
app.use('/vat-chua/xuat', require('./routes/vatChuaXuat'));
app.use('/vat-chua', vatChuaRouter);
app.use('/nha-cung-cap', nhaCungCapRouter);
app.use('/nhap-hang', nhapHangRouter);
app.use('/tra-hang-nhap', traHangNhapRouter);
app.use('/kiem-kho', kiemKhoRouter);
app.use('/ban-hang', banHangRouter);

app.use('/api/hang-hoa', apiHangHoaNhapRouter);
app.use('/api/nha-cung-cap', apiNhaCungCapNhapRouter);
app.use('/', thuocTinhApiRouter);
app.use('/phieu-nhap', phieuNhapPrintRouter);
app.use('/api/phieu-nhap', apiPhieuNhapRouter);
app.use('/api/kho', apiKhoNghiepVuRouter);
app.use('/api/xuat-huy', apiXuatHuyRouter);
app.use('/api/nhap-hang', apiNhapHangRouter);

app.use('/api/so-quy', apiSoQuyRouter);
app.use('/api', apiKhoRouter);
app.use('/api/address', apiAddressRouter);

app.use('/api/don-hang', donHangRouter);
app.use('/doi-tac-giao-hang', doiTacGiaoHangRouter);
app.use('/doi-tac-giao-hang', doiTacGiaoHangExportRouter);
app.use('/don-hang', donHangRouter);
app.use('/so-quy', soQuyRouter);
app.use('/bao-cao', baoCaoRouter);
app.use('/khach-hang', khachHangRouter);
app.use('/chung-tu-kho', stockVoucherRouter);
app.use('/xuat-dung-noi-bo', xuatDungNoiBoRouter);
app.use('/xuat-huy', xuatHuyRouter);
app.use('/', chamCongDanhMucNhanSuRouter);
app.use('/cham-cong', chamCongRouter);
app.use('/chamcongmoi/api', chamCongRouter);
app.use('/chamcongmoi/api/nhan-vien', chamCongNhanVienRouter);
app.use('/chamcongmoi/khoan-nop', chamCongKhoanNopRouter);
app.use('/system', systemRouter);
app.use('/', shortcutRouter);

// catch 404 and forward to error handler
app.use(function(req, res, next) {
  next(createError(404));
});

// error handler
app.use(function(err, req, res, next) {
  if (res.headersSent) return next(err);
  if (/^\/nhap-hang\/api\/[^/]+\/list-detail\/?$/i.test(req.path)) {
    const status = Number(err.status || err.statusCode);
    const code = Number.isInteger(status) && status >= 400 && status < 600 ? status : 500;
    if (code >= 500) console.error('[NHAP_HANG][LIST_DETAIL]', err);
    res.set('Cache-Control', 'no-store');
    return res.status(code).type('application/json').json({
      success: false,
      message: 'Không tải được chi tiết phiếu nhập. Vui lòng thử lại.'
    });
  }
  // set locals, only providing error in development
  res.locals.message = err.message;
  res.locals.error = req.app.get('env') === 'development' ? err : {};

  // render the error page
  res.status(err.status || err.statusCode || 500);
  res.render('error');
});

module.exports = app;
