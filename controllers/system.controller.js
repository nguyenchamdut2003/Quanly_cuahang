const crypto = require('node:crypto');
const bcrypt = require('bcrypt');
const db = require('../models/db.model');
const { NguoiDung } = require('../models/kiot.model');

const TOKEN_TTL = 5 * 60 * 1000;
const ATTEMPT_WINDOW = 15 * 60 * 1000;
const MAX_ATTEMPTS = 5;
let resetting = false;

function allowed(req) {
  return typeof req.isAuthenticated === 'function' && req.isAuthenticated()
    && req.user && req.user.vai_tro === 'super_admin' && req.user.trang_thai === 'active';
}
function fail(res, status, message) {
  return res.status(status).json({ success: false, message });
}
function saveSession(req) {
  return new Promise((resolve, reject) => req.session.save(err => err ? reject(err) : resolve()));
}
function attempts(req) {
  const value = req.session.resetAttempts;
  if (!value || Date.now() - value.startedAt >= ATTEMPT_WINDOW) {
    req.session.resetAttempts = { startedAt: Date.now(), count: 0 };
  }
  return req.session.resetAttempts;
}
function tokenMatches(value, expected) {
  if (typeof value !== 'string' || typeof expected !== 'string' || !/^[a-f0-9]{64}$/.test(value) || !/^[a-f0-9]{64}$/.test(expected)) return false;
  return crypto.timingSafeEqual(Buffer.from(value, 'hex'), Buffer.from(expected, 'hex'));
}
exports.resetChallenge = async function(req, res) {
  res.set('Cache-Control', 'no-store');
  if (!allowed(req) || !req.session || req.storeHistory) return fail(res, 403, 'Không có quyền reset dữ liệu.');
  if (resetting) return fail(res, 409, 'Đang có yêu cầu reset dữ liệu được xử lý.');
  if (attempts(req).count >= MAX_ATTEMPTS) return fail(res, 429, 'Đã nhập sai mật khẩu quá nhiều lần. Vui lòng thử lại sau 15 phút.');
  try {
    const token = crypto.randomBytes(32).toString('hex');
    req.session.resetChallenge = { token, userId: String(req.user._id), expiresAt: Date.now() + TOKEN_TTL };
    await saveSession(req);
    return res.json({ success: true, token });
  } catch (error) {
    return fail(res, 500, 'Không tạo được xác nhận reset.');
  }
};

exports.resetData = async function(req, res) {
  res.set('Cache-Control', 'no-store');
  if (!allowed(req) || !req.session || req.storeHistory) return fail(res, 403, 'Không có quyền reset dữ liệu.');
  if (!req.is('application/json')) return fail(res, 415, 'Yêu cầu reset không hợp lệ.');
  if (resetting) return fail(res, 409, 'Đang có yêu cầu reset dữ liệu được xử lý.');
  const { password, confirmation, token } = req.body || {};
  const challenge = req.session.resetChallenge;
  if (confirmation !== 'RESET' || typeof password !== 'string' || !password || Buffer.byteLength(password, 'utf8') > 72) {
    return fail(res, 400, 'Vui lòng nhập mật khẩu hiện tại và đúng chữ RESET.');
  }
  if (!challenge || challenge.userId !== String(req.user._id) || Date.now() >= challenge.expiresAt || !tokenMatches(token, challenge.token)) {
    return fail(res, 403, 'Xác nhận reset hết hạn hoặc không hợp lệ. Vui lòng mở lại modal.');
  }
  if (attempts(req).count >= MAX_ATTEMPTS) return fail(res, 429, 'Đã nhập sai mật khẩu quá nhiều lần. Vui lòng thử lại sau 15 phút.');
  resetting = true;
  try {
    // Consume the challenge before any destructive operation. Persist it first.
    delete req.session.resetChallenge;
    await saveSession(req);
    const user = await NguoiDung.findOne({ _id: req.user._id, vai_tro: 'super_admin', trang_thai: 'active' }).select('+password_hash');
    if (!user || !user.password_hash) return fail(res, 403, 'Tài khoản không có quyền reset dữ liệu.');
    if (!await bcrypt.compare(password, user.password_hash)) {
      attempts(req).count += 1;
      await saveSession(req);
      return fail(res, 401, 'Mật khẩu hiện tại không chính xác.');
    }
    await db.connectDB();
    if (!db.mongoose.connection.db) return fail(res, 500, 'Chưa kết nối cơ sở dữ liệu.');
    // Preserve the existing whole-database reset behavior.
    await db.mongoose.connection.db.dropDatabase();
    await new Promise(resolve => req.session.destroy(error => {
      if (error) console.error('[reset-data] Không hủy được phiên đăng nhập sau reset.');
      resolve();
    }));
    res.clearCookie('connect.sid');
    return res.json({ success: true, redirect: '/' });
  } catch (error) {
    console.error('[reset-data] Lỗi xử lý reset.');
    return fail(res, 500, 'Không xác nhận được kết quả reset. Hãy kiểm tra dữ liệu trước khi thử lại.');
  } finally {
    resetting = false;
  }
};
