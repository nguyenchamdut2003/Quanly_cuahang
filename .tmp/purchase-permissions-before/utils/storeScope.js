const permissionCore = require('../public/javascripts/permission-core');
var mongoose = require('mongoose');
var { CuaHang } = require('../models/kiot.model');

function resolveUserStoreId(req) {
  var userStore = req && req.user && req.user.cua_hang_id;
  var sessionStore = req && req.session && req.session.cua_hang_id;
  for (var value of [userStore, sessionStore]) {
    var id = String(value && value._id || value || '').trim();
    if (mongoose.Types.ObjectId.isValid(id)) return id;
  }
  return '';
}

async function resolveStoreId(req) {
  var sessionStoreId = req && req.session ? String(req.session.cua_hang_id || '').trim() : '';
  if (sessionStoreId && mongoose.Types.ObjectId.isValid(sessionStoreId)) return sessionStoreId;
  var userStoreId = req && req.user ? String(req.user.cua_hang_id || '').trim() : '';
  if (userStoreId && mongoose.Types.ObjectId.isValid(userStoreId)) return userStoreId;
  var activeStore = await CuaHang.findOne({ trang_thai: 'active' }).sort({ created_at: 1 }).lean();
  return activeStore ? String(activeStore._id) : '';
}

function storeScopeError(message, statusCode, code) {
  return Object.assign(new Error(message), { status: statusCode, statusCode, code });
}

function storeIdText(value) {
  return String(value && value._id || value || '').trim();
}

function clearUnavailableStoreSelection(req, selectedId) {
  if (req.session) {
    if (storeIdText(req.session.cua_hang_id) === selectedId) delete req.session.cua_hang_id;
    if (storeIdText(req.session.history_cua_hang_id) === selectedId) {
      delete req.session.history_cua_hang_id;
      delete req.session.historyPreviousStoreId;
    }
  }
  if (req.user && storeIdText(req.user.cua_hang_id) === selectedId) req.user.cua_hang_id = null;
}

// Cashbook reads and writes use the same validated Header/session selection.
// This opt-in resolver leaves legacy callers' fallback policies unchanged.
async function resolveCurrentStoreId(req, options = {}) {
  if (!req || !req.user || typeof req.isAuthenticated === 'function' && !req.isAuthenticated()) {
    throw storeScopeError('Vui lòng đăng nhập lại.', 401, 'STORE_UNAUTHORIZED');
  }
  if (req.user.trang_thai !== 'active' || permissionCore.permissions(req.user).length === 0) {
    throw storeScopeError('Bạn không có quyền truy cập Sổ quỹ.', 403, 'STORE_FORBIDDEN');
  }
  let value;
  if (Object.prototype.hasOwnProperty.call(options, 'currentStore')) value = options.currentStore;
  else if (Object.prototype.hasOwnProperty.call(req, 'currentStore')) value = req.currentStore;
  else value = req.session && req.session.cua_hang_id || req.user.cua_hang_id;
  const selectedId = storeIdText(value);
  if (!selectedId) throw storeScopeError('Vui lòng chọn cửa hàng đang làm việc.', 400, 'STORE_SELECTION_REQUIRED');
  if (!mongoose.isObjectIdOrHexString(selectedId)) {
    clearUnavailableStoreSelection(req, selectedId);
    throw storeScopeError('Cửa hàng đang chọn không hợp lệ. Vui lòng chọn lại cửa hàng.', 409, 'STORE_UNAVAILABLE');
  }
  const Model = options.model || CuaHang;
  const store = await Model.findOne({ _id: selectedId, deleted_at: null })
    .setOptions({ strictQuery: false }).select('_id trang_thai deleted_at').lean();
  if (!store || store.deleted_at) {
    clearUnavailableStoreSelection(req, selectedId);
    throw storeScopeError('Cửa hàng đang chọn không còn tồn tại. Vui lòng chọn lại cửa hàng.', 409, 'STORE_UNAVAILABLE');
  }
  const authorizedHistory = req.storeHistory === true && req.user.vai_tro === 'super_admin'
    && storeIdText(req.session && req.session.history_cua_hang_id) === selectedId;
  if (store.trang_thai !== 'active' && !(store.trang_thai === 'inactive' && authorizedHistory)) {
    clearUnavailableStoreSelection(req, selectedId);
    throw storeScopeError('Cửa hàng đang chọn đã ngừng hoạt động. Vui lòng chọn cửa hàng đang hoạt động hoặc mở chế độ tra cứu lịch sử theo quyền.', 409, 'STORE_UNAVAILABLE');
  }
  if (options.write && (store.trang_thai !== 'active' || req.storeHistory)) {
    throw storeScopeError('Đang tra cứu lịch sử cửa hàng Ngừng hoạt động; không được tạo giao dịch thu/chi mới.', 403, 'STORE_HISTORY_READ_ONLY');
  }
  return selectedId;
}

function parseDateInput(value) {
  var raw = String(value || '').trim();
  if (!raw) return undefined;
  var d = new Date(raw);
  if (Number.isNaN(d.getTime())) return undefined;
  return d;
}

module.exports = {
  resolveStoreId,
  resolveUserStoreId,
  resolveCurrentStoreId,
  parseDateInput
};
