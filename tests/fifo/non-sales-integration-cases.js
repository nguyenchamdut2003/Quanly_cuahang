const assert = require('node:assert/strict');

module.exports = async function runNonSalesCases({ test, models, fresh, receive, summary, total, reconciled, user, store }) {
  const disposal = require('../../services/xuatHuyStock.service');
  const { createKiemKho } = require('../../controllers/kiemkhocontroller/services/create.service');
  const { cancelKiemKho } = require('../../controllers/kiemkhocontroller/services/cancel.service');
  const purchaseService = require('../../services/purchase.service');
  const purchaseGroups = require('../../services/purchaseGroup.service');
  const groupReturns = require('../../services/purchaseGroupReturn.service');
  const operations = require('../../controllers/traHangNhap.controller').returnOperations;

  await test('PN summary projects an old order hold read-only before the first FIFO reservation write', async () => {
    const scope = await fresh(), a = await receive(scope, 100);
    const { FifoReservation, FifoSource } = require('../../models/fifo.model');
    const order = await models.DonHang.create({ cua_hang_id: store._id, kho_id: scope.kho_id,
      ma_don_hang: 'READ_ONLY_HOLD_' + scope.hang_hoa_id, trang_thai: 'draft' });
    await models.CTDonHang.create({ don_hang_id: order._id, hang_hoa_id: scope.hang_hoa_id,
      so_luong: 80, so_luong_dat: 80, so_luong_con_thieu: 80, ten_quy_cach: 'Chưa phân loại' });
    const sourceBefore = await FifoSource.findOne({ kho_id: scope.kho_id, hang_hoa_id: scope.hang_hoa_id }).lean();
    const result = await summary(scope, a);
    assert.equal(result.verified, true);
    assert.equal(result.so_luong_dang_giu, 80);
    assert.equal(result.so_luong_kha_dung, 20);
    assert.equal(await FifoReservation.countDocuments({ kho_id: scope.kho_id, hang_hoa_id: scope.hang_hoa_id }), 0);
    assert.deepEqual((await FifoSource.findById(sourceBefore._id).lean()).variants, sourceBefore.variants);
    assert.equal(await total(scope), 100);
    await reconciled(scope);
  });

  await test('disposal service applies FIFO and cancellation restores the exact original source after a later receipt', async () => {
    const scope = await fresh(), a = await receive(scope, 100);
    const ticket = await models.PhieuXuatHuy.create({ ma_xuat_huy: 'FIFO_DISPOSAL_' + scope.hang_hoa_id,
      cua_hang_id: scope.cua_hang_id, kho_id: scope.kho_id, trang_thai: 'completed', ly_do_huy: 'Thử FIFO' });
    const line = await models.CTXuatHuy.create({ phieu_xuat_huy_id: ticket._id, hang_hoa_id: scope.hang_hoa_id,
      so_luong: 30, gia_von: 20, thanh_tien: 600, ten_quy_cach: 'Chưa phân loại' });
    await disposal.applyXuatHuyLine(ticket, line, user);
    const b = await receive(scope, 50);
    await disposal.reverseXuatHuyLine(ticket, line, user);
    assert.equal((await summary(scope, a)).so_luong_con_lai, 100);
    assert.equal((await summary(scope, b)).so_luong_con_lai, 50);
    assert.equal(await total(scope), 150);
    await disposal.reverseXuatHuyLine(ticket, line, user);
    assert.equal(await total(scope), 150);
    await reconciled(scope);
  });

  await test('actual stocktake create and cancel preserve receipt quantity and reverse its adjustment source', async () => {
    const scope = await fresh(), a = await receive(scope, 100);
    const body = { cua_hang_id: store._id, kho_id: scope.kho_id, stock_request_key: 'KK_REQ_' + scope.hang_hoa_id,
      items: [{ hang_hoa_id: scope.hang_hoa_id, ten_quy_cach: 'Chưa phân loại', so_luong_thuc_te: 107, nguyen_nhan_lech: 'Thử tăng' }] };
    const result = await createKiemKho({ user: { _id: user }, body });
    assert.equal(await total(scope), 107);
    assert.equal((await summary(scope, a)).so_luong_con_lai, 100);
    const replay = await createKiemKho({ user: { _id: user }, body });
    assert.equal(String(replay.id), String(result.id));
    assert.equal(await models.PhieuKiemKho.countDocuments({ kho_id: scope.kho_id }), 1);
    assert.equal(await total(scope), 107);
    await assert.rejects(createKiemKho({ user: { _id: user }, body: { ...body,
      items: [{ ...body.items[0], so_luong_thuc_te: 108 }] } }), error => error.code === 'STOCK_REQUEST_CONFLICT');
    assert.equal(await total(scope), 107);
    await cancelKiemKho({ id: result.id, userId: user });
    assert.equal(await total(scope), 100);
    assert.equal((await summary(scope, a)).so_luong_con_lai, 100);
    await reconciled(scope);
  });

  await test('stocktake decrease cancellation restores the exact receipt allocations and is repeatable', async () => {
    const scope = await fresh(), a = await receive(scope, 100), b = await receive(scope, 50);
    const result = await createKiemKho({ user: { _id: user }, body: { cua_hang_id: store._id, kho_id: scope.kho_id,
      items: [{ hang_hoa_id: scope.hang_hoa_id, ten_quy_cach: 'Chưa phân loại', so_luong_thuc_te: 40, nguyen_nhan_lech: 'Thử giảm' }] } });
    assert.equal((await summary(scope, a)).so_luong_con_lai, 0);
    assert.equal((await summary(scope, b)).so_luong_con_lai, 40);
    await cancelKiemKho({ id: result.id, userId: user });
    await cancelKiemKho({ id: result.id, userId: user });
    assert.equal(await total(scope), 150);
    assert.equal((await summary(scope, a)).so_luong_con_lai, 100);
    assert.equal((await summary(scope, b)).so_luong_con_lai, 50);
    await reconciled(scope);
  });

  await test('failed later stocktake line rolls back the whole document and earlier stock/source writes', async () => {
    const scope = await fresh(), a = await receive(scope, 100);
    const count = await models.PhieuKiemKho.countDocuments({ kho_id: scope.kho_id });
    await assert.rejects(createKiemKho({ user: { _id: user }, body: { cua_hang_id: store._id, kho_id: scope.kho_id,
      items: [
        { hang_hoa_id: scope.hang_hoa_id, ten_quy_cach: 'Chưa phân loại', so_luong_thuc_te: 110, nguyen_nhan_lech: 'Dòng đầu' },
        { hang_hoa_id: scope.hang_hoa_id, so_luong_thuc_te: -1 }
      ] } }));
    assert.equal(await total(scope), 100);
    assert.equal((await summary(scope, a)).so_luong_con_lai, 100);
    assert.equal(await models.PhieuKiemKho.countDocuments({ kho_id: scope.kho_id }), count);
    await reconciled(scope);
  });

  await test('actual THG creates effective THN children only once and returns each specified PN source', async () => {
    const scope = await fresh();
    const supplier = await models.NhaCungCap.create({ cua_hang_id: store._id,
      ma_ncc: 'THG_NCC_' + scope.hang_hoa_id, ten_ncc: 'THG test supplier' });
    const receipts = [];
    for (const amount of [100, 50]) {
      const purchase = await purchaseService.createPurchase({ cua_hang_id: store._id, kho_id: scope.kho_id,
        nha_cung_cap_id: supplier._id, nguoi_tao_id: user, submitMode: 'completed', tinh_vao_cong_no: false,
        items: [{ hang_hoa_id: scope.hang_hoa_id, so_luong: amount, don_gia_nhap: 10 }] });
      const line = await models.CTPhieuNhap.findOne({ phieu_nhap_id: purchase._id }).lean();
      receipts.push({ purchase, line });
    }
    const group = await purchaseGroups.createPurchaseGroup({ sourceIds: receipts.map(row => row.purchase._id), storeId: store._id, userId: user });
    const data = { submitMode: 'completed', request_key: 'THG_REQ_' + scope.hang_hoa_id,
      sources: receipts.map((row, index) => ({ phieu_nhap_id: row.purchase._id,
        items: [{ hang_hoa_id: scope.hang_hoa_id, ct_phieu_nhap_id: row.line._id, so_luong: index ? 7 : 10,
          gia_tra_lai: 10, ten_quy_cach: 'Chưa phân loại' }] })) };
    const result = await groupReturns.createPurchaseGroupReturn({ groupId: group._id, storeId: store._id, userId: user, data }, { operations });
    assert.equal(result.children.length, 2);
    assert.equal(await total(scope), 133);
    assert.equal((await summary(scope, receipts[0])).so_luong_con_lai, 90);
    assert.equal((await summary(scope, receipts[1])).so_luong_con_lai, 43);
    const replay = await groupReturns.createPurchaseGroupReturn({ groupId: group._id, storeId: store._id, userId: user, data }, { operations });
    assert.equal(String(replay.id), String(result.id));
    assert.equal(await models.PhieuTraHangNhap.countDocuments({ phieu_tra_tong_hop_id: result.id }), 2);
    assert.equal(await total(scope), 133);
    await reconciled(scope);
  });
};
