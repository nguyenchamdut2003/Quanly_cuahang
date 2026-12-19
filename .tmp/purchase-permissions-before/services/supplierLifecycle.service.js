const mongoose = require('mongoose');

const ownerFields = new Set([
    'phieu_nhap_id', 'phieu_nhap_tong_hop_id', 'phieu_nhan_id', 'phieu_nguon_ids',
    'phieu_tra_nhap_id', 'phieu_tra_hang_nhap_id', 'phieu_tra_tong_hop_id',
    'nhap_vat_chua_id', 'xuat_vat_chua_id', 'phieu_thu_chi_id', 'phieu_thanh_toan_id',
    'phieu_tam_ung_id', 'phieu_xuat_id'
]);
const sourceModels = { phieu_nhap: 'PhieuNhap', phieu_tra_hang_nhap: 'PhieuTraHangNhap', xuat_noi_bo: 'PhieuXuatNoiBo' };
const editableFields = new Set(['ma_ncc', 'ten_ncc', 'sdt', 'email', 'ten_cong_ty', 'ma_so_thue', 'ghi_chu', 'trang_thai']);
const ref = value => String(value && value._id || value || '');
const effective = row => row && !row.deleted_at && row.trang_thai_du_lieu !== 'inactive'
    && !['cancelled', 'merged', 'huy', 'inactive'].includes(row.trang_thai);
const nonzero = value => value != null && Number(value) !== 0;
const formatMoney = value => Number(value).toLocaleString('vi-VN') + 'đ';
function lifecycleError(status, code, message) { return Object.assign(new Error(message), { status, statusCode: status, code }); }

function schemaReferences(schema, prefix = '') {
    const paths = [];
    if (!schema || typeof schema.eachPath !== 'function') return paths;
    schema.eachPath((name, type) => {
        const target = type.options && type.options.ref || type.caster && type.caster.options && type.caster.options.ref
            || type.$embeddedSchemaType && type.$embeddedSchemaType.options && type.$embeddedSchemaType.options.ref;
        if (typeof target === 'string') paths.push({ path: prefix + name, target, leaf: name });
        if (type.schema) paths.push(...schemaReferences(type.schema, prefix + name + '.'));
    });
    return paths;
}

