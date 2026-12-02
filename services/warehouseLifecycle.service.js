const mongoose = require('mongoose');

// Keep zero-balance rows and cancelled/trashed documents as dependencies. A
// reference is historical evidence even when it no longer blocks deactivation.
const REFERENCE_MODELS = [
    'TonKho', 'TonKhoLo', 'TonKhoLoQuyCach', 'LoHang', 'LichSuKho', 'LichSuPhanLoai',
    'PhieuNhap', 'PhieuNhapTongHop', 'PhieuTraHangNhap', 'PhieuTraHangTongHop',
    'DonHang', 'HoaDonBanHang', 'PhieuTraHang', 'PhieuKiemKho',
    'PhieuXuatNoiBo', 'PhieuXuatHuy', 'PhanBoHang'
];

const DOCUMENT_RULES = [
    ['PhieuNhap', 'purchase_pending', 'phiếu nhập hàng chưa hoàn thành', ['completed', 'cancelled', 'merged']],
    ['PhieuTraHangNhap', 'purchase_return_pending', 'phiếu trả hàng nhập chưa hoàn thành', ['completed', 'cancelled']],
    ['PhieuTraHang', 'sale_return_pending', 'phiếu trả hàng chưa hoàn thành', ['completed', 'cancelled']],
    ['PhieuKiemKho', 'stocktake_pending', 'phiếu kiểm kho chưa hoàn thành', ['completed', 'cancelled']],
    ['PhieuXuatNoiBo', 'internal_export_pending', 'phiếu xuất dùng nội bộ chưa hoàn thành', ['completed', 'cancelled']],
    ['PhieuXuatHuy', 'destruction_pending', 'phiếu xuất hủy chưa hoàn thành', ['completed', 'cancelled']]
];

function lifecycleError(status, code, message) {
    return Object.assign(new Error(message), { status, statusCode: status, code });
}

function ref(value) {
    return String(value && value._id || value || '');
}

function visibleDocument(row) {
    return row.trang_thai_du_lieu !== 'inactive' && !row.deleted_at;
}

function nonzero(value) {
    return value != null && Number(value) !== 0;
}

function formatQuantity(value) {
    return Number(value).toLocaleString('vi-VN', { maximumFractionDigits: 8 });
}

function warehouseReferencePaths(schema, prefix = '') {
    const paths = [];
    if (!schema || typeof schema.eachPath !== 'function') return paths;
    schema.eachPath((name, type) => {
        const path = prefix + name;
        if (type.options && type.options.ref === 'Kho' || type.caster && type.caster.options && type.caster.options.ref === 'Kho') paths.push(path);
        if (type.schema) paths.push(...warehouseReferencePaths(type.schema, path + '.'));
    });
    return paths;
}

