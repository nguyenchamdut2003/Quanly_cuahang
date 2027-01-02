const DeliveryInfo = require('../../services/deliveryInfo.service');
const mongoose = require('mongoose');
const { DonHang, CTDonHang, HangHoa, Kho } = require('../../models/kiot.model');
const { resolveUserStoreId } = require('../../utils/storeScope');
const { stockQuantity } = require('../../utils/stockQuantity');
const { lockStockScope } = require('../../services/kho.service');
const { syncOrderReservations, stockRequestParams } = require('../../services/salesFifo.service');
const { lookupStockRequest, beginStockRequest, finishStockRequest } = require('../../services/stockRequest.service');
const { validateOrderAvailability, generateOrderCode } = require('./helpers/common.helper');

const ref = value => String(value && value._id || value || '');
const error = (message, statusCode = 400) => Object.assign(new Error(message), { statusCode });
const lineKey = line => [ref(line.hang_hoa_id), ref(line.gia_tri_thuoc_tinh_id),
  String(line.ten_quy_cach || line.ten_thuoc_tinh || '').trim(), ref(line.lo_hang_id)].join('|');

// Keep old bookmarks usable while using the same sale/stock workflow as the
// invoice screen. The retired checkout updated HangHoa.ton_kho independently.
exports.index = (req, res) => res.redirect('/don-hang/hoa-don/create');

exports.postAdd = async (req, res, next) => {
  try {
    const draftId = req.body && req.body.draft_order_id;
    if (!draftId) return require('./invoice.controller').createInvoice(req, res, next);
    const storeId = resolveUserStoreId(req);
    if (!storeId) throw error('Chưa chọn cửa hàng làm việc.', 403);
    const draft = await DonHang.findOne({ _id: draftId, cua_hang_id: storeId, trang_thai_du_lieu: 'active' }).lean();
    if (!draft) throw error('Không tìm thấy đơn nháp.', 404);
    const lines = await CTDonHang.find({ don_hang_id: draft._id }).lean();
    const items = (req.body.items || []).map(item => {
      const matching = lines.filter(line => lineKey(line) === lineKey(item));
      if (matching.length !== 1) throw error('Dòng đơn nháp đã thay đổi. Vui lòng mở đơn đặt hàng để xác nhận giao.');
      return { ct_don_hang_id: matching[0]._id, hang_hoa_id: item.hang_hoa_id,
        lo_hang_id: item.lo_hang_id, so_luong_giao: item.so_luong,
        don_gia_giao: item.don_gia_ban ?? item.don_gia };
    });
    req.params = { ...req.params, id: ref(draft._id) };
    req.body = { ...req.body, kho_id: draft.kho_id, items };
    return require('./order.controller').confirmOrderDelivery(req, res, next);
  } catch (failure) {
    if (failure.statusCode) return res.status(failure.statusCode).json({ success: false, message: failure.message });
    next(failure);
  }
};