function createSupplierLifecycleService(models, suppliedFinance = {}) {
    const finance = {
        loadPurchaseSourceBalances: (...args) => require('./purchaseGroupQuery.service').loadPurchaseSourceBalances(...args),
        remainingSupplierReturn: row => require('./purchaseReturnGroupList.service').remaining(row),
        loadContainerPaymentTotals: (...args) => require('./vatChuaPaymentTotals.service').loadNhapVatChuaPaymentTotals(...args),
        loadContainerReturnTotals: (...args) => require('./vatChuaPaymentTotals.service').loadNhapVatChuaReturnTotals(...args),
        aggregateSupplierPurchaseTotals: (...args) => require('../controllers/nhacungcapcontroller/helpers/metrics.helper').aggregateSupplierPurchaseTotals(...args),
        lockSupplierForWrite: options => require('./supplierWriteGuard.service').lockSupplierForWrite(options),
        ...suppliedFinance
    };
    const entries = Object.entries(models).filter(([name, Model]) => name !== 'NhaCungCap' && Model && Model.schema && typeof Model.find === 'function'
        && !(name === 'DiaChiDoiTuong' && models.DiaChiNcc));
    const refs = new Map(entries.map(([name, Model]) => [name, schemaReferences(Model.schema)]));
    async function read(name, filter, session) {
        if (!models[name]) return [];
        let query = models[name].find(filter);
        if (session) query = query.session(session);
        return query.lean();
    }
    function accessFilter(supplierId, storeId) {
        return { _id: supplierId, $or: [{ cua_hang_id: storeId }, { cua_hang_id: null }] };
    }
    function validateIds(supplierId, storeId) {
        if (!mongoose.isObjectIdOrHexString(supplierId)) throw lifecycleError(400, 'supplier_invalid', 'Nhà cung cấp không hợp lệ.');
        if (!mongoose.isObjectIdOrHexString(storeId)) throw lifecycleError(403, 'supplier_forbidden', 'Chưa chọn cửa hàng làm việc hợp lệ.');
    }

    async function inspectSupplierUsage({ supplierId, storeId, session } = {}) {
        validateIds(supplierId, storeId);
        let supplierQuery = models.NhaCungCap.findOne(accessFilter(supplierId, storeId));
        if (session) supplierQuery = supplierQuery.session(session);
        const supplier = await supplierQuery.lean();
        if (!supplier) throw lifecycleError(404, 'supplier_not_found', 'Không tìm thấy nhà cung cấp trong phạm vi cửa hàng hiện tại.');
        const data = {}, reasons = [], limitations = [];
        function merge(name, rows) {
            const old = data[name] || [];
            const unique = new Map(old.map(row => [ref(row._id), row]));
            for (const row of rows) unique.set(ref(row._id), row);
            data[name] = [...unique.values()];
            return unique.size !== old.length;
        }
        const names = [...new Set([supplier.ten_ncc, supplier.ten_cong_ty, supplier.ma_ncc].map(value => String(value || '').trim()).filter(Boolean))];
        const timestamp = value => {
            if (!value) return null;
            const time = new Date(value).getTime();
            return Number.isFinite(time) ? time : null;
        };
        const supplierCreated = timestamp(supplier.created_at);
        const mayPostdateSupplier = row => {
            const issueCreated = timestamp(row.created_at);
            return supplierCreated == null || issueCreated == null || issueCreated >= supplierCreated;
        };

        // A null store means a globally shared supplier. Even private suppliers
        // are inspected across all existing references; never limit obligations
        // to the selected store or infer usage from the supplier's owner alone.
        for (const [name, Model] of entries) {
            const clauses = refs.get(name).filter(path => path.target === 'NhaCungCap').map(path => ({ [path.path]: supplierId }));
            if (['NhapVatChua', 'XuatVatChua'].includes(name)) clauses.push({ doi_tuong_type: 'nha_cung_cap', doi_tuong_id: supplierId });
            if (name === 'PhieuXuatNoiBo' && names.length) clauses.push({ loai_nguoi_nhan: 'nha_cung_cap', nguoi_nhan: { $in: names },
                ...(supplier.cua_hang_id ? { cua_hang_id: supplier.cua_hang_id } : {}) });
            if (clauses.length) {
                const rows = await read(name, clauses.length === 1 ? clauses[0] : { $or: clauses }, session);
                merge(name, name === 'PhieuXuatNoiBo' ? rows.filter(mayPostdateSupplier) : rows);
            }
        }
        // Internal issues currently persist a supplier-recipient label rather
        // than an ID. A rename can leave a historical label with no resolvable
        // supplier. Keep that uncertainty explicit instead of inventing a link.
        // A voucher demonstrably older than this supplier cannot establish its
        // usage, so an accidentally created new supplier remains deletable.
        const recipientScope = { loai_nguoi_nhan: 'nha_cung_cap' };
        if (supplier.cua_hang_id) recipientScope.cua_hang_id = supplier.cua_hang_id;
        const recipientRows = await read('PhieuXuatNoiBo', recipientScope, session);
        const identityScope = supplier.cua_hang_id
            ? { $or: [{ cua_hang_id: supplier.cua_hang_id }, { cua_hang_id: null }] } : {};
        const currentSuppliers = recipientRows.length ? await read('NhaCungCap', identityScope, session) : [];
        const unresolvedRecipients = recipientRows.filter(row => {
            if (!mayPostdateSupplier(row)) return false;
            const label = String(row.nguoi_nhan || '').trim();
            return !currentSuppliers.some(candidate => (!candidate.cua_hang_id || ref(candidate.cua_hang_id) === ref(row.cua_hang_id))
                && [candidate.ten_ncc, candidate.ten_cong_ty, candidate.ma_ncc].some(value => value && String(value).trim() === label));
        });
        // Follow document ownership and allocation links, not catalog/creator
        // links. Inventory of goods bought from this supplier does not block
        // deactivation and must remain usable after the supplier is inactive.
        for (let pass = 0; pass < 4; pass++) {
            let changed = false;
            const groupSources = [...(data.PhieuNhapTongHop || []), ...(data.GopPhieuNhap || [])]
                .flatMap(row => [...(row.phieu_nguon_ids || []), ...(row.phieu_nhan_id ? [row.phieu_nhan_id] : [])]);
            if (groupSources.length) changed = merge('PhieuNhap', await read('PhieuNhap', { _id: { $in: groupSources } }, session)) || changed;
            for (const [name, Model] of entries) {
                const clauses = refs.get(name).filter(path => ownerFields.has(path.leaf) && data[path.target] && data[path.target].length)
                    .map(path => ({ [path.path]: { $in: data[path.target].map(row => row._id) } }));
                if (['NhapVatChua', 'XuatVatChua'].includes(name)) {
                    for (const [type, model] of Object.entries(sourceModels)) if (data[model] && data[model].length) {
                        clauses.push({ source_type: type, source_id: { $in: data[model].map(row => row._id) } });
                    }
                    if (name === 'XuatVatChua' && data.NhapVatChua && data.NhapVatChua.length) {
                        clauses.push({ source_type: 'manual', source_id: { $in: data.NhapVatChua.map(row => row._id) } });
                    }
                }
                if (name === 'PhieuThuChi') {
                    const sourceCodes = ['PhieuNhap', 'PhieuTraHangNhap', 'NhapVatChua', 'XuatVatChua', 'PhieuTamUng']
                        .flatMap(model => (data[model] || []).map(row => ({ code: row.ma_phieu_nhap || row.ma_phieu_tra_nhap || row.ma_nhap_vat_chua || row.ma_xuat_vat_chua || row.ma_phieu, store: row.cua_hang_id })))
                        .filter(row => row.code && row.store);
                    for (const row of sourceCodes) clauses.push({ cua_hang_id: row.store, ma_chung_tu_goc: row.code });
                }
                if (clauses.length) changed = merge(name, await read(name, { $or: clauses }, session)) || changed;
            }
            if (!changed) break;
        }
        const relatedStoreIds = [...new Set([...Object.values(data).flat(), ...unresolvedRecipients].map(row => ref(row.cua_hang_id)).filter(Boolean))];
        const stores = relatedStoreIds.length ? await read('CuaHang', { _id: { $in: relatedStoreIds } }, session) : [];
        const storeMap = new Map(stores.map(row => [ref(row._id), row.ten_cua_hang || row.ma_cua_hang || ref(row._id)]));
        const where = row => row && row.cua_hang_id ? ` tại ${storeMap.get(ref(row.cua_hang_id)) || ('cửa hàng ' + ref(row.cua_hang_id))}` : '';
        function add(code, rows, label, value) {
            if (!rows.length) return;
            reasons.push({ code, count: rows.length,
                message: label + ': ' + rows.map(row => `${row.ma_phieu_nhap || row.ma_phieu_tra_nhap || row.ma_nhap_vat_chua || row.ma_xuat_vat_chua || row.ma_phieu || row.ma_phieu_tong_hop || row.ma_phieu_tra_tong_hop || ref(row._id)}${where(row)}${value ? ' (' + formatMoney(value(row)) + ')' : ''}`).join('; ') + '.',
                storeIds: [...new Set(rows.map(row => ref(row.cua_hang_id)).filter(Boolean))] });
        }
        if (nonzero(supplier.tong_no)) reasons.push({ code: 'supplier_debt', count: 1, amount: Number(supplier.tong_no), message: 'Nhà cung cấp còn số dư công nợ ' + formatMoney(supplier.tong_no) + '. Cần hoàn tất hoặc đối soát trước khi ngừng hoạt động.' });
        // The UI's canonical per-store total includes legacy standalone ledger
        // adjustments that need not be reflected in supplier.tong_no or PN.
        // Reuse its source/container/payment exclusions and never net stores.
        for (const owner of relatedStoreIds) {
            const totals = await finance.aggregateSupplierPurchaseTotals(owner, [supplierId], { session, includeSignedBalance: true });
            const balance = totals[ref(supplierId)];
            if (!balance) continue;
            if (Number(balance.tong_no || 0) > 0) reasons.push({ code: 'supplier_store_ledger_debt', count: 1,
                storeIds: [owner], amount: Number(balance.tong_no),
                message: `Còn ${formatMoney(balance.tong_no)} công nợ theo sổ tại ${storeMap.get(owner) || ('cửa hàng ' + owner)}.` });
            if (Number(balance.signed_standalone_debt || 0) < 0) {
                reasons.push({ code: 'supplier_store_ledger_credit', count: 1, storeIds: [owner], amount: Number(balance.signed_standalone_debt),
                    message: `Còn số dư điều chỉnh độc lập theo sổ ${formatMoney(balance.signed_standalone_debt)} tại ${storeMap.get(owner) || ('cửa hàng ' + owner)}; cần đối soát khoản cấn trừ/hoàn tiền trước khi ngừng hoạt động.` });
                if (!limitations.includes('Số dư âm theo sổ chưa có trường xác nhận tất toán riêng; không tự bù trừ nghĩa vụ giữa các cửa hàng.')) limitations.push('Số dư âm theo sổ chưa có trường xác nhận tất toán riêng; không tự bù trừ nghĩa vụ giữa các cửa hàng.');
            }
        }
        const unscopedLegacy = (data.CongNoNhaCungCap || []).filter(row => effective(row) && !row.cua_hang_id
            && !row.phieu_nhap_id && !row.phieu_tra_nhap_id && !row.nhap_vat_chua_id && !row.xuat_vat_chua_id
            && row.loai !== 'thanh_toan' && nonzero(row.so_tien));
        const unscopedTransactions = (data.GiaoDichCongNoNhaCungCap || []).filter(row => effective(row) && !row.cua_hang_id
            && !row.phieu_nhap_id && !row.phieu_tra_hang_nhap_id && !row.nhap_vat_chua_id
            && row.loai_giao_dich !== 'thanh_toan' && nonzero(row.gia_tri));
        add('supplier_ledger_scope_unresolved', [...unscopedLegacy, ...unscopedTransactions], 'Giao dịch công nợ chưa xác định cửa hàng; chưa thể xác minh tất toán');
        for (const [name, code, label] of [
            ['PhieuNhap', 'purchase_pending', 'Còn phiếu nhập hàng chưa hoàn thành'],
            ['PhieuTraHangNhap', 'return_pending', 'Còn phiếu trả hàng nhập chưa hoàn thành'],
            ['PhieuXuatNoiBo', 'internal_issue_pending', 'Còn phiếu xuất dùng nội bộ liên quan chưa hoàn thành']
        ]) add(code, (data[name] || []).filter(row => effective(row) && row.trang_thai !== 'completed'), label);
        add('supplier_recipient_unresolved', unresolvedRecipients.filter(row => effective(row) && row.trang_thai !== 'completed'),
            'Còn phiếu xuất dùng nội bộ có tên NCC chưa xác minh danh tính và chưa hoàn thành');

        const sourceIds = new Set((data.PhieuNhap || []).map(row => ref(row._id)));
        const incompleteGroups = (data.PhieuNhapTongHop || []).filter(effective).filter(row =>
            !Array.isArray(row.phieu_nguon_ids) || row.phieu_nguon_ids.length < 2 || row.phieu_nguon_ids.some(id => !sourceIds.has(ref(id))));
        add('purchase_group_unresolved', incompleteGroups, 'Không xác minh được đầy đủ phiếu nguồn của phiếu nhập tổng hợp');
        const unresolvedReturnGroups = (data.PhieuTraHangTongHop || []).filter(effective).filter(row =>
            !(data.PhieuTraHangNhap || []).some(child => ref(child.phieu_tra_tong_hop_id) === ref(row._id)));
        add('return_group_unresolved', unresolvedReturnGroups, 'Phiếu trả hàng tổng hợp chưa có đủ chứng từ nguồn để xác minh nghĩa vụ');

        const completedPurchases = (data.PhieuNhap || []).filter(row => effective(row) && row.trang_thai === 'completed');
        const byStore = new Map();
        for (const row of completedPurchases) {
            const key = ref(row.cua_hang_id);
            if (!byStore.has(key)) byStore.set(key, []);
            byStore.get(key).push(row);
        }
        for (const [owner, rows] of byStore) {
            if (!mongoose.isObjectIdOrHexString(owner)) {
                add('purchase_scope_unresolved', rows.filter(row => Number(row.can_tra_ncc || row.tong_tien || 0) > 0), 'Phiếu nhập chưa xác định cửa hàng; chưa thể xác minh đầy đủ công nợ');
                continue;
            }
            const balances = await finance.loadPurchaseSourceBalances(rows.map(row => row._id), owner, { session });
            const balanceIds = new Set(balances.map(row => ref(row._id)));
            add('purchase_balance_unresolved', rows.filter(row => !balanceIds.has(ref(row._id))), 'Chưa xác minh được số dư phiếu nhập');
            add('purchase_payable', balances.filter(row => nonzero(row.con_no_ncc)), 'Còn tiền phải thanh toán phiếu nhập', row => row.con_no_ncc);
        }
        const returns = (data.PhieuTraHangNhap || []).filter(row => effective(row) && row.trang_thai === 'completed');
        add('supplier_refund', returns.filter(row => finance.remainingSupplierReturn(row) > 0), 'Nhà cung cấp còn phải hoàn tiền trả hàng', row => finance.remainingSupplierReturn(row));
        const advances = (data.PhieuTamUng || []).filter(row => effective(row) && nonzero(row.con_lai));
        add('advance_pending', advances, 'Còn tạm ứng chưa cấn trừ hoặc chưa hoàn tiền', row => row.con_lai);
        for (const [name, terminal] of [
            ['PhieuTamUng', ['active', 'da_dung_het', 'da_hoan', 'completed']],
            ['PhieuThanhToanTamUng', ['active', 'completed']],
            ['GiaoDichCongNoNhaCungCap', ['active', 'completed']]
        ]) add('financial_document_pending', (data[name] || []).filter(row => effective(row) && row.trang_thai != null && !terminal.includes(row.trang_thai)), 'Còn giao dịch tài chính/tạm ứng đang xử lý');
        for (const name of ['NhapVatChua', 'XuatVatChua']) {
            add('container_document_pending', (data[name] || []).filter(row => effective(row) && !['active', 'completed'].includes(row.trang_thai)), 'Còn chứng từ vật chứa đang xử lý');
        }
        const manualImports = (data.NhapVatChua || []).filter(row => effective(row) && row.source_type === 'manual' && row.doi_tuong_type === 'nha_cung_cap');
        if (manualImports.length) {
            const paid = await finance.loadContainerPaymentTotals(manualImports, { session });
            const returned = await finance.loadContainerReturnTotals(manualImports, { session });
            const unpaid = manualImports.map(row => ({ ...row, remaining: Math.max(0, Number(row.tong_tien || 0)
                - Number(paid.get(ref(row._id)) || 0) - Number(returned.get(ref(row._id)) || 0)) })).filter(row => row.remaining > 0);
            add('container_payable', unpaid, 'Còn tiền nhập vật chứa chưa thanh toán', row => row.remaining);
        }
        const cash = (data.PhieuThuChi || []).filter(effective);
        add('receipt_pending', cash.filter(row => !['paid', 'completed'].includes(row.trang_thai)), 'Còn phiếu thu/chi hoặc hoàn tiền chưa hoàn tất');
        // Manual supplier container returns are posted as active documents; the
        // recorded incoming cash can be partial. Match exactly the existing
        // return editor's source-code/store receipt identity, plus direct links.
        const containerRefunds = (data.XuatVatChua || []).filter(row => effective(row) && row.loai_xuat === 'tra_hang_nhap' && row.source_type === 'manual')
            .map(row => {
                const paid = cash.filter(receipt => receipt.loai_phieu === 'thu' && ['paid', 'completed'].includes(receipt.trang_thai)
                    && ref(receipt.cua_hang_id) === ref(row.cua_hang_id)
                    && (ref(receipt.xuat_vat_chua_id) === ref(row._id) || row.ma_xuat_vat_chua && receipt.ma_chung_tu_goc === row.ma_xuat_vat_chua))
                    .reduce((sum, receipt) => sum + Math.max(0, Number(receipt.gia_tri || 0)), 0);
                return { ...row, remaining: Math.max(0, Number(row.tong_tien || 0) - paid) };
            }).filter(row => row.remaining > 0);
        add('container_refund', containerRefunds, 'Còn chênh lệch chưa xác minh đã cấn trừ/hoàn tiền trả vật chứa', row => row.remaining);
        if (containerRefunds.length) limitations.push('Phiếu trả vật chứa chưa có trường phân biệt tất toán bằng cấn trừ hay hoàn tiền; chênh lệch với tiền thu thực tế được chặn để đối soát, không tự bù trừ công nợ.');
        if ((data.PhieuXuatNoiBo || []).length) limitations.push('Phiếu xuất dùng nội bộ chỉ lưu tên người nhận, chưa có liên kết ID NCC; các tên nhận khớp hiện tại được kiểm tra thận trọng.');
        const dependencies = Object.fromEntries(Object.entries(data).filter(([, rows]) => rows.length).map(([name, rows]) => [name, rows.length]));
        if (unresolvedRecipients.length) {
            dependencies.unresolved_supplier_recipients = unresolvedRecipients.length;
            limitations.push('Có phiếu xuất dùng nội bộ ghi tên NCC chưa khớp danh tính hiện tại trong phạm vi cửa hàng; giữ chứng từ và bảo vệ khỏi xóa vĩnh viễn, không tự gán liên kết NCC.');
        }
        // Legacy data may retain the supplier's accumulated purchase total even
        // when source rows were removed. That is usage evidence, not debt.
        if (nonzero(supplier.tong_mua)) dependencies.stored_purchase_history = 1;
        const hasDependencies = Object.keys(dependencies).length > 0;
        const action = reasons.length ? 'blocked' : hasDependencies ? 'deactivate' : 'delete';
        return { supplier, canDelete: action === 'delete', canDeactivate: !reasons.length, canRemove: !reasons.length,
            action, reasons, blockers: reasons, dependencies, hasDependencies, relatedStoreIds, shared: !supplier.cua_hang_id, limitations,
            message: reasons.length ? reasons.map(row => row.message).join(' ') + ' Không thể xóa/ngừng hoạt động nhà cung cấp.'
                : hasDependencies ? (unresolvedRecipients.length ? 'Chưa thể xác minh NCC hoàn toàn chưa sử dụng do có tên người nhận chưa rõ danh tính; chỉ có thể ngừng hoạt động và giữ nguyên lịch sử.'
                    : 'Nhà cung cấp đã có dữ liệu liên quan; chỉ có thể ngừng hoạt động và giữ nguyên lịch sử.') : 'Nhà cung cấp chưa từng sử dụng; có thể xóa vĩnh viễn.' };
    }

    async function mutateSupplier({ supplierId, storeId, operation = 'remove', payload = {} }) {
        validateIds(supplierId, storeId);
        if (!['remove', 'update'].includes(operation)) throw lifecycleError(400, 'supplier_invalid', 'Thao tác nhà cung cấp không hợp lệ.');
        const changes = Object.fromEntries(Object.entries(payload).filter(([key]) => editableFields.has(key)));
        if (Object.hasOwn(changes, 'trang_thai') && !['active', 'inactive'].includes(changes.trang_thai)) throw lifecycleError(400, 'supplier_invalid', 'Trạng thái nhà cung cấp không hợp lệ.');
        try {
            // Retain atomic metadata edits and reactivation, without requiring
            // a transaction merely to edit a name/phone or preserve inactive.
            if (operation === 'update') {
                const filter = accessFilter(supplierId, storeId);
                if (changes.trang_thai === 'inactive') filter.trang_thai = 'inactive';
                const data = await models.NhaCungCap.findOneAndUpdate(filter, { $set: changes }, { returnDocument: 'after', runValidators: true });
                if (data) return { action: 'update', data, supplierId: ref(data._id), supplierName: data.ten_ncc || '', name: data.ten_ncc || '', code: 'supplier_updated', message: 'Đã cập nhật nhà cung cấp.' };
                if (changes.trang_thai !== 'inactive') throw lifecycleError(404, 'supplier_not_found', 'Không tìm thấy nhà cung cấp trong phạm vi cửa hàng hiện tại.');
            }
            return await models.NhaCungCap.db.transaction(async session => {
                const supplier = await finance.lockSupplierForWrite({ supplierId, storeId, session,
                    connection: models.NhaCungCap.db, requireActive: false });
                if (!supplier) throw lifecycleError(404, 'supplier_not_found', 'Không tìm thấy nhà cung cấp trong phạm vi cửa hàng hiện tại.');
                const usage = await inspectSupplierUsage({ supplierId, storeId, session });
                if (!usage.canDeactivate) throw Object.assign(lifecycleError(409, 'supplier_blocked', usage.message), { reasons: usage.reasons, blockers: usage.reasons });
                if (operation === 'remove' && usage.canDelete) {
                    const result = await models.NhaCungCap.deleteOne(accessFilter(supplierId, storeId), { session });
                    if (result.deletedCount !== 1) throw lifecycleError(409, 'supplier_conflict', 'Nhà cung cấp đã thay đổi. Vui lòng tải lại.');
                    return { action: 'delete', data: null, supplierId: ref(supplierId), supplierName: supplier.ten_ncc || '', name: supplier.ten_ncc || '', code: 'supplier_deleted', message: 'Đã xóa nhà cung cấp chưa từng sử dụng.' };
                }
                const data = await models.NhaCungCap.findOneAndUpdate(accessFilter(supplierId, storeId),
                    { $set: operation === 'remove' ? { trang_thai: 'inactive' } : changes }, { session, returnDocument: 'after', runValidators: true });
                if (!data) throw lifecycleError(409, 'supplier_conflict', 'Nhà cung cấp đã thay đổi. Vui lòng tải lại.');
                return { action: 'deactivate', data, supplierId: ref(supplierId), supplierName: supplier.ten_ncc || '', name: supplier.ten_ncc || '', code: 'supplier_deactivated', message: 'Nhà cung cấp đã được chuyển sang Ngừng hoạt động. Toàn bộ chứng từ và lịch sử được giữ nguyên.' };
            }, { readConcern: { level: 'snapshot' }, writeConcern: { w: 'majority' } });
        } catch (error) {
            if ([20, 303].includes(error.code) || /Transaction numbers are only allowed|does not support transactions/i.test(error.message || '')) {
                throw lifecycleError(503, 'supplier_transaction_required', 'MongoDB cần hỗ trợ transaction (replica set) để thay đổi vòng đời nhà cung cấp an toàn.');
            }
            throw error;
        }
    }
    return { inspectSupplierUsage, mutateSupplier };
}

let defaultService;
function getDefaultService() {
    if (!defaultService) {
        const { NhaCungCap } = require('../models/kiot.model');
        defaultService = createSupplierLifecycleService(NhaCungCap.db.models);
    }
    return defaultService;
}
module.exports = { createSupplierLifecycleService, schemaReferences,
    inspectSupplierUsage: options => getDefaultService().inspectSupplierUsage(options),
    mutateSupplier: options => getDefaultService().mutateSupplier(options) };