function createWarehouseLifecycleService(models) {
    async function rows(modelName, filter, session, select) {
        const Model = models[modelName];
        if (!Model) return [];
        let query = Model.find(filter);
        if (select) query = query.select(select);
        if (session) query = query.session(session);
        return query.lean();
    }

    async function inspectWarehouseUsage({ warehouseId, storeId, session = null } = {}) {
        if (!mongoose.isObjectIdOrHexString(warehouseId) || !mongoose.isObjectIdOrHexString(storeId)) {
            throw lifecycleError(400, 'invalid_warehouse', 'Mã kho hoặc cửa hàng không hợp lệ.');
        }
        let warehouseQuery = models.Kho.findOne({ _id: warehouseId, cua_hang_id: storeId });
        if (session) warehouseQuery = warehouseQuery.session(session);
        const warehouse = await warehouseQuery.lean();
        if (!warehouse) throw lifecycleError(404, 'warehouse_not_found', 'Không tìm thấy kho thuộc cửa hàng này.');

        const blockers = [];
        const limitations = [];
        let hasDependencies = false;
        const addBlocker = (code, count, message, extra = {}) => {
            if (count > 0) blockers.push({ code, count, message, ...extra });
        };

        // Discover additional real schema references too, so a dependent record
        // cannot accidentally become eligible for permanent deletion.
        const references = new Map();
        for (const [name, Model] of Object.entries(models)) {
            if (name === 'Kho' || !Model || typeof Model.find !== 'function') continue;
            const paths = warehouseReferencePaths(Model.schema);
            if (!paths.length && REFERENCE_MODELS.includes(name)) paths.push('kho_id');
            if (paths.length) references.set(name, paths);
        }
        for (const [name, paths] of references) {
            const filter = paths.length === 1 ? { [paths[0]]: warehouseId } : { $or: paths.map(path => ({ [path]: warehouseId })) };
            let query = models[name].exists(filter);
            if (session) query = query.session(session);
            if (await query) hasDependencies = true;
        }

        const stockByModel = {};
        const stockRules = [
            ['TonKho', 'so_luong', 'goods_stock', 'hàng hóa'],
            ['TonKhoLo', 'so_luong', 'lot_stock', 'tồn theo lô'],
            ['TonKhoLoQuyCach', 'so_luong', 'specification_stock', 'tồn theo quy cách'],
            ['LoHang', 'so_luong_con_lai', 'lot_balance', 'số dư lô hàng']
        ];
        for (const [name, quantityKey] of stockRules) {
            stockByModel[name] = (await rows(name, { kho_id: warehouseId }, session,
                '_id hang_hoa_id so_luong so_luong_con_lai lo_hang_id ten_quy_cach')).filter(row => nonzero(row[quantityKey]));
        }

        const productIds = [...new Set(Object.values(stockByModel).flat().map(row => ref(row.hang_hoa_id)).filter(Boolean))];
        const products = productIds.length ? await rows('HangHoa', { _id: { $in: productIds } }, session, '_id ten_hang don_vi_tinh_id') : [];
        const unitIds = [...new Set(products.map(row => ref(row.don_vi_tinh_id)).filter(Boolean))];
        const units = unitIds.length ? await rows('DonViTinh', { _id: { $in: unitIds } }, session, '_id ten_don_vi') : [];
        const productMap = new Map(products.map(row => [ref(row._id), row]));
        const unitMap = new Map(units.map(row => [ref(row._id), row.ten_don_vi]));
        const describeStock = (list, key) => {
            const byProduct = new Map();
            for (const row of list) {
                const id = ref(row.hang_hoa_id);
                const quantity = Number(row[key]);
                const keyWithSign = id + (quantity < 0 ? ':negative' : ':positive');
                const entry = byProduct.get(keyWithSign) || { hang_hoa_id: id, quantity: 0 };
                entry.quantity += quantity;
                byProduct.set(keyWithSign, entry);
            }
            return [...byProduct.values()].map(entry => {
                const product = productMap.get(entry.hang_hoa_id);
                const unit = unitMap.get(ref(product && product.don_vi_tinh_id)) || 'đơn vị';
                return { ...entry, unit, product: product && product.ten_hang || 'hàng hóa' };
            });
        };
        for (const [name, quantityKey, code, label] of stockRules) {
            const list = stockByModel[name];
            if (!list.length) continue;
            const quantities = describeStock(list, quantityKey);
            // Do not add the same goods again across the aggregate, lot and
            // specification layers. Report each layer as a distinct reason.
            const detail = quantities.map(row => `${formatQuantity(row.quantity)} ${row.unit} ${row.product}`).join('; ');
            addBlocker(code, list.length, `Kho còn ${label}: ${detail}.`, { quantities });
        }

        const documents = {};
        const sourceModels = ['PhieuNhap', 'PhieuTraHangNhap', 'PhieuTraHang', 'PhieuKiemKho',
            'PhieuXuatNoiBo', 'PhieuXuatHuy', 'DonHang', 'HoaDonBanHang', 'PhanBoHang'];
        for (const name of sourceModels) {
            documents[name] = await rows(name, { kho_id: warehouseId }, session,
                '_id trang_thai trang_thai_du_lieu deleted_at trang_thai_giao_hang da_tru_ton_kho don_hang_id hoa_don_id');
            if (documents[name].length) hasDependencies = true;
        }
        for (const [name, code, label, terminalStatuses] of DOCUMENT_RULES) {
            const count = documents[name].filter(row => visibleDocument(row) && !terminalStatuses.includes(row.trang_thai)).length;
            addBlocker(code, count, `Kho còn ${count} ${label}.`);
        }

        const orders = documents.DonHang.filter(row => visibleDocument(row) && !['cancelled', 'merged'].includes(row.trang_thai));
        const orderIds = orders.map(row => row._id);
        const orderDetails = orderIds.length ? await rows('CTDonHang', { don_hang_id: { $in: orderIds } }, session,
            'don_hang_id so_luong so_luong_dat so_luong_xac_nhan so_luong_da_giao so_luong_con_thieu trang_thai_giao') : [];
        const orderHasPendingLines = new Set();
        for (const line of orderDetails) {
            const planned = Number(line.so_luong_dat != null ? line.so_luong_dat : line.so_luong || 0);
            const delivered = Number(line.so_luong_da_giao || 0);
            if (Number(line.so_luong_xac_nhan || 0) > delivered || line.trang_thai_giao !== 'giao_du' && Math.max(Number(line.so_luong_con_thieu || 0), planned - delivered) > 0) {
                orderHasPendingLines.add(ref(line.don_hang_id));
            }
        }
        const pendingOrders = orders.filter(row => orderHasPendingLines.has(ref(row._id)) ||
            row.trang_thai_giao_hang !== 'giao_du' && row.trang_thai !== 'completed');
        addBlocker('orders_pending', pendingOrders.length, `Kho còn ${pendingOrders.length} đơn đặt hàng chưa giao hoặc đang giữ hàng.`);

        // paid/partial/unpaid describe payment, not whether inventory has left
        // the warehouse. Completed invoices with receivables are only history.
        const pendingInvoices = documents.HoaDonBanHang.filter(row => visibleDocument(row) &&
            !['cancelled', 'merged', 'completed', 'done', 'failed'].includes(row.trang_thai) && row.da_tru_ton_kho !== true);
        addBlocker('invoices_pending', pendingInvoices.length, `Kho còn ${pendingInvoices.length} hóa đơn chưa hoàn tất xuất kho.`);

        const allocations = documents.PhanBoHang.filter(row => visibleDocument(row) && row.trang_thai !== 'cancelled');
        const allocationIds = allocations.map(row => row._id);
        const allocationLines = allocationIds.length ? await rows('CTPhanBoHang', { phan_bo_hang_id: { $in: allocationIds } }, session,
            'phan_bo_hang_id so_luong so_luong_xuat_thuc_te') : [];
        const pendingAllocationIds = new Set(allocationLines.filter(line => Number(line.so_luong || 0) > Number(line.so_luong_xuat_thuc_te || 0)).map(line => ref(line.phan_bo_hang_id)));
        const pendingAllocations = allocations.filter(row => row.trang_thai !== 'confirmed' ||
            pendingAllocationIds.has(ref(row._id)) && (!row.don_hang_id || pendingOrders.some(order => ref(order._id) === ref(row.don_hang_id))));
        addBlocker('allocations_pending', pendingAllocations.length, `Kho còn ${pendingAllocations.length} phiếu phân bổ đang xử lý hoặc đang giữ hàng.`);

        const links = [
            ['don_hang_id', documents.DonHang], ['hoa_don_id', documents.HoaDonBanHang], ['phieu_tra_hang_id', documents.PhieuTraHang]
        ].filter(([, list]) => list.length).map(([field, list]) => ({ [field]: { $in: list.map(row => row._id) } }));
        const shipments = links.length ? await rows('VanDon', { $or: links }, session,
            '_id trang_thai cod_enabled cod_amount trang_thai_cod chuyen_xe_id') : [];
        if (shipments.length) hasDependencies = true;
        const shipping = shipments.filter(row => !['completed', 'cancelled'].includes(row.trang_thai));
        addBlocker('shipments_pending', shipping.length, `Kho còn ${shipping.length} vận đơn/giao hàng đang xử lý.`);
        const pendingCod = shipments.filter(row => row.trang_thai !== 'cancelled' && row.cod_enabled && Number(row.cod_amount || 0) > 0 &&
            !['khong_cod', 'da_doi_soat'].includes(row.trang_thai_cod));
        addBlocker('shipment_cod_pending', pendingCod.length, `Kho còn ${pendingCod.length} vận đơn chưa hoàn tất thu/đối soát COD.`);

        // Containers currently have store-level inventory, with warehouse
        // attribution only through their source documents. Never assign an
        // unrelated store balance to a warehouse that has never been used.
        const containerSources = [
            ['phieu_nhap', documents.PhieuNhap], ['phieu_tra_hang_nhap', documents.PhieuTraHangNhap],
            ['don_hang', documents.DonHang], ['hoa_don', documents.HoaDonBanHang],
            ['tra_hang_ban', documents.PhieuTraHang], ['xuat_noi_bo', documents.PhieuXuatNoiBo]
        ].filter(([, list]) => list.length).map(([source_type, list]) => ({ source_type, source_id: { $in: list.map(row => row._id) } }));
        const linkedContainers = [];
        for (const name of ['NhapVatChua', 'XuatVatChua']) {
            // NhapVatChua has no direct order/invoice fields. An unknown $or
            // branch would become {} under strictQuery and match every import.
            const containerLinks = name === 'XuatVatChua'
                ? [...containerSources, ...links.filter(link => !link.phieu_tra_hang_id)] : containerSources;
            if (containerLinks.length) {
                linkedContainers.push(...await rows(name, { cua_hang_id: storeId, $or: containerLinks }, session,
                    '_id trang_thai items'));
            }
        }
        if (linkedContainers.length) hasDependencies = true;
        const linkedContainerIds = [...new Set(linkedContainers.filter(row => row.trang_thai !== 'cancelled')
            .flatMap(row => (row.items || []).map(item => ref(item.vat_chua_id))).filter(Boolean))];
        const remainingContainers = linkedContainerIds.length ? (await rows('VatChua',
            { cua_hang_id: storeId, _id: { $in: linkedContainerIds } }, session, '_id ten_vat_chua so_luong_ton'))
            .filter(row => nonzero(row.so_luong_ton)) : [];
        if (remainingContainers.length) {
            const detail = remainingContainers.map(row => `${formatQuantity(row.so_luong_ton)} ${row.ten_vat_chua || 'vật chứa'}`).join('; ');
            const limitation = 'Tồn vật chứa hiện được quản lý theo cửa hàng; chưa có số dư riêng theo kho.';
            limitations.push(limitation);
            addBlocker('container_stock', remainingContainers.length,
                `Cửa hàng còn ${detail} từng phát sinh tại kho. ${limitation}`, {
                    quantities: remainingContainers.map(row => ({ vat_chua_id: row._id, quantity: row.so_luong_ton, product: row.ten_vat_chua }))
                });
        }

        const action = blockers.length ? 'blocked' : hasDependencies ? 'deactivate' : 'delete';
        return {
            warehouse, hasDependencies, blockers, limitations, action, canRemove: !blockers.length,
            message: blockers.length ? blockers.map(row => row.message).join(' ') + ' Không thể xóa/ngừng hoạt động kho.' :
                hasDependencies ? 'Kho đã có lịch sử hoặc dữ liệu liên quan; chỉ có thể ngừng hoạt động.' : 'Kho chưa từng sử dụng; có thể xóa vĩnh viễn.'
        };
    }

    return { inspectWarehouseUsage };
}

let defaultService;
function inspectWarehouseUsage(options) {
    // Lazy loading also allows isolated tests without connecting a real DB.
    if (!defaultService) defaultService = createWarehouseLifecycleService(require('../models/kiot.model'));
    return defaultService.inspectWarehouseUsage(options);
}

module.exports = { inspectWarehouseUsage, createWarehouseLifecycleService, warehouseReferencePaths, REFERENCE_MODELS };
