var mongoose = require('mongoose');
var { KhachHang } = require('../../models/kiot.model');
var { taoPhieuThuChi, parseMoney } = require('../../services/soQuy.service');
var { buildReceiptPaymentInfo } = require('../../services/paymentCashBook.service');
var { resolveStoreId } = require('../../utils/storeScope');
var { normalizeIdParam } = require('./helpers/common.helper');
var {
  normalizeCustomerPaymentInput,
  loadActiveCashBooks,
  loadCustomerUnpaidInvoices
} = require('./helpers/debt.helper');

function formatAdvanceStatus(status) {
  if (status === 'da_dung_het') return 'Đã dùng hết';
  if (status === 'da_hoan') return 'Đã hoàn';
  if (status === 'huy') return 'Hủy';
  return 'Còn dư';
}

function formatAdvancePaymentMethod(method) {
  if (method === 'chuyen_khoan') return 'Chuyển khoản';
  if (method === 'vi_dien_tu') return 'Ví điện tử';
  if (method === 'khac') return 'Khác';
  return 'Tiền mặt';
}

function formatAdvanceRow(row) {
  return {
    id: String(row._id),
    ma_phieu: row.ma_phieu || '',
    ngay_lap: row.ngay_lap || row.created_at || null,
    so_tien: Number(row.so_tien || 0),
    da_can_tru: Number(row.da_can_tru || 0),
    da_hoan: Number(row.da_hoan || 0),
    con_lai: row.trang_thai === 'huy' ? 0 : Number(row.con_lai || 0),
    phuong_thuc_thanh_toan: row.phuong_thuc_thanh_toan || 'tien_mat',
    phuong_thuc_text: formatAdvancePaymentMethod(row.phuong_thuc_thanh_toan),
    trang_thai: row.trang_thai || 'active',
    trang_thai_text: formatAdvanceStatus(row.trang_thai),
    ghi_chu: row.ghi_chu || '',
    phieu_thu_chi_id: row.phieu_thu_chi_id ? String(row.phieu_thu_chi_id) : ''
  };
}

const advances = require('../../services/customerAdvance.service');
const { generateTamUngCode } = advances;
function serializeCashBook(book) {
  var bank = (book && book.thong_tin_ngan_hang) || {};
  return {
    id: String(book._id),
    ten_so_quy: book.ten_so_quy || '',
    loai_so_quy: book.loai_so_quy || 'tien_mat',
    mac_dinh: !!book.mac_dinh,
    ten_ngan_hang: bank.ten_ngan_hang || '',
    so_tai_khoan: bank.so_tai_khoan || ''
  };
}

function resolveCuaHangId(storeId, customer) {
  if (storeId && mongoose.Types.ObjectId.isValid(storeId)) return String(storeId);
  if (customer && customer.cua_hang_id && mongoose.Types.ObjectId.isValid(String(customer.cua_hang_id))) {
    return String(customer.cua_hang_id);
  }
  return '';
}

async function loadAdvanceForCustomer(advanceId, customerId, storeId, session) {
  var { PhieuTamUng } = require('../../models/tamung.model');
  if (!mongoose.Types.ObjectId.isValid(advanceId)) throw new Error('Phiếu tạm ứng không hợp lệ.');
  var query = {
    _id: advanceId,
    loai_doi_tuong: 'khach_hang',
    khach_hang_id: customerId,
    trang_thai_du_lieu: 'active'
  };
  if (storeId && mongoose.Types.ObjectId.isValid(storeId)) query.cua_hang_id = storeId;
  var q = PhieuTamUng.findOne(query);
  if (session) q = q.session(session);
  var advance = await q;
  if (!advance || advance.trang_thai === 'huy') throw new Error('Không tìm thấy phiếu tạm ứng.');
  return advance;
}

