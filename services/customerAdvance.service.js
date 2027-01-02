'use strict';
const { DonHang, CTDonHang, HoaDonBanHang, KhachHang, CongNoKhachHang, Counter, PhieuThuChi } = require('../models/kiot.model');
const { PhieuTamUng } = require('../models/tamung.model');
const Entry = require('../models/advanceEntry.model');
const { computeNetPaidFromReceiptRows, receiptRowsForNetPaidFilter } = require('../utils/customerPayment');
const { invoiceBalance, loadInvoiceBalances } = require('./salesReturnSettlement.service');
const id = v => String(v?._id || v || '');
const active = { trang_thai_du_lieu: { $in: ['active', null, ''] }, trang_thai: { $nin: ['merged', 'cancelled'] } };
const allocation = { $in: ['dat_hang','hoa_don','chuyen','nhan','huy'] };
const total = rows => rows.reduce((sum, r) => sum + r.so_tien, 0);
function check(ok, message) {
  if (!ok) throw Object.assign(new Error(message), { statusCode: 400 });
}
function money(value) {
  const n = Number(value);
  check((typeof value === 'number' || (typeof value === 'string' && /^\d+$/.test(value))) && Number.isSafeInteger(n) && n > 0, 'Số tiền cấn phải là số nguyên dương.');
  return n;
}
function context(store, customer, user, session, note) {
  check(store && customer && session?.inTransaction(), 'Thiếu cửa hàng, khách hàng hoặc phiên giao dịch.');
  return { scope: { cua_hang_id: store, khach_hang_id: customer }, user, session, note };
}

async function log(c, voucher, row, before = voucher.con_lai) {
  const counter = await Counter.findOneAndUpdate({ _id: 'can_tru_khach_hang' },
    { $inc: { seq: 1 } }, { new: true, upsert: true, session: c.session });
  const [entry] = await Entry.create([{ ...c.scope, ...row, ma_phieu: 'CTU' + String(counter.seq).padStart(7,'0'),
    phieu_tam_ung_id: voucher._id, truoc: before, sau: row.sau ?? voucher.con_lai,
    nguoi_tao_id: c.user, ghi_chu: c.note }], { session: c.session });
  return entry;
}
async function findVoucher(c, voucherId) {
  const voucher = await PhieuTamUng.findOne({ ...c.scope, _id: voucherId, loai_doi_tuong: 'khach_hang',
    trang_thai_du_lieu: 'active', trang_thai: { $ne: 'huy' } }).session(c.session);
  check(voucher, 'Phiếu tạm ứng không thuộc khách hoặc cửa hàng này.');
  return voucher;
}
async function change(c, voucher, data) {
  const before = voucher.con_lai;
  check(data.so_tien <= before && voucher.da_can_tru + data.so_tien >= 0, 'Số dư tạm ứng không đủ hoặc đã thay đổi.');
  voucher.da_can_tru += data.so_tien;
  voucher.nguoi_cap_nhat_id = c.user;
  await voucher.save({ session: c.session });
  return log(c, voucher, data, before);
}