exports.postDraft = async (req, res, next) => {
  let session;
  try {
    const body = req.body || {}, storeId = resolveUserStoreId(req);
    if (!storeId) throw error('Chưa chọn cửa hàng làm việc.', 403);
    if (!body.kho_id || !Array.isArray(body.items) || !body.items.length) throw error('Vui lòng chọn kho và hàng hóa cho đơn nháp.');
    const stockRequest = stockRequestParams(req, storeId, 'save_legacy_order_draft');
    const replay = await lookupStockRequest(stockRequest);
    if (replay.replay) return res.json(replay.result);
    session = await mongoose.startSession();
    let response;
    await session.withTransaction(async () => {
      const request = await beginStockRequest({ ...stockRequest, session });
      if (request.replay) { response = request.result; return; }
      const warehouse = await Kho.findOne({ _id: body.kho_id, cua_hang_id: storeId }).session(session).lean();
      if (!warehouse) throw error('Kho không thuộc cửa hàng đang làm việc.');
      const existing = body.draft_order_id ? await DonHang.findOneAndUpdate({ _id: body.draft_order_id,
        cua_hang_id: storeId, trang_thai: 'draft', trang_thai_du_lieu: 'active' }, { $inc: { __v: 1 } },
      { session, new: true }) : null;
      if (body.draft_order_id && !existing) throw error('Không tìm thấy đơn nháp.', 404);
      const previous = existing ? await CTDonHang.find({ don_hang_id: existing._id }).session(session).lean() : [];
      const items = body.items.map(item => ({ ...item, so_luong: stockQuantity(item.so_luong),
        don_gia_ban: Number(item.don_gia_ban ?? item.don_gia) }));
      if (items.some(item => item.so_luong <= 0 || !Number.isFinite(item.don_gia_ban) || item.don_gia_ban < 0)) throw error('Số lượng hoặc đơn giá không hợp lệ.');
      for (const item of items) {
        item.product = await HangHoa.findById(item.hang_hoa_id).session(session).lean();
        if (!item.product) throw error('Không tìm thấy hàng hóa.');
      }
      const scopes = new Map();
      for (const line of previous) scopes.set(`${ref(existing.kho_id)}:${ref(line.hang_hoa_id)}`, {
        kho_id: existing.kho_id, hang_hoa_id: line.hang_hoa_id, cua_hang_id: storeId, session });
      for (const item of items) scopes.set(`${ref(body.kho_id)}:${ref(item.hang_hoa_id)}`, {
        kho_id: body.kho_id, hang_hoa_id: item.hang_hoa_id, cua_hang_id: storeId, session });
      for (const key of [...scopes.keys()].sort()) await lockStockScope(scopes.get(key));
      const availability = await validateOrderAvailability({ khoId: body.kho_id, normalizedItems: items,
        exclude_don_hang_id: existing && existing._id, session });
      if (!availability.valid) throw error(availability.message);
      const goods = items.reduce((sum, item) => sum + item.so_luong * item.don_gia_ban, 0);
      const total = Math.max(0, goods - Math.max(0, Number(body.chiet_khau || 0)) + Math.max(0, Number(body.phi_van_chuyen || 0)));
      const values = { cua_hang_id: storeId, kho_id: body.kho_id, khach_hang_id: body.khach_hang_id || null,
        tong_tien: total, tong_tien_hang: goods, tong_thanh_toan: total, ghi_chu: body.ghi_chu,
        trang_thai: 'draft', trang_thai_giao_hang: 'chua_giao' };
      const order = existing || (await DonHang.create([{ ...values, ma_don_hang: await generateOrderCode({ session }),
        nguoi_tao_id: req.user && req.user._id }], { session }))[0];
      const advances = require('../../services/customerAdvance.service');
      if (existing) {
        const before = await advances.orderState(order,session);
        if (before.invoices.length) throw error('Đơn đã giao không còn là đơn nháp.');
        if (before.paid && ref(order.khach_hang_id) !== ref(values.khach_hang_id)) {
          throw error('Không đổi khách trên đơn đã có thanh toán hoặc tạm ứng.');
        }
        order.set(values);
        await order.save({ session });
      }
      const retained = [];
      for (const item of items) {
        const prior = previous.find(line => lineKey(line) === lineKey(item) && !retained.some(id => ref(id) === ref(line._id)));
        const values = { don_hang_id: order._id, hang_hoa_id: item.hang_hoa_id,
          lo_hang_id: item.lo_hang_id || null, gia_tri_thuoc_tinh_id: item.gia_tri_thuoc_tinh_id || null,
          ten_quy_cach: item.ten_quy_cach || item.ten_thuoc_tinh || '', ten_thuoc_tinh: item.ten_thuoc_tinh || item.ten_quy_cach || '',
          so_luong: item.so_luong, so_luong_dat: item.so_luong, so_luong_da_giao: 0,
          so_luong_con_thieu: item.so_luong, trang_thai_giao: 'chua_giao', don_gia_ban: item.don_gia_ban,
          thanh_tien: item.so_luong * item.don_gia_ban };
        if (prior) { await CTDonHang.updateOne({ _id: prior._id }, { $set: values }, { session }); retained.push(prior._id); }
        else retained.push((await CTDonHang.create([values], { session }))[0]._id);
      }
      await CTDonHang.deleteMany({ don_hang_id: order._id, _id: { $nin: retained } }, { session });
      await advances.reconcile(order, req.user._id, session);
      await advances.embedded(body,order,true,req.user._id,session);
      await syncOrderReservations(order, { session });
      const shippingFields = ['doi_tac_giao_hang_id', 'dia_chi_khach_hang_id', 'ten_nguoi_nhan',
        'sdt_nguoi_nhan', 'dia_chi_nhan', 'ghi_chu_giao_hang'];
      if (shippingFields.some(field => body[field]) || Number(body.phi_van_chuyen) > 0) {
        const delivery = await DeliveryInfo.getOrder(order, { session });
        const deliveryValues = { don_hang_id: order._id, cua_hang_id: storeId,
          khach_hang_id: body.khach_hang_id || null, trang_thai: 'draft' };
        for (const field of shippingFields) if (body[field] !== undefined) {
          deliveryValues[field === 'ghi_chu_giao_hang' ? 'ghi_chu' : field] = body[field] || null;
        }
        if (body.phi_van_chuyen !== undefined) deliveryValues.phi_giao_hang = Math.max(0, Number(body.phi_van_chuyen || 0));
        await DeliveryInfo.setOrder(order, { ...(delivery || {}), ...deliveryValues }, { session });
      }
      response = { success: true, message: 'Đã lưu đơn nháp', draft_order_id: ref(order._id), ma_don_hang: order.ma_don_hang };
      await finishStockRequest({ ...stockRequest, session, documentId: order._id, result: response });
    });
    res.json(response);
  } catch (failure) {
    if (failure.statusCode) return res.status(failure.statusCode).json({ success: false, message: failure.message });
    next(failure);
  } finally { if (session) await session.endSession(); }
};

exports.deleteDraftId = async (req, res, next) => {
  try {
    const storeId = resolveUserStoreId(req);
    const draft = storeId && await DonHang.exists({ _id: req.params.id, cua_hang_id: storeId,
      trang_thai: 'draft', trang_thai_du_lieu: 'active' });
    if (!draft) return res.status(404).json({ success: false, message: 'Không tìm thấy đơn nháp.' });
    req.body = { don_hang_ids: [req.params.id] };
    return require('./order.controller').postDeactivateSelected(req, res, next);
  } catch (failure) { next(failure); }
};