const { beginStockRequest, finishStockRequest } = require('../../services/stockRequest.service');
function requestFor(req, storeId, session, operation) {
  return { storeId, session, operation, key: req.body.request_key,
    payload: { ...req.body, customer: req.params.id, advance: req.params.advanceId, user: String(req.user._id) } };
}
exports.apiCustomerAdvances = async function(req, res, next) {
  try {
    var customerId = String(req.params.id || '').trim();
    if (!mongoose.Types.ObjectId.isValid(customerId)) {
      return res.status(400).json({ success: false, message: 'Khách hàng không hợp lệ.' });
    }

    var storeId = await resolveStoreId(req);
    var customer = await KhachHang.findById(customerId).select('_id ma_khach_hang ten_khach_hang cua_hang_id').lean();
    if (!customer) {
      return res.status(404).json({ success: false, message: 'Không tìm thấy khách hàng.' });
    }
    if (storeId && mongoose.Types.ObjectId.isValid(storeId) && customer.cua_hang_id && String(customer.cua_hang_id) !== String(storeId)) {
      return res.status(404).json({ success: false, message: 'Không tìm thấy khách hàng.' });
    }

    var { PhieuTamUng } = require('../../models/tamung.model');
    var advanceQuery = {
      loai_doi_tuong: 'khach_hang',
      khach_hang_id: customer._id,
      trang_thai_du_lieu: 'active'
    };
    if (storeId && mongoose.Types.ObjectId.isValid(storeId)) {
      advanceQuery.cua_hang_id = storeId;
    }

    if (!advanceQuery.cua_hang_id) return res.status(400).json({ success: false, message: 'Chưa chọn cửa hàng.' });
    var rows = await PhieuTamUng.find(advanceQuery).sort({ ngay_lap: -1, created_at: -1 }).lean();
    var cashBooks = await loadActiveCashBooks();

    return res.json({
      success: true,
      customer: {
        id: String(customer._id),
        ma_khach_hang: customer.ma_khach_hang || '',
        ten_khach_hang: customer.ten_khach_hang || ''
      },
      cash_books: (cashBooks || []).map(serializeCashBook),
      rows: rows.map(formatAdvanceRow)
    });
  } catch (error) {
    next(error);
  }
};

