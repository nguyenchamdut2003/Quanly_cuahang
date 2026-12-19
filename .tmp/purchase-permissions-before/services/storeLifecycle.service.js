const mongoose = require('mongoose');
const { createWarehouseLifecycleService, warehouseReferencePaths } = require('./warehouseLifecycle.service');
const { warehouseError } = require('../utils/warehousePermission');

const ownershipFields = new Set(['kho_id', 'phieu_nhap_id', 'phieu_tra_nhap_id', 'phieu_tra_hang_nhap_id',
    'don_hang_id', 'hoa_don_id', 'phieu_tra_hang_id', 'phieu_kiem_kho_id', 'phieu_xuat_id',
    'phieu_xuat_huy_id', 'phan_bo_hang_id', 'phieu_thu_chi_id', 'bang_luong_id', 'phieu_tam_ung_id']);
const ref = value => String(value && value._id || value || '');
const effective = row => row && !row.deleted_at && row.trang_thai_du_lieu !== 'inactive'
    && !['cancelled', 'merged', 'huy'].includes(row.trang_thai);
const nonzero = value => value != null && Number(value) !== 0;
const money = value => Number(value).toLocaleString('vi-VN') + 'đ';

function createStoreLifecycleService(models, finance = {}) {
    async function read(name, filter, session) {
        if (!models[name]) return [];
        let query = models[name].find(filter);
        if (session) query = query.session(session);
        return query.lean();
    }

    async function inspectStoreUsage({ storeId, session } = {}) {
        if (!mongoose.isObjectIdOrHexString(storeId)) throw warehouseError('Cửa hàng không hợp lệ.', 400, 'store_invalid');
        let query = models.CuaHang.findById(storeId);
        if (session) query = query.session(session);
        const store = await query.lean();
        if (!store) throw warehouseError('Không tìm thấy cửa hàng.', 404, 'store_not_found');
        const data = {}, dependencies = [];
        const warehouses = await read('Kho', { cua_hang_id: storeId }, session);
        const warehouseIds = warehouses.map(row => row._id);
        // Read every registered store reference, including inactive master data,
        // accounts, personnel and configuration. Missing store fields on older
        // documents are resolved through their warehouse/owning document.
        for (const [name, Model] of Object.entries(models)) {
            if (name === 'CuaHang' || !Model.schema || typeof Model.find !== 'function') continue;
            const clauses = [];
            if (Model.schema.path('cua_hang_id')) clauses.push({ cua_hang_id: storeId });
            for (const path of warehouseReferencePaths(Model.schema)) if (warehouseIds.length) clauses.push({ [path]: { $in: warehouseIds } });
            if (clauses.length) data[name] = await read(name, clauses.length === 1 ? clauses[0] : { $or: clauses }, session);
        }
        // Follow ownership links, never creator/customer/catalog links: those
        // can legitimately be shared and must not pull in another store's data.
        for (let pass = 0; pass < 3; pass++) {
            let changed = false;
            for (const [name, Model] of Object.entries(models)) {
                if (name === 'CuaHang' || !Model.schema || typeof Model.find !== 'function') continue;
                const clauses = [];
                Model.schema.eachPath((field, type) => {
                    const parent = type.options && type.options.ref;
                    if (ownershipFields.has(field) && data[parent] && data[parent].length) {
                        clauses.push({ [field]: { $in: data[parent].map(row => row._id) } });
                    }
                });
                if (!clauses.length) continue;
                if (Model.schema.path('cua_hang_id')) clauses.push({ cua_hang_id: storeId });
                const rows = await read(name, { $or: clauses }, session);
                const merged = new Map((data[name] || []).map(row => [ref(row._id), row]));
                for (const row of rows) merged.set(ref(row._id), row);
                if (merged.size !== (data[name] || []).length) changed = true;
                data[name] = [...merged.values()];
            }
            if (!changed) break;
        }
        for (const [model, rows] of Object.entries(data)) if (rows.length) dependencies.push({ model, count: rows.length });

        // Reuse the warehouse lifecycle rules over a store-wide scope. This
        // includes documents without kho_id and stock in orphan/inactive kho.
        // Only warehouse-reference predicates are widened; source IDs, products
        // and all other query predicates keep their original meaning.
        const virtualId = new mongoose.Types.ObjectId();
        const scopedModels = {};
        for (const [name, Model] of Object.entries(models)) {
            if (!Model.schema || typeof Model.find !== 'function') continue;
            const paths = warehouseReferencePaths(Model.schema);
            const widen = filter => {
                if (filter && (paths.some(path => ref(filter[path]) === ref(virtualId))
                    || filter.$or && filter.$or.some(branch => paths.some(path => ref(branch[path]) === ref(virtualId))))) {
                    const clauses = [];
                    if (Model.schema.path('cua_hang_id')) clauses.push({ cua_hang_id: storeId });
                    for (const path of paths) if (warehouseIds.length) clauses.push({ [path]: { $in: warehouseIds } });
                    return clauses.length ? { $or: clauses } : { _id: { $in: [] } };
                }
                return filter;
            };
            scopedModels[name] = { schema: Model.schema,
                find: filter => Model.find(widen(filter)), exists: filter => Model.exists(widen(filter)) };
        }
        scopedModels.Kho = { findOne: () => {
            const result = { session() { return result; }, lean: async () => ({ _id: virtualId, cua_hang_id: storeId, trang_thai: store.trang_thai }) };
            return result;
        } };
        const warehouseUsage = await createWarehouseLifecycleService(scopedModels).inspectWarehouseUsage({ warehouseId: virtualId, storeId, session });
        const blockers = warehouseUsage.blockers.filter(row => !['container_stock', 'shipments_pending', 'shipment_cod_pending'].includes(row.code));
        const stockModels = { goods_stock: ['TonKho', 'so_luong'], lot_stock: ['TonKhoLo', 'so_luong'],
            specification_stock: ['TonKhoLoQuyCach', 'so_luong'], lot_balance: ['LoHang', 'so_luong_con_lai'] };
        for (const blocker of blockers) if (stockModels[blocker.code]) {
            const [name, field] = stockModels[blocker.code];
            const locations = [...new Set((data[name] || []).filter(row => nonzero(row[field])).map(row => {
                const warehouse = warehouses.find(item => ref(item._id) === ref(row.kho_id));
                return warehouse ? warehouse.ten_kho || warehouse.ma_kho : 'dữ liệu kho chưa xác định';
            }))];
            blocker.message += ' Vị trí: ' + locations.join(', ') + '.';
        }
        const add = (code, rows, message, extra = {}) => {
            if (rows.length) blockers.push({ code, count: rows.length, message, ...extra });
        };
        const containers = (data.VatChua || []).filter(row => nonzero(row.so_luong_ton));
        add('store_container_stock', containers, 'Cửa hàng còn tồn vật chứa: ' + containers.map(row => `${Number(row.so_luong_ton).toLocaleString('vi-VN')} ${row.ten_vat_chua || 'vật chứa'}`).join('; ') + '.');
        for (const [name, label, code] of [['KhachHang', 'khách hàng', 'customer_debt'], ['NhaCungCap', 'nhà cung cấp', 'supplier_debt']]) {
            // tong_no is the balance maintained by the existing debt services.
            // Do not net balances across different counterparties.
            const rows = (data[name] || []).filter(row => nonzero(row.tong_no));
            add(code, rows, 'Còn công nợ ' + label + ': ' + rows.map(row => `${row.ten_khach_hang || row.ten_ncc || ref(row._id)}: ${money(row.tong_no)}`).join('; ') + '.');
        }
        const purchases = (data.PhieuNhap || []).filter(row => effective(row) && row.trang_thai === 'completed');
        if (purchases.length && finance.loadPurchaseSourceBalances) {
            const balances = await finance.loadPurchaseSourceBalances(purchases.map(row => row._id), storeId, { session });
            const pending = balances.filter(row => nonzero(row.con_no_ncc));
            add('purchase_debt', pending, 'Còn nghĩa vụ thanh toán phiếu nhập: ' + pending.map(row => `${row.ma_phieu_nhap || ref(row._id)}: ${money(row.con_no_ncc)}`).join('; ') + '.');
        }
        const returns = (data.PhieuTraHangNhap || []).filter(row => effective(row) && row.trang_thai === 'completed');
        const refunds = returns.filter(row => finance.remainingSupplierReturn && finance.remainingSupplierReturn(row) > 0);
        add('supplier_refund', refunds, 'Nhà cung cấp còn phải hoàn tiền: ' + refunds.map(row => `${row.ma_phieu_tra_nhap || ref(row._id)}: ${money(finance.remainingSupplierReturn(row))}`).join('; ') + '.');
        // Use the same remaining-amount calculations as the cashbook picker,
        // now read in the lifecycle transaction's snapshot.
        if (finance.getDocumentRemaining) for (const [name, type, kind, code, label] of [
            ['DonHang', 'don_hang', 'thu', 'order_receivable', 'đơn hàng còn phải thu'],
            ['HoaDonBanHang', 'hoa_don', 'thu', 'invoice_receivable', 'hóa đơn còn phải thu'],
            ['PhieuTraHang', 'phieu_tra_hang', 'chi', 'customer_refund', 'tiền còn phải hoàn khách'],
            ['VanDon', 'van_don', 'chi', 'carrier_payable', 'phí vận chuyển còn phải trả']
        ]) {
            const pending = [];
            for (const row of (data[name] || []).filter(effective)) {
                const balance = await finance.getDocumentRemaining({ cua_hang_id: storeId, document_type: type,
                    document_id: row._id, loai_phieu: kind, session });
                if (balance.found && balance.remaining > 0) pending.push({ ...row, remaining: balance.remaining, code: balance.code });
            }
            add(code, pending, 'Còn ' + label + ': ' + pending.map(row => `${row.code || ref(row._id)}: ${money(row.remaining)}`).join('; ') + '.');
        }
        const shipments = (data.VanDon || []).filter(effective);
        const shipping = shipments.filter(row => row.trang_thai !== 'completed');
        add('shipments_pending', shipping, `Còn ${shipping.length} vận đơn/giao hàng chưa hoàn tất.`);
        const cod = shipments.filter(row => row.cod_enabled && Number(row.cod_amount || 0) > 0 && !['khong_cod', 'da_doi_soat'].includes(row.trang_thai_cod));
        add('shipment_cod_pending', cod, `Còn ${cod.length} vận đơn chưa hoàn tất thu/đối soát COD.`);
        const manualContainers = (data.NhapVatChua || []).filter(row => effective(row) && row.source_type === 'manual' && row.doi_tuong_type === 'nha_cung_cap');
        if (manualContainers.length && finance.loadContainerPaymentTotals && finance.loadContainerReturnTotals) {
            const paid = await finance.loadContainerPaymentTotals(manualContainers, { storeId, session });
            const returned = await finance.loadContainerReturnTotals(manualContainers, { storeId, session });
            const pending = manualContainers.map(row => ({ ...row,
                remaining: Math.max(0, Number(row.tong_tien || 0) - Number(paid.get(ref(row._id)) || 0) - Number(returned.get(ref(row._id)) || 0))
            })).filter(row => row.remaining > 0);
            add('container_payment_pending', pending, 'Còn tiền nhập vật chứa chưa thanh toán: ' + pending.map(row => `${row.ma_nhap_vat_chua}: ${money(row.remaining)}`).join('; ') + '.');
        }
        const advances = (data.PhieuTamUng || []).filter(row => effective(row) && nonzero(row.con_lai));
        add('advances_pending', advances, 'Còn tạm ứng chưa cấn trừ/hoàn tất: ' + advances.map(row => `${row.ma_phieu || ref(row._id)}: ${money(row.con_lai)}`).join('; ') + '.');
        const activePayrolls = (data.BangLuong || []).filter(effective);
        const assignedAdvances = new Set(activePayrolls.flatMap(row => (row.tam_ung_ids || []).map(ref)));
        const employeeAdvances = (data.TamUngNhanVien || []).filter(row => effective(row) && Number(row.so_tien || 0) > 0
            && !assignedAdvances.has(ref(row._id)) && !activePayrolls.some(payroll => ref(payroll._id) === ref(row.chi_tiet_bang_luong_id)));
        add('employee_advances', employeeAdvances, `Còn ${employeeAdvances.length} tạm ứng nhân viên chưa gắn bảng lương để quyết toán.`);
        const payments = (data.ThanhToanLuong || []).filter(effective);
        const paymentMap = {};
        for (const row of payments) (paymentMap[ref(row.bang_luong_id)] ||= []).push(row);
        const payrolls = (data.BangLuong || []).filter(effective).filter(row => {
            if (!finance.serializePayroll) return nonzero(row.con_phai_tra);
            const balance = finance.serializePayroll(row, paymentMap);
            return nonzero(balance.con_can_tra) || nonzero(balance.con_nsdld);
        });
        add('payroll_pending', payrolls, `Còn ${payrolls.length} bảng lương/nghĩa vụ đóng nộp chưa thanh toán hết.`);
        const receipts = (data.PhieuThuChi || []).filter(row => effective(row) && !['paid', 'completed'].includes(row.trang_thai));
        add('receipts_pending', receipts, `Còn ${receipts.length} phiếu thu/chi đang chờ xử lý.`);
        const trips = (data.ChuyenXe || []).filter(row => effective(row) && !['hoan_thanh', 'completed'].includes(row.trang_thai));
        add('trips_pending', trips, `Còn ${trips.length} chuyến giao hàng chưa hoàn tất.`);
        const hasDependencies = dependencies.length > 0 || warehouseUsage.hasDependencies;
        return { store, hasDependencies, dependencies, blockers, canRemove: !blockers.length,
            action: blockers.length ? 'blocked' : hasDependencies ? 'deactivate' : 'delete',
            message: blockers.length ? blockers.map(row => row.message).join(' ') + ' Không thể xóa/ngừng hoạt động cửa hàng.'
                : hasDependencies ? 'Cửa hàng đã có dữ liệu liên quan; chỉ có thể ngừng hoạt động.' : 'Cửa hàng chưa sử dụng; có thể xóa vĩnh viễn.' };
    }

    async function mutateStore({ storeId, operation = 'remove', payload = {} }) {
        if (!mongoose.isObjectIdOrHexString(storeId)) throw warehouseError('Cửa hàng không hợp lệ.', 400, 'store_invalid');
        try {
            return await models.CuaHang.db.transaction(async session => {
                const store = await models.CuaHang.findOneAndUpdate({ _id: storeId }, { $inc: { __v: 1 } }, { session, returnDocument: 'after' });
                if (!store) throw warehouseError('Không tìm thấy cửa hàng.', 404, 'store_not_found');
                let usage;
                if (operation === 'remove' || payload.trang_thai === 'inactive' && store.trang_thai !== 'inactive') {
                    usage = await inspectStoreUsage({ storeId, session });
                    if (!usage.canRemove) throw Object.assign(warehouseError(usage.message, 409, 'store_blocked'), { blockers: usage.blockers });
                }
                if (operation === 'remove' && usage.action === 'delete') {
                    await models.CuaHang.deleteOne({ _id: storeId }, { session });
                    return { action: 'delete', data: null, code: 'store_deleted', message: 'Đã xóa cửa hàng chưa từng sử dụng.' };
                }
                const data = await models.CuaHang.findOneAndUpdate({ _id: storeId }, { $set: operation === 'remove' ? { trang_thai: 'inactive' } : payload },
                    { session, returnDocument: 'after', runValidators: true });
                const inactive = data.trang_thai === 'inactive';
                return { action: inactive ? 'deactivate' : 'update', data, code: inactive ? 'store_deactivated' : 'store_updated',
                    message: inactive ? 'Đã ngừng hoạt động cửa hàng. Toàn bộ lịch sử và liên kết được giữ nguyên.' : 'Đã cập nhật cửa hàng.' };
            }, { readConcern: { level: 'snapshot' }, writeConcern: { w: 'majority' } });
        } catch (error) {
            if ([20, 303].includes(error.code)) throw warehouseError('MongoDB cần hỗ trợ transaction (replica set) để thay đổi trạng thái cửa hàng an toàn.', 503, 'store_transaction_required');
            throw error;
        }
    }
    return { inspectStoreUsage, mutateStore };
}

let service;
function defaultService() {
    if (!service) {
        const { CuaHang } = require('../models/kiot.model');
        service = createStoreLifecycleService(CuaHang.db.models, {
            loadPurchaseSourceBalances: (...args) => require('./purchaseGroupQuery.service').loadPurchaseSourceBalances(...args),
            remainingSupplierReturn: row => require('./purchaseReturnGroupList.service').remaining(row),
            serializePayroll: (...args) => require('../controllers/chamcongcontroller/chamcong.helpers').serializeBangLuong(...args),
            getDocumentRemaining: options => require('./cashbookRelatedDocument.service').getDocumentRemaining(options),
            loadContainerPaymentTotals: (...args) => require('./vatChuaPaymentTotals.service').loadNhapVatChuaPaymentTotals(...args),
            loadContainerReturnTotals: (...args) => require('./vatChuaPaymentTotals.service').loadNhapVatChuaReturnTotals(...args)
        });
    }
    return service;
}
module.exports = { createStoreLifecycleService,
    inspectStoreUsage: options => defaultService().inspectStoreUsage(options),
    mutateStore: options => defaultService().mutateStore(options) };