// Một đơn có thể giao nhiều lần. Tiền đã thu theo hóa đơn không được
// sử dụng lại làm khoản trả trước của lần giao sau.
async function orderStates(orders, session = null) {
  const states = new Map();
  if (!orders.length) return states;
  const scope = { don_hang_id: { $in:orders.map(o => o._id) }, cua_hang_id: orders[0].cua_hang_id };
  const invoices = await HoaDonBanHang.find({ ...scope, ...active })
    .select('ma_hoa_don thanh_toan tong_tien don_hang_id cua_hang_id trang_thai khach_hang_id')
    .sort({ created_at: 1, _id: 1 }).session(session).lean();
  const balances = await loadInvoiceBalances(invoices, session);
  const receipts = await PhieuThuChi.find(receiptRowsForNetPaidFilter({ ...scope, hoa_don_id: null,
    trang_thai_du_lieu: { $ne:'inactive' }, phieu_tra_hang_id: null, nhap_vat_chua_id:null, xuat_vat_chua_id:null }))
    .select('don_hang_id loai_phieu loai_thu_chi gia_tri trang_thai').session(session).lean();
  const reserved = await Entry.find({ ...scope, hoa_don_id: null, loai: allocation }).session(session).lean();
  const partialIds = orders.filter(o => ['giao_mot_phan','giao_thieu'].includes(o.trang_thai_giao_hang)).map(o => o._id);
  const lines = partialIds.length ? await CTDonHang.find({ don_hang_id: { $in:partialIds } })
    .select('don_hang_id so_luong_dat so_luong so_luong_da_giao thanh_tien').session(session).lean() : [];
  const grouped = new Map(orders.map(o => [id(o), { invoices:[], receipts:[], reserved:[], lines:[] }]));
  for (const [name,rows] of Object.entries({invoices, receipts, reserved, lines})) {
    for (const r of rows) grouped.get(id(r.don_hang_id))[name].push(r);
  }
  for (const order of orders) {
    const group = grouped.get(id(order));
    states.set(id(order), summarize(order,group.invoices,balances,computeNetPaidFromReceiptRows(group.receipts),total(group.reserved),group.lines));
  }
  return states;
}
async function orderState(order, session = null) {
  return (await orderStates([order],session)).get(id(order));
}
function summarize(order, invoices, balances, deposits, reserved, lines) {
  let advance = reserved;
  let invoiced = 0, unpaid = 0, paid = 0, used = 0, offset = 0;
  const open = [];
  for (const invoice of invoices) {
    const balance = balances.get(id(invoice));
    invoiced += balance.payable;
    paid += Math.min(balance.paid, balance.payable);
    advance += balance.advance;
    used += balance.deposit || 0;
    unpaid += balance.remaining;
    offset += balance.offset;
    if (balance.remaining) open.push({ invoice, ...balance });
  }
  const deposit = Math.max(0, deposits - used);
  const closed = ['cancelled','merged','completed'].includes(order.trang_thai) || order.trang_thai_giao_hang === 'giao_du';
  // Giá giao thực tế có thể khác giá đặt. Chỉ lấy giá trị hàng chưa giao từ đơn gốc.
  const original = Number(order.tong_thanh_toan ?? order.tong_tien ?? 0);
  let pending = closed ? 0 : Math.max(0, original - invoiced);
  if (!closed && lines.length && order.tong_tien_hang > 0) {
    const undelivered = lines.reduce((sum, row) => {
      const qty = Number(row.so_luong_dat || row.so_luong || 0);
      return sum + (qty ? Number(row.thanh_tien || 0) * Math.max(0, qty - Number(row.so_luong_da_giao || 0)) / qty : 0);
    }, 0);
    pending = Math.round(undelivered * original / order.tong_tien_hang);
  }
  const future = Math.max(0, pending - deposit - reserved);
  return { invoices, open, unpaid, future, pending, reserved, deposit, offset, invoiced, advance,
    paid: paid + reserved + deposit, remaining: unpaid + future };
}
async function sync(order, session) {
  const state = await orderState(order, session);
  order.khach_thanh_toan = state.paid;
  order.khach_can_tra = state.remaining;
  await DonHang.updateOne({ _id: order._id, cua_hang_id: order.cua_hang_id },
    { $set: { khach_thanh_toan: state.paid, khach_can_tra: state.remaining } }, { session });
}
async function syncById(orderId, session) {
  if (!orderId) return;
  const order = await DonHang.findById(orderId).session(session).lean();
  if (order) await sync(order, session);
}

async function payment(c, invoice, amount, due, code) {
  const updated = await KhachHang.updateOne({ _id: c.scope.khach_hang_id }, { $inc: { tong_no: -amount } }, { session: c.session });
  check(updated.matchedCount, 'Không tìm thấy khách hàng.');
  await CongNoKhachHang.create([{ ...c.scope, don_hang_id: invoice.don_hang_id, hoa_don_id: invoice._id,
    so_tien: amount, loai: 'thanh_toan', ghi_chu: 'Cấn tạm ứng ' + code + ' · ' + invoice.ma_hoa_don, ngay: new Date()
  }], { session: c.session });
  await HoaDonBanHang.updateOne({ _id: invoice._id }, { $set: { trang_thai: due === amount ? 'paid' : 'partial' } }, { session: c.session });
}
async function lock(Model, key, c) {
  check(typeof key === 'string' || key?._bsontype === 'ObjectId', 'Mã chứng từ không hợp lệ.');
  check(/^[a-f0-9]{24}$/i.test(String(key)), 'Mã chứng từ không hợp lệ.');
  const doc = await Model.findOneAndUpdate({ _id: key, ...c.scope, ...active }, { $inc: { __v: 1 } },
    { session: c.session, new: true, timestamps: false }).lean();
  check(doc, 'Chứng từ đã thay đổi, đã hủy hoặc không thuộc khách hàng tại cửa hàng này.');
  return doc;
}