exports.createCustomerAdvance = async function(req, res) {
  var session = null;
  try {
    var storeId = await resolveStoreId(req);
    var customerId = normalizeIdParam(req && req.params && req.params.id);
    if (!customerId || !mongoose.Types.ObjectId.isValid(customerId)) {
      return res.status(400).json({ success: false, message: 'Khách hàng không hợp lệ.' });
    }

    var body = req.body || {};
    var payment = normalizeCustomerPaymentInput(body);
    if (payment.amount <= 0) {
      return res.status(400).json({ success: false, message: 'Số tiền tạm ứng phải lớn hơn 0.' });
    }
    if (payment.tien_mat > 0 && !payment.so_quy_tien_mat_id) {
      return res.status(400).json({ success: false, message: 'Vui lòng chọn sổ tiền mặt.' });
    }
    if (payment.chuyen_khoan > 0 && !payment.so_quy_chuyen_khoan_id) {
      return res.status(400).json({ success: false, message: 'Vui lòng chọn sổ chuyển khoản.' });
    }
    if (!payment.so_quy_tien_mat_id && !payment.so_quy_chuyen_khoan_id) {
      return res.status(400).json({ success: false, message: 'Vui lòng chọn sổ quỹ thanh toán.' });
    }

    var { PhieuTamUng } = require('../../models/tamung.model');
    var created = null;
    session = await mongoose.startSession();
    await session.withTransaction(async function() {
      advances.check(storeId, 'Chưa chọn cửa hàng.');
      const request = requestFor(req,storeId,session,'customer_advance_create');
      const previous = await beginStockRequest(request);
      if (previous.replay) { created = previous.result; return; }
      var customer = await KhachHang.findById(customerId).session(session).lean();
      if (!customer) throw new Error('Không tìm thấy khách hàng.');
      if (storeId && mongoose.Types.ObjectId.isValid(storeId) && customer.cua_hang_id && String(customer.cua_hang_id) !== String(storeId)) {
        throw new Error('Không tìm thấy khách hàng.');
      }

      var cuaHangId = resolveCuaHangId(storeId, customer);
      if (!cuaHangId) throw new Error('Thiếu cửa hàng khi tạo phiếu tạm ứng.');

      var ngayLap = body.ngay_lap ? new Date(body.ngay_lap) : new Date();
      if (Number.isNaN(ngayLap.getTime())) throw new Error('Ngày lập không hợp lệ.');

      var note = String(body.ghi_chu || '').trim()
        || ('Tạm ứng khách hàng ' + (customer.ten_khach_hang || customer.ma_khach_hang || ''));

      var receiptPayload = {
        loai_phieu: 'thu',
        loai_thu_chi: 'tam_ung_kh',
        gia_tri: payment.amount,
        khach_hang_id: customer._id,
        nhom_doi_tuong: 'khach_hang',
        doi_tuong: customer.ten_khach_hang || customer.ma_khach_hang || '',
        nguoi_tao_id: req.user && req.user._id,
        cua_hang_id: cuaHangId,
        ngay_lap: ngayLap,
        trang_thai: 'paid',
        ghi_chu: note,
        hach_toan: false,
        payment_v2: true,
        tien_mat: payment.tien_mat,
        so_quy_tien_mat_id: payment.so_quy_tien_mat_id || null,
        chuyen_khoan: payment.chuyen_khoan,
        so_quy_chuyen_khoan_id: payment.so_quy_chuyen_khoan_id || null,
        tien_tra_khach: 0
      };
      receiptPayload._paymentInfo = await buildReceiptPaymentInfo(receiptPayload, {
        cuaHangId: cuaHangId,
        chiNhanhId: req.session && req.session.chi_nhanh_id,
        session: session
      });

      var receipt = await taoPhieuThuChi(receiptPayload, { session: session });
      var maPhieu = await generateTamUngCode(session);
      var method = payment.chuyen_khoan > 0 && payment.tien_mat <= 0
        ? 'chuyen_khoan'
        : (payment.tien_mat > 0 && payment.chuyen_khoan > 0 ? 'khac' : 'tien_mat');

      var advanceRows = await PhieuTamUng.create([{
        ma_phieu: maPhieu,
        cua_hang_id: cuaHangId,
        loai_doi_tuong: 'khach_hang',
        khach_hang_id: customer._id,
        nha_cung_cap_id: null,
        ngay_lap: ngayLap,
        so_tien: payment.amount,
        da_can_tru: 0,
        da_hoan: 0,
        con_lai: payment.amount,
        phuong_thuc_thanh_toan: method,
        phieu_thu_chi_id: receipt._id,
        trang_thai: 'active',
        ghi_chu: note,
        nguoi_tao_id: req.user && req.user._id,
        trang_thai_du_lieu: 'active'
      }], { session: session });

      await advances.log(advances.context(storeId, customerId, req.user._id, session, note), advanceRows[0],
        { loai:'thu', so_tien:-payment.amount, phieu_thu_chi_id: receipt._id, ma_chung_tu: receipt.ma_phieu }, 0);
      created = {
        advance: formatAdvanceRow(advanceRows[0].toObject ? advanceRows[0].toObject() : advanceRows[0]),
        receipt: {
          id: String(receipt._id),
          ma_phieu: receipt.ma_phieu || ''
        }
      };
      await finishStockRequest({ ...request, documentId:created.advance.id, result:created });
    });

    return res.json({
      success: true,
      message: 'Đã tạo phiếu tạm ứng.',
      data: created
    });
  } catch (error) {
    var message = error && error.message ? error.message : 'Không tạo được phiếu tạm ứng.';
    console.error('[createCustomerAdvance]', message);
    return res.status(400).json({ success: false, message: message });
  } finally {
    if (session) session.endSession();
  }
};

