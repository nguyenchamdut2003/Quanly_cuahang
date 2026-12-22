const models = require('../models/kiot.model');
const { resolveCurrentStoreId } = require('../utils/storeScope');
const service = require('../services/vatChuaIndependentReturn.service');
const ref = value => String(value && value._id || value || '');
const sourceModels = { phieu_nhap: 'PhieuNhap', hoa_don: 'HoaDonBanHang', don_hang: 'DonHang' };
function endpoint(work, write = false) {
  return async (req, res) => {
    try {
      const storeId = await resolveCurrentStoreId(req, { write });
      return res.json({ success: true, data: await work(req, storeId) });
    } catch (error) {
      return res.status(error.statusCode || 400).json({ success: false, message: error.message });
    }
  };
}
exports.context = endpoint(async (req, storeId) => {
  const direction = req.query.direction;
  if (!['supplier', 'customer'].includes(direction)) throw new Error('Chiều trả không hợp lệ.');
  const Partner = direction === 'supplier' ? models.NhaCungCap : models.KhachHang;
  const parties = await Partner.find({ trang_thai: 'active', deleted_at: null,
    $or: [{ cua_hang_id: storeId }, { cua_hang_id: null }] }).select('ten_ncc ma_ncc ten_khach_hang ma_khach_hang').lean();
  const warehouses = await models.Kho.find({ cua_hang_id: storeId, trang_thai: 'active', deleted_at: null }).select('ten_kho ma_kho').lean();
  const books = await models.SoQuy.find({ trang_thai: 'active', $or: [{ cua_hang_id: storeId }, { cua_hang_id: null }] })
    .setOptions({ strictQuery: false }).select('ten_so_quy loai_so_quy').lean();
  let partyId = ref(req.query.partyId), khoId = '', sourceId = '';
  if (req.query.sourceType || req.query.sourceId) {
    const Model = models[sourceModels[req.query.sourceType]];
    if (!Model || !/^[a-f\d]{24}$/i.test(req.query.sourceId || '')) throw new Error('Chứng từ nguồn không hợp lệ.');
    const source = await Model.findOne({ _id: req.query.sourceId, cua_hang_id: storeId }).lean();
    if (!source) throw new Error('Không tìm thấy nguồn trong cửa hàng.');
    partyId = ref(direction === 'supplier' ? source.nha_cung_cap_id : source.khach_hang_id);
    khoId = ref(source.kho_id); sourceId = ref(source._id);
  }
  return { parties, warehouses, books, partyId, khoId, sourceId };
});
exports.balances = endpoint(async (req, storeId) => {
  const { rows, sources, returns } = await service.loadBalances({ direction: req.query.direction, partyId: req.query.partyId, storeId });
  return { rows, supplier_totals: req.query.direction === 'supplier' ? service.supplierBalances(sources, returns) : undefined,
    history: returns.filter(r => r.source_type === 'independent_return').map(r => ({ id: r._id,
    code: r.ma_nhap_vat_chua || r.ma_xuat_vat_chua, quantity: r.tong_so_luong, date: r.ngay_thuc_hien || r.created_at,
    movement_ids: (r.return_allocations || []).map(a => ref(a.movement_id)), source_ids: (r.return_allocations || []).map(a => ref(a.source_id)),
    kind: r.ma_nhap_vat_chua ? 'nhap' : 'xuat', status: r.trang_thai })) };
});
exports.create = endpoint((req, storeId) => service.createReturn({ ...req.body, storeId }, req.user._id), true);
exports.cancel = endpoint((req, storeId) => service.cancelReturn({ ...req.body, id: req.params.id, storeId }, req.user._id), true);
