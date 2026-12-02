const mongoose = require('mongoose');

const ref = value => String(value && value._id || value || '');
const effective = row => row && !row.deleted_at && row.trang_thai_du_lieu !== 'inactive'
    && !['cancelled', 'merged', 'huy', 'inactive'].includes(row.trang_thai);
const formatQuantity = value => Number(value) !== 0 && Math.abs(Number(value)) < 1e-20 ? String(value)
    : Number(value).toLocaleString('vi-VN', { maximumFractionDigits: 20 });
const lifecycleError = (status, code, message) => Object.assign(new Error(message), { status, statusCode: status, code });
const lineRules = [
    ['CTPhieuNhap', 'PhieuNhap', 'phieu_nhap_id', 'purchase_pending', 'phiếu nhập hàng'],
    ['CTPhieuTraHangNhap', 'PhieuTraHangNhap', 'phieu_tra_nhap_id', 'purchase_return_pending', 'phiếu trả hàng nhập'],
    ['CTDonHang', 'DonHang', 'don_hang_id', 'order_pending', 'đơn hàng chưa giao đủ'],
    ['CTHoaDonBanHang', 'HoaDonBanHang', 'hoa_don_id', 'invoice_pending', 'hóa đơn chưa hoàn tất xuất kho'],
    ['CTPhieuTraHang', 'PhieuTraHang', 'phieu_tra_hang_id', 'sale_return_pending', 'phiếu trả/đổi hàng'],
    ['CTPhieuKiemKho', 'PhieuKiemKho', 'phieu_kiem_kho_id', 'stocktake_pending', 'phiếu kiểm kho'],
    ['CTXuatNoiBo', 'PhieuXuatNoiBo', 'phieu_xuat_id', 'internal_issue_pending', 'phiếu xuất nội bộ'],
    ['CTXuatHuy', 'PhieuXuatHuy', 'phieu_xuat_huy_id', 'disposal_pending', 'phiếu xuất hủy'],
    ['CTPhanBoHang', 'PhanBoHang', 'phan_bo_hang_id', 'allocation_pending', 'phiếu phân bổ hàng']
];
const editableFields = new Set(['ma_hang', 'ten_hang', 'nhom_hang_id', 'thuong_hieu_id', 'don_vi_tinh_id',
    'nha_cung_cap_id', 'mo_ta', 'ghi_chu_dat_hang', 'gia_von', 'gia_nhap_cuoi', 'loai_gia',
    'gia_co_dinh', 'ban_truc_tiep', 'quan_ly_theo_lo', 'han_su_dung_mac_dinh_so_ngay', 'anh_san_pham', 'trang_thai']);

// Inspect the compiled schemas, including document arrays and arrays of refs.
// A legacy hang_hoa_id without ref metadata must still protect its product.
function schemaReferences(schema, prefix = '') {
    const paths = [];
    if (!schema || typeof schema.eachPath !== 'function') return paths;
    schema.eachPath((name, type) => {
        const target = type.options && type.options.ref || type.caster && type.caster.options && type.caster.options.ref
            || type.$embeddedSchemaType && type.$embeddedSchemaType.options && type.$embeddedSchemaType.options.ref;
        if (typeof target === 'string' || name.split('.').pop() === 'hang_hoa_id') {
            paths.push({ path: prefix + name, target: target || 'HangHoa', leaf: name.split('.').pop() });
        }
        if (type.schema) paths.push(...schemaReferences(type.schema, prefix + name + '.'));
    });
    return paths;
}

function orderLineRemaining(line) {
    const planned = Number(line.so_luong_dat == null ? line.so_luong || 0 : line.so_luong_dat);
    const delivered = Number(line.so_luong_da_giao || 0);
    const confirmed = Number(line.so_luong_xac_nhan || 0);
    const remaining = Number(line.so_luong_con_thieu == null ? planned - delivered : line.so_luong_con_thieu);
    // The reservation service uses con_thieu; also retain confirmed but not
    // delivered quantities and incomplete legacy lines with stale zero counters.
    return Math.max(remaining, planned - delivered, confirmed - delivered, 0);
}