exports.apiAdvancePayableInvoices = async function(req, res) {
  try {
    var customerId = String(req.params.id || '').trim();
    var advanceId = String(req.params.advanceId || '').trim();
    if (!mongoose.Types.ObjectId.isValid(customerId)) {
      return res.status(400).json({ success: false, message: 'Khách hàng không hợp lệ.' });
    }

    var storeId = await resolveStoreId(req);
    var customer = await KhachHang.findById(customerId).select('_id ma_khach_hang ten_khach_hang cua_hang_id').lean();
    if (!customer) {
      return res.status(404).json({ success: false, message: 'Không tìm thấy khách hàng.' });
    }
    if (storeId && mongoose.Types.ObjectId.isValid(storeId) && customer.cua_hang_id && String(customer.cua_hang_id) !== String(storeId)) {
      return res.status(404).json({ success: false, message: 'Không tìm thấy khách hàng.' });
    }

    var advance = await loadAdvanceForCustomer(advanceId, customer._id, storeId, null);
    var invoices = await loadCustomerUnpaidInvoices(customer._id, storeId);
    return res.json({
      success: true,
      advance: formatAdvanceRow(advance.toObject ? advance.toObject() : advance),
      rows: (invoices || []).map(function(row) {
        return {
          id: String(row._id),
          ma_hoa_don: row.ma_hoa_don || '',
          ngay_ban: row.ngay_chung_tu || row.ngay_ban || null,
          can_tra: Number(row.gia_tri_phai_tra || 0),
          da_tra: Number(row.da_thanh_toan || 0),
          con_no: Math.max(0, Number(row.con_no || 0))
        };
      }).filter(function(row) { return row.con_no > 0; })
    });
  } catch (error) {
    var message = error && error.message ? error.message : 'Không tải được hóa đơn.';
    return res.status(400).json({ success: false, message: message });
  }
};

exports.advanceWorkspace = async function(req, res) {
  try {
    const store = await resolveStoreId(req);
    const customer = req.params.id;
    advances.check(store && await KhachHang.exists({ _id: customer, $or: [{ cua_hang_id: store }, { cua_hang_id: null }] }),
      'Không tìm thấy khách tại cửa hàng này.');
    const scope = { cua_hang_id:store, khach_hang_id: customer };
    const rows = await require('../../models/tamung.model').PhieuTamUng.find({ ...scope,
      trang_thai_du_lieu:'active', loai_doi_tuong:'khach_hang', trang_thai: { $ne:'huy' } }).sort({ ngay_lap:1 }).lean();
    const result = { success:true, rows:rows.map(formatAdvanceRow) };
    if (req.query.history) {
      result.history = await require('../../models/advanceEntry.model').find(scope).sort({ _id:-1 })
        .populate('nguoi_tao_id','ho_ten ten_nguoi_dung email').lean();
    } else if (!req.query.sources) {
      result.invoices = await loadCustomerUnpaidInvoices(customer, store);
      result.orders = [];
      const orders = await require('../../models/kiot.model').DonHang.find({ ...scope,
        trang_thai_du_lieu:'active', trang_thai: { $nin:['merged','cancelled'] },
        ...(req.query.order ? { _id:req.query.order } : {}) }).sort({ ngay_dat:1 }).lean();
      const states = await advances.orderStates(orders);
      for (const order of orders) {
        const state = states.get(String(order._id));
        if (state.remaining) result.orders.push({ _id:order._id, ma_chung_tu: order.ma_don_hang,
          con_no:state.remaining, no_hoa_don:state.unpaid, chua_giao:state.future, ngay_chung_tu: order.ngay_dat });
      }
    }
    res.json(result);
  } catch (e) { res.status(400).json({success:false, message:e.message}); }
};