// Mỗi dòng nguồn được sử dụng đúng số tiền người dùng đã chọn.
async function apply(c, sources, targets) {
  check(Array.isArray(sources) && sources.length && Array.isArray(targets) && targets.length, 'Chọn phiếu tạm ứng và chứng từ cần cấn.');
  const pool = [];
  const seen = new Set();
  for (const source of sources) {
    check(typeof source.id === 'string' && /^[a-f0-9]{24}$/i.test(source.id), 'Mã phiếu không hợp lệ.');
    const voucher = await findVoucher(c, source.id);
    const amount = money(source.so_tien);
    check(!seen.has(id(voucher)) && amount <= voucher.con_lai, 'Trùng phiếu hoặc vượt số dư tạm ứng.');
    seen.add(id(voucher));
    pool.push({ voucher, left: amount });
  }
  check(pool.reduce((n, p) => n + p.left, 0) === targets.reduce((n,t) => n + money(t.so_tien), 0),
    'Tổng tiền từ các phiếu chưa khớp số tiền phân bổ.');
  const entries = [];
  async function spend(amount, orderId, invoice, code) {
    for (const part of pool) {
      const take = Math.min(part.left, amount);
      if (!take) continue;
      const row = await change(c, part.voucher, { loai: invoice ? 'hoa_don' : 'dat_hang', so_tien: take,
        don_hang_id: orderId, hoa_don_id: invoice?._id, ma_chung_tu: code });
      entries.push(row);
      amount -= take;
      part.left -= take;
    }
    check(!amount, 'Thiếu tiền tạm ứng.');
    return entries.at(-1).ma_phieu;
  }
  for (const target of targets) {
    let left = money(target.so_tien);
    check(Boolean(target.hoa_don_id) !== Boolean(target.don_hang_id), 'Chọn đúng một đơn hoặc hóa đơn trên mỗi dòng.');
    let order, open;
    if (target.don_hang_id) {
      order = await lock(DonHang, target.don_hang_id, c);
      const state = await orderState(order, c.session);
      check(left <= state.remaining, 'Số tiền cấn vượt số còn phải trả của đơn hàng.');
      open = state.open;
    } else {
      const invoice = await lock(HoaDonBanHang, target.hoa_don_id, c);
      const balance = await invoiceBalance(invoice, c.session);
      check(left <= balance.remaining, 'Số tiền cấn vượt nợ còn lại của hóa đơn.');
      open = [{ invoice, ...balance }];
    }
    for (const { invoice, remaining } of open) {
      if (!left) break;
      if (order) await lock(HoaDonBanHang, invoice._id, c);
      const take = Math.min(remaining, left);
      const code = await spend(take, invoice.don_hang_id, invoice, invoice.ma_hoa_don);
      await payment(c, invoice, take, remaining, code);
      left -= take;
    }
    if (left) await spend(left, order._id, null, order.ma_don_hang);
    await syncById(order?._id || open[0]?.invoice.don_hang_id, c.session);
  }
  return entries;
}
async function embedded(body, doc, isOrder, user, session) {
  if (!body.tam_ung?.length) return 0;
  const amount = body.tam_ung.reduce((n,s) => n + money(s.so_tien), 0);
  await apply(context(doc.cua_hang_id, doc.khach_hang_id, user, session), body.tam_ung,
    [{ [isOrder ? 'don_hang_id' : 'hoa_don_id']: doc._id, so_tien: amount }]);
  return amount;
}

// Tính phần chưa hoàn tác theo từng phiếu gốc.
async function byVoucher(filter, session, withReturns = false) {
  const rows = await Entry.find({ ...filter, ...(withReturns ? {} : { loai: allocation }) }).sort({ _id: 1 }).session(session).lean();
  const map = new Map();
  for (const row of rows) {
    const key = id(row.phieu_tam_ung_id);
    map.set(key, (map.get(key) || 0) + row.so_tien);
  }
  return [...map].filter(([, amount]) => amount > 0);
}
async function transfer(order, invoice, amount, user, session) {
  if (!amount) return;
  const c = context(order.cua_hang_id, order.khach_hang_id, user, session);
  const match = { ...c.scope, don_hang_id: order._id, hoa_don_id: null };
  for (const [voucherId, available] of await byVoucher(match, session)) {
    if (!amount) break;
    const voucher = await findVoucher(c, voucherId);
    const part = Math.min(amount, available);
    await log(c, voucher, { don_hang_id: order._id, ma_chung_tu: order.ma_don_hang, loai: 'chuyen', so_tien: -part });
    await log(c, voucher, { don_hang_id: order._id, hoa_don_id: invoice._id, ma_chung_tu: invoice.ma_hoa_don, loai: 'nhan', so_tien: part });
    amount -= part;
  }
  check(!amount, 'Tiền trả trước của đơn đã thay đổi.');
}
async function release(doc, isOrder, user, session, maximum = Infinity) {
  const match = isOrder ? { don_hang_id: doc._id, hoa_don_id: null } : { hoa_don_id: doc._id };
  let restored = 0;
  for (const [voucherId, available] of await byVoucher(match, session)) {
    if (!maximum) break;
    const c = context(doc.cua_hang_id, doc.khach_hang_id, user, session);
    const voucher = await findVoucher(c, voucherId);
    const part = Math.min(maximum, available);
    await change(c, voucher, { ...match, don_hang_id: isOrder ? doc._id : doc.don_hang_id,
      ma_chung_tu: doc.ma_don_hang || doc.ma_hoa_don, loai: 'huy', so_tien: -part });
    maximum -= part;
    restored += part;
  }
  return restored;
}
async function reconcile(order, user, session) {
  const state = await orderState(order, session);
  const excess = state.reserved - Math.max(0, state.pending - state.deposit);
  if (excess > 0) await release(order, true, user, session, excess);
  await sync(order, session);
}

