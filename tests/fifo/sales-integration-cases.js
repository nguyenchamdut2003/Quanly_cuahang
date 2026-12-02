const assert = require('node:assert/strict');

module.exports = async function salesIntegrationCases({ test, fresh, receive, params, models, fifoModels, stock, fifo,
  isolated, store, summary, total, classify, reconciled }) {
  const sales = require('../../services/salesFifo.service');
  let counter = 0;
  const code = prefix => `${prefix}_${Date.now()}_${++counter}`;
  async function invoke(handler, body, id) {
    let result, statusCode = 200;
    const req = { body, params: { id }, headers: {}, user: { _id: new isolated.Types.ObjectId(),
      cua_hang_id: store._id, vai_tro: 'admin', trang_thai: 'active' }, session: { cua_hang_id: String(store._id) } };
    const res = { status(value) { statusCode = value; return this; }, json(value) { result = value; return value; } };
    await handler(req, res, failure => { throw failure; });
    return { result, statusCode };
  }
  async function order(scope, amount) {
    const document = await models.DonHang.create({ ma_don_hang: code('FIFO_ORDER'), cua_hang_id: store._id,
      kho_id: scope.kho_id, trang_thai: 'draft', trang_thai_giao_hang: 'chua_giao' });
    const line = await models.CTDonHang.create({ don_hang_id: document._id, hang_hoa_id: scope.hang_hoa_id,
      ten_quy_cach: 'Chưa phân loại', so_luong: amount, so_luong_dat: amount,
      so_luong_da_giao: 0, so_luong_con_thieu: amount, don_gia_ban: 20, trang_thai_giao: 'chua_giao' });
    return { document, line };
  }

  await test('actual legacy order demand is pinned lazily before warehouse classification', async () => {
    const scope = await fresh(), receipt = await receive(scope, 100);
    const held = await order(scope, 80);
    await assert.rejects(classify(scope, 21));
    await classify(scope, 20);
    const source = await summary(scope, receipt);
    assert.equal(source.so_luong_dang_giu, 80);
    assert.equal(await fifoModels.FifoReservation.countDocuments({ owner: `order:${held.document._id}` }), 1);
    assert.equal(await total(scope), 100);
    await reconciled(scope);
  });

  await test('attribute-only legacy order resolves its actual warehouse variant before source reservation', async () => {
    const scope = await fresh(), receipt = await receive(scope, 100);
    await classify(scope, 40);
    const attributeId = new isolated.Types.ObjectId();
    await models.TonKhoLoQuyCach.updateOne({ ...params(scope), ten_quy_cach: 'Nhỏ' },
      { $set: { gia_tri_thuoc_tinh_id: attributeId } });
    const held = await order(scope, 30);
    await models.CTDonHang.updateOne({ _id: held.line._id }, { $set: { ten_quy_cach: '',
      ten_thuoc_tinh: '', gia_tri_thuoc_tinh_id: attributeId } });
    await isolated.connection.transaction(session => sales.syncOrderReservations(held.document, { session }));
    const source = await summary(scope, receipt);
    assert.equal(source.quy_cach.find(row => row.ten_quy_cach === 'Nhỏ').so_luong_dang_giu, 30);
    assert.equal(source.quy_cach.find(row => row.ten_quy_cach === 'Chưa phân loại').so_luong_dang_giu, 0);
    await reconciled(scope);
  });

  await test('actual order keeps remaining holdings across partial deliveries and releases on cancellation', async () => {
    const scope = await fresh(), receipt = await receive(scope, 100);
    const held = await order(scope, 100);
    await isolated.connection.transaction(session => sales.syncOrderReservations(held.document, { session }));
    for (const amount of [30, 40]) {
      const invoiceLine = new isolated.Types.ObjectId();
      await isolated.connection.transaction(async session => {
        const line = await models.CTDonHang.findById(held.line._id).session(session);
        await stock.truTonKho({ ...params(scope), session, so_luong: amount, ten_quy_cach: 'Chưa phân loại',
          loai_phieu: 'ban_hang', ma_phieu: code('FIFO_DELIVERY'), fifo_movement_key: `sale:${invoiceLine}`,
          fifo_line_id: invoiceLine, fifo_reservation_owner: `order:${held.document._id}`, fifo_reservation_line_id: line._id });
        line.so_luong_da_giao += amount;
        line.so_luong_con_thieu -= amount;
        line.trang_thai_giao = 'giao_thieu';
        await line.save({ session });
        await sales.syncOrderReservations(held.document, { session });
      });
    }
    let source = await summary(scope, receipt);
    assert.equal(source.so_luong_da_xuat, 70);
    assert.equal(source.so_luong_dang_giu, 30);
    await isolated.connection.transaction(async session => {
      const document = await models.DonHang.findById(held.document._id).session(session);
      document.trang_thai = 'cancelled';
      await document.save({ session });
      await sales.syncOrderReservations(document, { session });
    });
    source = await summary(scope, receipt);
    assert.equal(source.so_luong_dang_giu, 0);
    assert.equal(source.so_luong_con_lai, 30);
    assert.equal(await total(scope), 30);
    await reconciled(scope);
  });

  await test('direct invoice helper consumes its own lazy holdings once, including several lines', async () => {
    const scope = await fresh(), receipt = await receive(scope, 100);
    const helper = require('../../controllers/dathangcontroller/helpers/common.helper');
    const invoice = await models.HoaDonBanHang.create({ ma_hoa_don: code('FIFO_DIRECT'), cua_hang_id: store._id,
      kho_id: scope.kho_id, trang_thai: 'paid', da_tru_ton_kho: false });
    const lineRefs = [];
    for (const amount of [20, 40]) {
      const item = { hang_hoa_id: scope.hang_hoa_id, ten_quy_cach: 'Chưa phân loại', so_luong: amount };
      const line = await models.CTHoaDonBanHang.create({ hoa_don_id: invoice._id, ...item, don_gia: 20 });
      lineRefs.push({ invoiceLineId: line._id, item });
    }
    await isolated.connection.transaction(async session => {
      await helper.deductStockForInvoiceLines({ hoa_don_id: invoice._id, kho_id: scope.kho_id,
        ma_hoa_don: invoice.ma_hoa_don, lineRefs, session });
      invoice.da_tru_ton_kho = true;
      await invoice.save({ session });
      await sales.syncInvoiceReservations(invoice, { session });
    });
    const source = await summary(scope, receipt);
    assert.equal(source.so_luong_da_xuat, 60);
    assert.equal(source.so_luong_dang_giu, 0);
    assert.equal(await total(scope), 40);
    await reconciled(scope);
  });

  await test('sale edits and merged-line returns restore every original issue without rerunning FIFO', async () => {
    const scope = await fresh(), a = await receive(scope, 50), b = await receive(scope, 50);
    const line = new isolated.Types.ObjectId(), mergedLine = new isolated.Types.ObjectId();
    for (const [key, amount] of [[`sale:${line}`, 40], [`sale:${line}:edit:1`, 20]]) {
      await stock.truTonKho({ ...params(scope), so_luong: amount, ten_quy_cach: 'Chưa phân loại',
        loai_phieu: 'ban_hang', ma_phieu: code('FIFO_EDIT'), fifo_movement_key: key, fifo_line_id: line });
    }
    await isolated.connection.transaction(session => fifo.reassignIssueLine({
      from_line_id: line, to_line_id: mergedLine, to_document_id: new isolated.Types.ObjectId(), session }));
    await stock.congTonKho({ ...params(scope), so_luong: 60, gia_von: 20, ten_quy_cach: 'Chưa phân loại',
      loai_phieu: 'tra_hang', ma_phieu: code('FIFO_RETURN'), fifo_movement_key: `return:${mergedLine}`,
      fifo_restore_key: `sale:${mergedLine}`, fifo_restore_line_id: mergedLine, fifo_require_original: true });
    assert.equal((await summary(scope, a)).so_luong_con_lai, 50);
    assert.equal((await summary(scope, b)).so_luong_con_lai, 50);
    assert.equal(await total(scope), 100);
    await reconciled(scope);
  });

  await test('actual invoice controller replays a completed request after stock runs out and cancels once', async () => {
    const scope = await fresh(), receipt = await receive(scope, 100);
    const controller = require('../../controllers/dathangcontroller/invoice.controller');
    const body = { kho_id: String(scope.kho_id), stock_request_key: code('invoice-request'),
      items: [{ hang_hoa_id: String(scope.hang_hoa_id), ten_quy_cach: 'Chưa phân loại', so_luong: 100, don_gia_ban: 20 }] };
    const first = await invoke(controller.createInvoice, body);
    assert.equal(first.result.success, true, JSON.stringify(first));
    assert.equal(await total(scope), 0);
    const replay = await invoke(controller.createInvoice, body);
    assert.equal(replay.result.success, true, JSON.stringify(replay));
    assert.equal(String(replay.result.id), String(first.result.id));
    const conflict = await invoke(controller.createInvoice, { ...body, ghi_chu: 'changed content' });
    assert.equal(conflict.statusCode, 409);
    const cancelled = await invoke(controller.postHoaDonIdCancel, {}, first.result.id);
    assert.equal(cancelled.result.success, true, JSON.stringify(cancelled));
    await invoke(controller.postHoaDonIdCancel, {}, first.result.id);
    assert.equal((await summary(scope, receipt)).so_luong_con_lai, 100);
    assert.equal(await total(scope), 100);
    await reconciled(scope);
  });

  await test('historical invoice cancellation keeps inactive-product source permission when clearing empty holds', async () => {
    const scope = await fresh(); await receive(scope, 100);
    const controller = require('../../controllers/dathangcontroller/invoice.controller');
    const created = await invoke(controller.createInvoice, { kho_id: String(scope.kho_id), stock_request_key: code('inactive-sale'),
      items: [{ hang_hoa_id: String(scope.hang_hoa_id), ten_quy_cach: 'Chưa phân loại', so_luong: 100, don_gia_ban: 20 }] });
    assert.equal(created.result.success, true, JSON.stringify(created));
    await models.HangHoa.updateOne({ _id: scope.hang_hoa_id }, { $set: { trang_thai: 'inactive',
      ngung_kinh_doanh_at: new Date(Date.now() + 1000) } });
    const cancelled = await invoke(controller.postHoaDonIdCancel, {}, created.result.id);
    assert.equal(cancelled.result.success, true, JSON.stringify(cancelled));
    assert.equal(await total(scope), 100);
    assert.equal((await models.HangHoa.findById(scope.hang_hoa_id)).trang_thai, 'inactive');
    await reconciled(scope);
  });

  await test('actual invoice edits change only quantity differences and cancellation restores all issue revisions', async () => {
    const scope = await fresh(), receipt = await receive(scope, 100);
    const controller = require('../../controllers/dathangcontroller/invoice.controller');
    const created = await invoke(controller.createInvoice, { kho_id: String(scope.kho_id), stock_request_key: code('edit-request'),
      items: [{ hang_hoa_id: String(scope.hang_hoa_id), ten_quy_cach: 'Chưa phân loại', so_luong: 40, don_gia_ban: 20 }] });
    assert.equal(created.result.success, true, JSON.stringify(created));
    const line = await models.CTHoaDonBanHang.findOne({ hoa_don_id: created.result.id }).lean();
    for (const amount of [60, 50]) {
      const result = await invoke(controller.postHoaDonIdSave, { items: [{ _id: String(line._id), so_luong: amount,
        don_gia: 20, chiet_khau: 0 }] }, created.result.id);
      assert.equal(result.result.success, true, JSON.stringify(result));
      assert.equal(await total(scope), 100 - amount);
    }
    const cancelled = await invoke(controller.postHoaDonIdCancel, {}, created.result.id);
    assert.equal(cancelled.result.success, true, JSON.stringify(cancelled));
    assert.equal((await summary(scope, receipt)).so_luong_da_xuat, 0);
    assert.equal(await total(scope), 100);
    await reconciled(scope);
  });

  await test('actual delivery controller replays partial delivery and invoice cancellation restores order demand', async () => {
    const scope = await fresh(), receipt = await receive(scope, 100);
    const held = await order(scope, 100), controller = require('../../controllers/dathangcontroller/order.controller');
    await isolated.connection.transaction(session => sales.syncOrderReservations(held.document, { session }));
    let first;
    for (const amount of [30, 40]) {
      const body = { kho_id: String(scope.kho_id), stock_request_key: code('delivery-request'),
        items: [{ ct_don_hang_id: String(held.line._id), hang_hoa_id: String(scope.hang_hoa_id),
          so_luong_giao: amount, don_gia_giao: 20 }] };
      const result = await invoke(controller.confirmOrderDelivery, body, String(held.document._id));
      assert.equal(result.result.success, true, JSON.stringify(result));
      const replay = await invoke(controller.confirmOrderDelivery, body, String(held.document._id));
      assert.equal(String(replay.result.data.hoa_don_id), String(result.result.data.hoa_don_id));
      if (!first) first = result.result;
    }
    const cancellation = await invoke(require('../../controllers/dathangcontroller/invoice.controller').postHoaDonIdCancel,
      {}, first.data.hoa_don_id);
    assert.equal(cancellation.result.success, true, JSON.stringify(cancellation));
    const line = await models.CTDonHang.findById(held.line._id).lean();
    assert.equal(line.so_luong_da_giao, 40);
    assert.equal(line.so_luong_con_thieu, 60);
    assert.equal((await summary(scope, receipt)).so_luong_dang_giu, 60);
    assert.equal(await total(scope), 60);
    await reconciled(scope);
  });

  await test('legacy draft save and checkout use transactional order holdings and invoice stock movement', async () => {
    const scope = await fresh(), receipt = await receive(scope, 100);
    const controller = require('../../controllers/dathangcontroller/banHang.controller');
    const body = { kho_id: String(scope.kho_id), ten_nguoi_nhan: 'FIFO draft customer', dia_chi_nhan: 'Test address',
      items: [{ hang_hoa_id: String(scope.hang_hoa_id),
      so_luong: 40, don_gia_ban: 20 }] };
    const created = await invoke(controller.postDraft, body);
    assert.equal(created.result.success, true, JSON.stringify(created));
    const updatedBody = { ...body, draft_order_id: created.result.draft_order_id,
      items: [{ ...body.items[0], so_luong: 30 }] };
    const updated = await invoke(controller.postDraft, updatedBody);
    assert.equal(updated.result.success, true, JSON.stringify(updated));
    const shipment = await models.VanDon.findOne({ don_hang_id: created.result.draft_order_id }).lean();
    assert.equal(shipment.ten_nguoi_nhan, body.ten_nguoi_nhan);
    assert.equal((await summary(scope, receipt)).so_luong_dang_giu, 30);
    const checkoutBody = { ...updatedBody, stock_request_key: code('legacy-checkout') };
    const checkout = await invoke(controller.postAdd, checkoutBody);
    assert.equal(checkout.result.success, true, JSON.stringify(checkout));
    const replay = await invoke(controller.postAdd, checkoutBody);
    assert.equal(replay.result.success, true, JSON.stringify(replay));
    assert.equal(await total(scope), 70);
    assert.equal((await summary(scope, receipt)).so_luong_dang_giu, 0);
    await reconciled(scope);
  });

  await test('actual sales return restores its sale source once and invoice cancellation reports linked returns', async () => {
    const scope = await fresh(), receipt = await receive(scope, 100);
    const controller = require('../../controllers/dathangcontroller/invoice.controller');
    const created = await invoke(controller.createInvoice, { kho_id: String(scope.kho_id), stock_request_key: code('return-sale'),
      items: [{ hang_hoa_id: String(scope.hang_hoa_id), ten_quy_cach: 'Chưa phân loại', so_luong: 40, don_gia_ban: 20 }] });
    assert.equal(created.result.success, true, JSON.stringify(created));
    const line = await models.CTHoaDonBanHang.findOne({ hoa_don_id: created.result.id }).lean();
    // A zero-money return isolates physical/source restoration from cashbook
    // behavior, which is covered by the project's cashbook integration suite.
    const body = { kho_id: String(scope.kho_id), hoa_don_id: String(created.result.id), stock_request_key: code('return-request'),
      items: [{ ct_hoa_don_id: String(line._id), hang_hoa_id: String(scope.hang_hoa_id), so_luong: 10, don_gia: 0 }] };
    const returned = await invoke(require('../../controllers/dathangcontroller/return.controller').postTraHangAdd, body);
    assert.equal(returned.result.success, true, JSON.stringify(returned));
    const replay = await invoke(require('../../controllers/dathangcontroller/return.controller').postTraHangAdd, body);
    assert.equal(String(replay.result.id), String(returned.result.id));
    assert.equal((await summary(scope, receipt)).so_luong_con_lai, 70);
    const blocked = await invoke(controller.postHoaDonIdCancel, {}, created.result.id);
    assert.equal(blocked.statusCode, 409);
    assert.match(blocked.result.message, /trả hàng/);
    assert.equal(await total(scope), 70);
    await reconciled(scope);
  });

  await test('actual invoice copy holds available sources and pending-copy cancellation releases them without stock movement', async () => {
    const scope = await fresh(), receipt = await receive(scope, 100);
    const controller = require('../../controllers/dathangcontroller/invoice.controller');
    const created = await invoke(controller.createInvoice, { kho_id: String(scope.kho_id), stock_request_key: code('copy-sale'),
      items: [{ hang_hoa_id: String(scope.hang_hoa_id), ten_quy_cach: 'Chưa phân loại', so_luong: 40, don_gia_ban: 20 }] });
    assert.equal(created.result.success, true, JSON.stringify(created));
    const copy = await invoke(controller.postHoaDonIdDuplicate, {}, created.result.id);
    assert.equal(copy.result.success, true, JSON.stringify(copy));
    assert.equal((await summary(scope, receipt)).so_luong_dang_giu, 40);
    assert.equal(await total(scope), 60);
    const cancelled = await invoke(controller.postHoaDonIdCancel, {}, copy.result.invoice_id);
    assert.equal(cancelled.result.success, true, JSON.stringify(cancelled));
    assert.equal((await summary(scope, receipt)).so_luong_dang_giu, 0);
    assert.equal(await total(scope), 60);
    await reconciled(scope);
  });

  await test('actual invoice merge retains original issue allocations and rejects mixing pending and issued stock', async () => {
    const scope = await fresh(), receipt = await receive(scope, 100);
    const invoiceController = require('../../controllers/dathangcontroller/invoice.controller');
    const mergeController = require('../../controllers/dathangcontroller/merge.controller');
    const customer = await models.KhachHang.create({ cua_hang_id: store._id, ma_khach_hang: code('FIFO_CUSTOMER'),
      ten_khach_hang: 'FIFO merge test' });
    const invoices = [];
    for (const amount of [20, 20]) {
      const created = await invoke(invoiceController.createInvoice, { kho_id: String(scope.kho_id),
        khach_hang_id: String(customer._id), stock_request_key: code('merge-sale'),
        items: [{ hang_hoa_id: String(scope.hang_hoa_id), ten_quy_cach: 'Chưa phân loại', so_luong: amount, don_gia_ban: 0 }] });
      assert.equal(created.result.success, true, JSON.stringify(created));
      invoices.push(String(created.result.id));
    }
    const copied = await invoke(invoiceController.postHoaDonIdDuplicate, {}, invoices[0]);
    assert.equal(copied.result.success, true, JSON.stringify(copied));
    const mixed = await invoke(mergeController.postGopHoaDon, { hoa_don_ids: [invoices[0], copied.result.invoice_id],
      hoa_don_nhan_id: invoices[0] });
    assert.equal(mixed.statusCode, 409);
    await invoke(invoiceController.postHoaDonIdCancel, {}, copied.result.invoice_id);
    const merged = await invoke(mergeController.postGopHoaDon, { hoa_don_ids: invoices, hoa_don_nhan_id: invoices[0] });
    assert.equal(merged.result.success, true, JSON.stringify(merged));
    assert.equal(await total(scope), 60);
    const cancelled = await invoke(invoiceController.postHoaDonIdCancel, {}, invoices[0]);
    assert.equal(cancelled.result.success, true, JSON.stringify(cancelled));
    assert.equal((await summary(scope, receipt)).so_luong_da_xuat, 0);
    assert.equal(await total(scope), 100);
    await reconciled(scope);
  });
};