exports.applyAdvanceOffset = async function(req, res) {
  const session = await mongoose.startSession();
  try {
    const store = await resolveStoreId(req);
    const customer = req.params.id;
    const body = req.body;
    const data = await session.withTransaction(async () => {
      const c = advances.context(store, customer, req.user._id, session, String(body.ghi_chu || '').trim());
      advances.check(await KhachHang.exists({ _id:customer, $or:[{ cua_hang_id:store }, { cua_hang_id:null }] }).session(session),
        'Không tìm thấy khách tại cửa hàng này.');
      const request = requestFor(req,store,session,'customer_advance_offset');
      const prior = await beginStockRequest(request);
      if (prior.replay) return prior.result;
      let targets = body.allocations || JSON.parse(body.allocations_json || '[]');
      if (!targets.length && req.params.advanceId) {
        let left = parseMoney(body.so_tien ?? body.gia_tri);
        for (const inv of await loadCustomerUnpaidInvoices(customer,store,session)) {
          if (!left) break;
          const take = Math.min(left,inv.con_no);
          targets.push({ hoa_don_id:inv._id, so_tien:take });
          left -= take;
        }
        advances.check(!left, 'Vượt tổng nợ hóa đơn.');
      }
      const amount = targets.reduce((sum,t) => sum + Number(t.so_tien), 0);
      const sources = req.params.advanceId ? [{ id:req.params.advanceId, so_tien:amount }] : body.sources;
      const entries = await advances.apply(c,sources,targets);
      const result = { amount, allocations: targets, codes: entries.map(e=>e.ma_phieu) };
      if (req.params.advanceId) result.advance = formatAdvanceRow(await loadAdvanceForCustomer(req.params.advanceId,customer,store,session));
      await finishStockRequest({ ...request, documentId: entries[0]._id, result });
      return result;
    });
    res.json({ success:true, message:'Đã cấn trừ tạm ứng.', data });
  } catch (e) {
    res.status(e.statusCode || 400).json({ success:false, message:e.message });
  } finally { await session.endSession(); }
};