function createProductLifecycleService(models, suppliedAdapters = {}) {
    const adapters = {
        lockProductForWrite: options => require('./productWriteGuard.service').lockProductForWrite(options),
        lockStoreForWrite: (...args) => require('./warehouseWriteGuard.service').lockStoreForWrite(...args),
        lockSupplierForWrite: options => require('./supplierWriteGuard.service').lockSupplierForWrite(options),
        async readLegacyProductAttributes(productId, { session } = {}) {
            // Earlier attribute handlers still import HangHoaThuocTinh, although
            // its schema is absent. Probe only its conventional old collections;
            // native find does not register models, create or rewrite data.
            const db = models.HangHoa.db && models.HangHoa.db.db;
            if (!db) return [];
            const rows = [];
            for (const name of ['hang_hoa_thuoc_tinh', 'hanghoathuoctinhs']) {
                const found = await db.collection(name).find({ hang_hoa_id: { $in: [new mongoose.Types.ObjectId(ref(productId)), ref(productId)] } }, session ? { session } : {}).toArray();
                rows.push(...found.map(row => ({ ...row, legacyCollection: name })));
            }
            return rows;
        },
        ...suppliedAdapters
    };
    const entries = Object.entries(models).filter(([name, Model]) => name !== 'HangHoa' && Model && Model.schema && typeof Model.find === 'function');
    const references = new Map(entries.map(([name, Model]) => [name, schemaReferences(Model.schema)]));
    const accessFilter = (productId, storeId) => ({ _id: productId, $or: [{ cua_hang_id: storeId }, { cua_hang_id: null }] });
    function validateIds(productId, storeId) {
        if (!mongoose.isObjectIdOrHexString(productId)) throw lifecycleError(400, 'product_invalid', 'Hàng hóa không hợp lệ.');
        if (!mongoose.isObjectIdOrHexString(storeId)) throw lifecycleError(403, 'product_forbidden', 'Chưa chọn cửa hàng làm việc hợp lệ.');
    }
    async function read(name, filter, session) {
        if (!models[name]) return [];
        let query = models[name].find(filter);
        if (session) query = query.session(session);
        return query.lean();
    }
    async function inspectProductUsage({ productId, storeId, session } = {}) {
        validateIds(productId, storeId);
        let query = models.HangHoa.findOne(accessFilter(productId, storeId));
        if (session) query = query.session(session);
        const product = await query.lean();
        if (!product) throw lifecycleError(404, 'product_not_found', 'Không tìm thấy hàng hóa trong phạm vi cửa hàng hiện tại.');
        const data = {}, reasons = [], pendingDocuments = {};
        function merge(name, rows) {
            const unique = new Map((data[name] || []).map(row => [ref(row._id), row]));
            for (const row of rows) unique.set(ref(row._id), row);
            data[name] = [...unique.values()];
        }
        // Scope authorizes access to the product, never restricts its usage.
        // Old shared products and stray foreign-store references are included.
        for (const [name] of entries) {
            const clauses = references.get(name).filter(path => path.target === 'HangHoa').map(path => ({ [path.path]: productId }));
            if (clauses.length) merge(name, await read(name, { $or: clauses }, session));
        }
        const legacyAttributes = await adapters.readLegacyProductAttributes(productId, { session });
        for (const name of new Set(legacyAttributes.map(row => row.legacyCollection || 'LegacyHangHoaThuocTinh'))) {
            merge(name, legacyAttributes.filter(row => (row.legacyCollection || 'LegacyHangHoaThuocTinh') === name));
        }
        // A historical row may retain only its lot/source line reference. Follow
        // those links without loading unrelated products in the same document.
        const detailModels = new Set(lineRules.map(rule => rule[0]));
        for (let pass = 0; pass < 3; pass++) {
            let changed = false;
            for (const [name] of entries) {
                const clauses = references.get(name).filter(path => (path.target === 'LoHang' || detailModels.has(path.target)) && data[path.target] && data[path.target].length)
                    .map(path => ({ [path.path]: { $in: data[path.target].map(row => row._id) } }));
                if (clauses.length) {
                    const before = (data[name] || []).length;
                    merge(name, await read(name, { $or: clauses }, session));
                    changed = changed || (data[name] || []).length !== before;
                }
            }
            if (!changed) break;
        }
        for (const [detail, header, field] of lineRules) {
            const ids = (data[detail] || []).map(row => row[field]).filter(Boolean);
            if (ids.length) merge(header, await read(header, { _id: { $in: ids } }, session));
        }
        const linkedOrders = [...(data.HoaDonBanHang || []), ...(data.PhanBoHang || [])].map(row => row.don_hang_id).filter(Boolean);
        if (linkedOrders.length) merge('DonHang', await read('DonHang', { _id: { $in: linkedOrders } }, session));
        // Group wrappers retain links but are not draft inventory documents.
        for (const [name, source, fields] of [
            ['PhieuNhapTongHop', 'PhieuNhap', ['phieu_nguon_ids']],
            ['GopPhieuNhap', 'PhieuNhap', ['phieu_nhan_id', 'phieu_nguon_ids']],
            ['PhieuTraHangTongHop', 'PhieuTraHangNhap', ['phieu_tra_nguon_ids']]
        ]) {
            const ids = (data[source] || []).map(row => row._id);
            if (ids.length) merge(name, await read(name, { $or: fields.map(field => ({ [field]: { $in: ids } })) }, session));
        }
        const returnGroups = (data.PhieuTraHangNhap || []).map(row => row.phieu_tra_tong_hop_id).filter(Boolean);
        if (returnGroups.length) merge('PhieuTraHangTongHop', await read('PhieuTraHangTongHop', { _id: { $in: returnGroups } }, session));
        const deliveryClauses = [['DonHang', 'don_hang_id'], ['HoaDonBanHang', 'hoa_don_id'], ['PhieuTraHang', 'phieu_tra_hang_id']]
            .filter(([name]) => (data[name] || []).length).map(([name, field]) => ({ [field]: { $in: data[name].map(row => row._id) } }));
        if (deliveryClauses.length) merge('VanDon', await read('VanDon', { $or: deliveryClauses }, session));
        const warehouseIds = [...new Set(Object.values(data).flat().map(row => ref(row.kho_id)).filter(Boolean))];
        const warehouses = warehouseIds.length ? await read('Kho', { _id: { $in: warehouseIds } }, session) : [];
        const warehouseMap = new Map(warehouses.map(row => [ref(row._id), row]));
        const relatedStoreIds = [...new Set([...Object.values(data).flat(), ...warehouses].map(row => ref(row.cua_hang_id)).filter(Boolean))];
        const stores = relatedStoreIds.length ? await read('CuaHang', { _id: { $in: relatedStoreIds } }, session) : [];
        const storeMap = new Map(stores.map(row => [ref(row._id), row.ten_cua_hang || row.ma_cua_hang || ref(row._id)]));
        const where = row => {
            const warehouse = warehouseMap.get(ref(row.kho_id));
            const owner = ref(row.cua_hang_id) || ref(warehouse && warehouse.cua_hang_id);
            return [warehouse && (warehouse.ten_kho || warehouse.ma_kho), owner && (storeMap.get(owner) || 'cửa hàng ' + owner)].filter(Boolean).join(', ');
        };
        const codeOf = row => row.ma_phieu_nhap || row.ma_phieu_tra_nhap || row.ma_don_hang || row.ma_hoa_don || row.ma_phieu_tra_hang
            || row.ma_phieu_kiem || row.ma_phieu_xuat || row.ma_phieu || row.ma_phan_bo || ref(row._id);
        function addDocuments(code, rows, label) {
            const unique = [...new Map(rows.map(row => [ref(row._id), row])).values()];
            if (!unique.length) return;
            pendingDocuments[code] = unique.map(row => ({ id: ref(row._id), code: codeOf(row), storeId: ref(row.cua_hang_id), warehouseId: ref(row.kho_id) }));
            reasons.push({ code, count: unique.length, storeIds: [...new Set(unique.map(row => ref(row.cua_hang_id)).filter(Boolean))],
                message: `Còn ${unique.length} ${label} đang xử lý: ` + unique.map(row => codeOf(row) + (where(row) ? ` (${where(row)})` : '')).join('; ') + '.' });
        }

        const inventory = { totalQuantity: 0, positiveQuantity: 0, reservedQuantity: 0, warehouseCount: 0, byWarehouse: [], layers: {}, anomalies: [] };
        const layers = [['TonKho', 'so_luong', 'total'], ['TonKhoLo', 'so_luong', 'lots'],
            ['TonKhoLoQuyCach', 'so_luong', 'specifications'], ['LoHang', 'so_luong_con_lai', 'lotBalances']];
        const stockGroups = new Map();
        for (const [name, field, key] of layers) {
            const rows = data[name] || [];
            inventory.layers[key] = { count: rows.length, quantity: 0, positiveQuantity: 0 };
            for (const row of rows) {
                const amount = row[field] == null ? NaN : Number(row[field]);
                const warehouseId = ref(row.kho_id) || 'unknown';
                if (!stockGroups.has(warehouseId)) stockGroups.set(warehouseId, { warehouseId, rows: {} });
                const group = stockGroups.get(warehouseId);
                if (!group.rows[key]) group.rows[key] = [];
                group.rows[key].push({ ...row, quantity: amount });
                if (!Number.isFinite(amount) || amount < 0) inventory.anomalies.push({ model: name, id: ref(row._id), warehouseId,
                    type: Number.isFinite(amount) ? 'negative' : 'nonfinite', quantity: Number.isFinite(amount) ? amount : null });
                if (Number.isFinite(amount)) {
                    inventory.layers[key].quantity += amount;
                    inventory.layers[key].positiveQuantity += Math.max(0, amount);
                }
                if (!row.kho_id) inventory.anomalies.push({ model: name, id: ref(row._id), type: 'warehouse_missing' });
                const warehouse = warehouseMap.get(warehouseId);
                if (!warehouse || row.cua_hang_id && warehouse.cua_hang_id && ref(row.cua_hang_id) !== ref(warehouse.cua_hang_id)) {
                    inventory.anomalies.push({ model: name, id: ref(row._id), warehouseId, type: warehouse ? 'store_mismatch' : 'warehouse_unresolved' });
                }
                if (row.lo_hang_id) {
                    const lot = (data.LoHang || []).find(candidate => ref(candidate._id) === ref(row.lo_hang_id));
                    if (!lot || ref(lot.kho_id) !== warehouseId || ref(lot.hang_hoa_id) !== ref(productId)) {
                        inventory.anomalies.push({ model: name, id: ref(row._id), warehouseId, type: 'lot_unresolved' });
                    }
                }
            }
        }
        for (const group of stockGroups.values()) {
            const sum = key => (group.rows[key] || []).reduce((total, row) => total + (Number.isFinite(row.quantity) ? row.quantity : 0), 0);
            const positive = key => (group.rows[key] || []).reduce((total, row) => total + (Number.isFinite(row.quantity) ? Math.max(0, row.quantity) : 0), 0);
            const totals = Object.fromEntries(layers.map(([, , key]) => [key, sum(key)]));
            const mismatch = (type, actual, expected, lotId) => {
                if (actual !== expected) inventory.anomalies.push({ type, warehouseId: group.warehouseId, lotId, actual, expected });
            };
            if ((group.rows.lots || []).length) mismatch('total_lots_mismatch', totals.lots, totals.total);
            if ((group.rows.lotBalances || []).length && ((group.rows.lots || []).length || product.quan_ly_theo_lo)) mismatch('lot_balance_mismatch', totals.lotBalances, totals.lots);
            const specificationScopes = new Map();
            for (const row of group.rows.specifications || []) {
                const key = ref(row.lo_hang_id);
                if (!specificationScopes.has(key)) specificationScopes.set(key, []);
                specificationScopes.get(key).push(row);
            }
            for (const [lotId, rows] of specificationScopes) {
                const expected = lotId ? (group.rows.lots || []).filter(row => ref(row.lo_hang_id) === lotId).reduce((total, row) => total + row.quantity, 0) : totals.total;
                mismatch('specification_mismatch', rows.reduce((total, row) => total + row.quantity, 0), expected, lotId);
                const names = rows.map(row => String(row.ten_quy_cach || row.ten_thuoc_tinh || 'Chưa phân loại').trim());
                if (new Set(names).size !== names.length) inventory.anomalies.push({ type: 'duplicate_specification', warehouseId: group.warehouseId, lotId });
            }
            const quantity = ['total', 'lots', 'specifications', 'lotBalances'].find(key => (group.rows[key] || []).length);
            const positiveQuantity = Math.max(...layers.map(([, , key]) => positive(key)));
            const warehouse = warehouseMap.get(group.warehouseId);
            const row = { warehouseId: group.warehouseId, storeId: ref(warehouse && warehouse.cua_hang_id),
                warehouseName: warehouse && (warehouse.ten_kho || warehouse.ma_kho) || group.warehouseId,
                quantity: totals[quantity] || 0, positiveQuantity, layers: totals };
            inventory.byWarehouse.push(row);
            inventory.totalQuantity += row.quantity;
            inventory.positiveQuantity += positiveQuantity;
        }
        inventory.warehouseCount = inventory.byWarehouse.filter(row => row.positiveQuantity > 0).length;
        if (inventory.positiveQuantity > 0) reasons.push({ code: 'inventory_remaining', count: inventory.warehouseCount,
            quantity: inventory.positiveQuantity, message: `Hàng hóa còn ${formatQuantity(inventory.positiveQuantity)} tại ${inventory.warehouseCount} kho: `
                + inventory.byWarehouse.filter(row => row.positiveQuantity > 0).map(row => `${row.warehouseName} (${formatQuantity(row.positiveQuantity)})`).join('; ') + '.' });
        if (inventory.anomalies.length) reasons.push({ code: 'inventory_inconsistent', count: inventory.anomalies.length,
            message: 'Dữ liệu tồn kho âm, không hợp lệ hoặc không khớp giữa tồn tổng, lô và quy cách. Cần kiểm tra, đối soát tồn kho trước khi ngừng kinh doanh.' });

        const headerMap = name => new Map((data[name] || []).map(row => [ref(row._id), row]));
        const orders = headerMap('DonHang');
        for (const [detail, header, field, code, label] of lineRules) {
            const headers = headerMap(header), pending = [], orphans = [];
            for (const line of data[detail] || []) {
                const parent = headers.get(ref(line[field]));
                if (!parent) { orphans.push(line); continue; }
                if (!effective(parent)) continue;
                let isPending;
                if (header === 'DonHang') {
                    const remaining = orderLineRemaining(line);
                    isPending = !Number.isFinite(remaining) || Number(line.so_luong_xac_nhan || 0) > Number(line.so_luong_da_giao || 0)
                        || parent.trang_thai_giao_hang !== 'giao_du' && line.trang_thai_giao !== 'giao_du'
                        && (remaining > 0 || parent.trang_thai !== 'completed');
                    if (isPending && Number.isFinite(remaining)) inventory.reservedQuantity += remaining;
                } else if (header === 'HoaDonBanHang') {
                    // Payment status does not indicate stock fulfillment. Direct
                    // invoices reserve goods until da_tru_ton_kho, even if paid.
                    isPending = parent.da_tru_ton_kho !== true && !['merged', 'failed'].includes(parent.trang_thai);
                    if (parent.don_hang_id) {
                        const order = orders.get(ref(parent.don_hang_id));
                        isPending = isPending && (!order || order.trang_thai_giao_hang !== 'giao_du');
                    }
                    if (isPending && !parent.don_hang_id && Number.isFinite(Number(line.so_luong))) inventory.reservedQuantity += Math.max(0, Number(line.so_luong));
                } else if (header === 'PhanBoHang') {
                    const reserved = Number(line.so_luong || 0), issued = Number(line.so_luong_xuat_thuc_te || 0);
                    const order = orders.get(ref(parent.don_hang_id));
                    isPending = !Number.isFinite(reserved) || !Number.isFinite(issued) || reserved < 0 || issued < 0
                        || parent.trang_thai !== 'confirmed' || reserved > issued && (!order || effective(order)
                            && order.trang_thai !== 'completed' && order.trang_thai_giao_hang !== 'giao_du');
                } else isPending = parent.trang_thai !== 'completed';
                if (isPending) pending.push(parent);
            }
            addDocuments(code, pending, label);
            if (orphans.length) addDocuments('unresolved_' + detail, orphans, 'dòng chứng từ thiếu phiếu nguồn cần kiểm tra');
        }
        // Active delivery/return pickup is still a goods obligation, including a
        // shipment whose source header has already reached completed.
        const selectedReturns = new Set((data.PhieuTraHang || []).map(row => ref(row._id)));
        const selectedPickups = new Set((data.CTPhieuTraHang || []).filter(row => row.loai_dong !== 'hang_doi').map(row => ref(row.phieu_tra_hang_id)));
        addDocuments('delivery_pending', (data.VanDon || []).filter(row => effective(row) && !['completed', 'failed'].includes(row.trang_thai)
            // Pickup/exchange contents come from return lines. Its original
            // invoice/order may contain other products that are not on the trip.
            && (row.loai_van_don === 'lay_hang_tra' ? selectedPickups.has(ref(row.phieu_tra_hang_id))
                : row.loai_van_don !== 'doi_hang' || selectedReturns.has(ref(row.phieu_tra_hang_id)))), 'vận đơn chưa hoàn tất');
        const dependencies = Object.fromEntries(Object.entries(data).filter(([, rows]) => rows.length).map(([name, rows]) => [name, rows.length]));
        const hasDependencies = Object.keys(dependencies).length > 0;
        const action = reasons.length ? 'blocked' : hasDependencies ? 'deactivate' : 'delete';
        return { productId: ref(productId), product, action, canDelete: action === 'delete', canDeactivate: !reasons.length, canRemove: !reasons.length,
            reasons, blockers: reasons, inventory, pendingDocuments, dependencies, hasDependencies, relatedStoreIds, shared: !product.cua_hang_id,
            limitations: legacyAttributes.length ? ['Giữ liên kết thuộc tính cũ tìm thấy trong collection tương thích; không tự sửa hoặc xóa dữ liệu thuộc tính.'] : [],
            message: reasons.length ? reasons.map(row => row.message).join(' ') + ' Không thể xóa/ngừng kinh doanh hàng hóa.'
                : hasDependencies ? 'Hàng hóa đã có dữ liệu liên quan; chỉ có thể ngừng kinh doanh và giữ nguyên toàn bộ lịch sử.'
                    : 'Hàng hóa chưa từng sử dụng; có thể xóa vĩnh viễn.' };
    }

    async function mutateProduct({ productId, storeId, operation = 'remove', payload = {}, beforeUpdate, afterUpdate, applyUpdate } = {}) {
        validateIds(productId, storeId);
        if (!['remove', 'update'].includes(operation)) throw lifecycleError(400, 'product_invalid', 'Thao tác hàng hóa không hợp lệ.');
        const changes = Object.fromEntries(Object.entries(payload).filter(([key]) => editableFields.has(key)));
        if (Object.hasOwn(changes, 'trang_thai') && !['active', 'inactive'].includes(changes.trang_thai)) throw lifecycleError(400, 'product_invalid', 'Trạng thái hàng hóa không hợp lệ.');
        try {
            return await models.HangHoa.db.transaction(async session => {
                await adapters.lockStoreForWrite(storeId, session, models.HangHoa.db, operation === 'update' && changes.trang_thai === 'active');
                if (operation === 'update' && changes.nha_cung_cap_id) await adapters.lockSupplierForWrite({ supplierId: changes.nha_cung_cap_id,
                    storeId, session, connection: models.HangHoa.db, requireActive: false, lockStore: false });
                const previousProduct = await adapters.lockProductForWrite({ productId, storeId, session, connection: models.HangHoa.db, requireActive: false, lockStore: false });
                if (!previousProduct) throw lifecycleError(404, 'product_not_found', 'Không tìm thấy hàng hóa trong phạm vi cửa hàng hiện tại.');
                const isDeactivation = operation === 'remove' || changes.trang_thai === 'inactive' && previousProduct.trang_thai !== 'inactive';
                let usage;
                if (isDeactivation) {
                    usage = await inspectProductUsage({ productId, storeId, session });
                    if (!usage.canDeactivate) throw Object.assign(lifecycleError(409, 'product_blocked', usage.message), { reasons: usage.reasons, blockers: usage.reasons, inventory: usage.inventory, pendingDocuments: usage.pendingDocuments });
                }
                if (operation === 'remove' && usage.canDelete) {
                    const result = await models.HangHoa.deleteOne(accessFilter(productId, storeId), { session });
                    if (result.deletedCount !== 1) throw lifecycleError(409, 'product_conflict', 'Hàng hóa đã thay đổi. Vui lòng tải lại.');
                    return { ...usage, action: 'delete', data: null, previousProduct, productId: ref(productId), productName: previousProduct.ten_hang || '',
                        name: previousProduct.ten_hang || '', productCode: previousProduct.ma_hang || '', code: 'product_deleted', message: `Đã xóa hàng hóa ${previousProduct.ma_hang || previousProduct.ten_hang || ''} chưa từng sử dụng.` };
                }
                const update = operation === 'remove' ? { trang_thai: 'inactive' } : { ...changes };
                if (isDeactivation && previousProduct.trang_thai !== 'inactive') update.ngung_kinh_doanh_at = new Date();
                if (update.trang_thai === 'active') update.ngung_kinh_doanh_at = null;
                if (beforeUpdate) await beforeUpdate({ product: previousProduct, payload: update, session });
                const data = await models.HangHoa.findOneAndUpdate(accessFilter(productId, storeId), { $set: update }, { session, returnDocument: 'after', runValidators: true });
                if (!data) throw lifecycleError(409, 'product_conflict', 'Hàng hóa đã thay đổi. Vui lòng tải lại.');
                const updateCallback = afterUpdate || applyUpdate;
                if (updateCallback) await updateCallback({ product: previousProduct, previousProduct, updatedProduct: data, data, payload: update, session });
                return { ...usage, action: isDeactivation ? 'deactivate' : 'update', data, previousProduct, productId: ref(productId),
                    productName: data.ten_hang || '', name: data.ten_hang || '', productCode: data.ma_hang || '', code: isDeactivation ? 'product_deactivated' : 'product_updated',
                    message: isDeactivation ? `Hàng hóa ${data.ma_hang || data.ten_hang || ''} đã chuyển sang Ngừng kinh doanh. Toàn bộ chứng từ và lịch sử được giữ nguyên.` : 'Đã cập nhật hàng hóa.' };
            }, { readConcern: { level: 'snapshot' }, writeConcern: { w: 'majority' } });
        } catch (error) {
            if ([20, 303].includes(error.code) || /Transaction numbers are only allowed|does not support transactions/i.test(error.message || '')) {
                throw lifecycleError(503, 'product_transaction_required', 'MongoDB cần hỗ trợ transaction (replica set) để thay đổi hàng hóa an toàn.');
            }
            throw error;
        }
    }
    return { inspectProductUsage, mutateProduct };
}

let defaultService;
function getDefaultService() {
    if (!defaultService) {
        const { HangHoa } = require('../models/kiot.model');
        defaultService = createProductLifecycleService(HangHoa.db.models);
    }
    return defaultService;
}
module.exports = { createProductLifecycleService, schemaReferences,
    inspectProductUsage: options => getDefaultService().inspectProductUsage(options),
    mutateProduct: options => getDefaultService().mutateProduct(options) };