// Giá trị trả về phiếu gốc không mở lại khoản nợ hóa đơn đã thanh toán.
// Phần vượt số từng cấn sinh phiếu tạm ứng mới, không có phiếu thu.
async function creditReturn(slip, user, session) {
  let left = slip.hoan_tam_ung;
  if (!left) return;
  const c = context(slip.cua_hang_id, slip.khach_hang_id, user, session, 'Hoàn từ ' + slip.ma_phieu_tra);
  const data = { phieu_tra_hang_id: slip._id, ma_chung_tu: slip.ma_phieu_tra, loai: 'tra_hang' };
  check(slip.hoa_don_id, 'Cần hóa đơn gốc để hoàn vào tạm ứng.');
  const match = { ...c.scope, hoa_don_id: slip.hoa_don_id };
  for (const [voucherId, amount] of await byVoucher(match, session, true)) {
    const voucher = await findVoucher(c, voucherId);
    const take = Math.min(amount, left);
    await change(c, voucher, { ...data, hoa_don_id: slip.hoa_don_id, so_tien: -take });
    left -= take;
    if (!left) return;
  }
  const [voucher] = await PhieuTamUng.create([{ ...c.scope, so_tien: left, ma_phieu: await generateTamUngCode(session),
    loai_doi_tuong: 'khach_hang', phuong_thuc_thanh_toan: 'khac', nguoi_tao_id: user, ghi_chu: c.note }], { session });
  await log(c, voucher, { ...data, so_tien: -left }, 0);
}
async function undoReturn(slip, user, session) {
  if (!slip.hoan_tam_ung) return;
  const c = context(slip.cua_hang_id, slip.khach_hang_id, user, session, 'Hủy ' + slip.ma_phieu_tra);
  const rows = await Entry.find({ ...c.scope, phieu_tra_hang_id: slip._id, loai: 'tra_hang' }).session(session);
  check(-total(rows) === slip.hoan_tam_ung, 'Không khớp lịch sử hoàn tạm ứng.');
  for (const row of rows) {
    const voucher = await findVoucher(c, row.phieu_tam_ung_id);
    const data = { phieu_tra_hang_id: slip._id, ma_chung_tu: slip.ma_phieu_tra, loai: 'huy_tra', so_tien: -row.so_tien };
    if (row.hoa_don_id) await change(c, voucher, { ...data, hoa_don_id: row.hoa_don_id });
    else {
      check(voucher.con_lai === voucher.so_tien, 'Phiếu tạm ứng từ trả hàng đã được sử dụng.');
      voucher.trang_thai = 'huy';
      await voucher.save({ session });
      await log(c, voucher, { ...data, sau: 0 });
    }
  }
}
module.exports = { context, apply, embedded, log, generateTamUngCode, transfer, release, reconcile,
  creditReturn, undoReturn, orderStates, orderState, syncById, sync, check };

async function generateTamUngCode(session) {
  var last = await PhieuTamUng.findOne({ ma_phieu: /^TU\d+$/ })
    .sort({ ma_phieu: -1 })
    .select('ma_phieu')
    .session(session || null)
    .lean();
  var currentMax = Number(String(last && last.ma_phieu || '').replace(/^TU/, '')) || 0;
  await Counter.updateOne(
    { _id: 'phieu_tam_ung' },
    { $max: { seq: currentMax } },
    { upsert: true, session: session || undefined }
  );
  var counter = await Counter.findOneAndUpdate(
    { _id: 'phieu_tam_ung' },
    { $inc: { seq: 1 } },
    { new: true, upsert: true, session: session || undefined }
  ).lean();
  return 'TU' + String(Number(counter && counter.seq || 1)).padStart(6, '0');
}