exports.refundCustomerAdvance = async function(req, res) {
  var session = null;
  try {
    var storeId = await resolveStoreId(req);
    var customerId = normalizeIdParam(req && req.params && req.params.id);
    var advanceId = String(req.params.advanceId || '').trim();
    if (!customerId || !mongoose.Types.ObjectId.isValid(customerId)) {
      return res.status(400).json({ success: false, message: 'Khách hàng không hợp lệ.' });
    }

    var body = req.body || {};
    var payment = normalizeCustomerPaymentInput(body);
    if (payment.amount <= 0) {
      return res.status(400).json({ success: false, message: 'Số tiền hoàn phải lớn hơn 0.' });
    }
    if (payment.tien_mat > 0 && !payment.so_quy_tien_mat_id) {
      return res.status(400).json({ success: false, message: 'Vui lòng chọn sổ tiền mặt.' });
    }
    if (payment.chuyen_khoan > 0 && !payment.so_quy_chuyen_khoan_id) {
      return res.status(400).json({ success: false, message: 'Vui lòng chọn sổ chuyển khoản.' });
    }
    if (!payment.so_quy_tien_mat_id && !payment.so_quy_chuyen_khoan_id) {
      return res.status(400).json({ success: false, message: 'Vui lòng chọn sổ quỹ nhận hoàn tiền.' });
    }

    var result = null;
    session = await mongoose.startSession();
    await session.withTransaction(async function() {
      advances.check(storeId, 'Chưa chọn cửa hàng.');
      const request = requestFor(req,storeId,session,'customer_advance_refund');
      const previous = await beginStockRequest(request);
      if (previous.replay) { result = previous.result; return; }
      var customer = await KhachHang.findById(customerId).session(session).lean();
      if (!customer) throw new Error('Không tìm thấy khách hàng.');
      if (storeId && mongoose.Types.ObjectId.isValid(storeId) && customer.cua_hang_id && String(customer.cua_hang_id) !== String(storeId)) {
        throw new Error('Không tìm thấy khách hàng.');
      }

      var cuaHangId = resolveCuaHangId(storeId, customer);
      if (!cuaHangId) throw new Error('Thiếu cửa hàng khi hoàn tiền tạm ứng.');

      var advance = await loadAdvanceForCustomer(advanceId, customer._id, storeId, session);
      var conLai = Math.max(0, Number(advance.con_lai || 0));
      if (conLai <= 0) throw new Error('Phiếu tạm ứng đã hết số dư.');
      if (payment.amount > conLai) {
        throw new Error('Số tiền hoàn không được vượt quá còn lại của phiếu tạm ứng.');
      }

      var note = String(body.ghi_chu || '').trim()
        || ('Hoàn tiền tạm ứng ' + (advance.ma_phieu || '') + ' - ' + (customer.ten_khach_hang || customer.ma_khach_hang || ''));
      var ngayLap = body.ngay_lap ? new Date(body.ngay_lap) : new Date();
      if (Number.isNaN(ngayLap.getTime())) throw new Error('Ngày lập không hợp lệ.');

      var receiptPayload = {
        loai_phieu: 'chi',
        loai_thu_chi: 'hoan_tam_ung_kh',
        gia_tri: payment.amount,
        khach_hang_id: customer._id,
        nhom_doi_tuong: 'khach_hang',
        doi_tuong: customer.ten_khach_hang || customer.ma_khach_hang || '',
        nguoi_tao_id: req.user && req.user._id,
        cua_hang_id: cuaHangId,
        ngay_lap: ngayLap,
        trang_thai: 'paid',
        ghi_chu: note,
        hach_toan: false,
        payment_v2: true,
        tien_mat: payment.tien_mat,
        so_quy_tien_mat_id: payment.so_quy_tien_mat_id || null,
        chuyen_khoan: payment.chuyen_khoan,
        so_quy_chuyen_khoan_id: payment.so_quy_chuyen_khoan_id || null,
        tien_tra_khach: 0
      };
      receiptPayload._paymentInfo = await buildReceiptPaymentInfo(receiptPayload, {
        cuaHangId: cuaHangId,
        chiNhanhId: req.session && req.session.chi_nhanh_id,
        session: session
      });

      var receipt = await taoPhieuThuChi(receiptPayload, { session: session });
      advance.da_hoan = Math.max(0, Number(advance.da_hoan || 0) + payment.amount);
      advance.nguoi_cap_nhat_id = req.user && req.user._id;
      var nextConLai = Math.max(
        0,
        Number(advance.so_tien || 0) - Number(advance.da_can_tru || 0) - Number(advance.da_hoan || 0)
      );
      if (nextConLai <= 0 && Number(advance.da_can_tru || 0) <= 0) {
        advance.trang_thai = 'da_hoan';
      }
      await advance.save({ session: session });
      await advances.log(advances.context(storeId, customerId, req.user._id, session, note), advance,
        { loai:'hoan', so_tien:payment.amount, phieu_thu_chi_id:receipt._id, ma_chung_tu:receipt.ma_phieu }, conLai);

      result = {
        advance: formatAdvanceRow(advance.toObject ? advance.toObject() : advance),
        receipt: { id: String(receipt._id), ma_phieu: receipt.ma_phieu || '' },
        amount: payment.amount
      };
      await finishStockRequest({ ...request, documentId:result.advance.id, result:result });
    });

    return res.json({
      success: true,
      message: 'Đã hoàn tiền tạm ứng.',
      data: result
    });
  } catch (error) {
    var message = error && error.message ? error.message : 'Không hoàn được tạm ứng.';
    console.error('[refundCustomerAdvance]', message);
    return res.status(400).json({ success: false, message: message });
  } finally {
    if (session) session.endSession();
  }
};
