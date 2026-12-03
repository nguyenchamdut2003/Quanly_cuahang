const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.resolve(__dirname, '../..');
const store = '1'.repeat(24), other = '2'.repeat(24), id = '3'.repeat(24);
const productError = (message, status = 400, code = 'invalid') => Object.assign(new Error(message), { status, code });
function load(file, deps) {
    const module = { exports: {} };
    vm.runInNewContext(fs.readFileSync(path.join(root, file), 'utf8'), { module, exports: module.exports, URLSearchParams,
        require(name) { assert.ok(Object.hasOwn(deps, name), name); return deps[name]; } }, { filename: file });
    return module.exports;
}
const session = { inTransaction: () => true };
function fixture(count = 2) {
    let row = { _id: id, cua_hang_id: store, ten_don_vi: 'Kg', trang_thai: 'active' };
    const product = { don_vi_tinh_id: id }, document = { don_vi_tinh_id: id };
    const model = { db: { transaction: async work => work(session) },
        findOne(filter) { return { lean: async () => filter._id === id && (!filter.cua_hang_id || filter.cua_hang_id === row.cua_hang_id) ? row : null }; },
        async findOneAndUpdate(filter, change, opts) {
            assert.equal(opts.session, session);
            if (filter._id !== id || (filter.cua_hang_id && filter.cua_hang_id !== row.cua_hang_id)) return null;
            Object.assign(row, change.$set); return row;
        }, findByIdAndDelete() { assert.fail('physical deletion forbidden'); } };
    const api = load('controllers/hanghoacontroller/services/unit.service.js', {
        '../helpers/common.helper': { mongoose: { Types: { ObjectId: { isValid: v => /^[a-f0-9]{24}$/i.test(v) } } }, HangHoa: {
            countDocuments: async filter => { assert.equal(filter.don_vi_tinh_id, id); return count; }, updateMany() { assert.fail('reference removal forbidden'); }
        }, DonViTinh: model, loadUnitOptions: async () => [row], normalizeIdParam: v => v, shouldRespondJson: () => true,
        respondUnitError: (_req, res, status, message) => res.status(status).json({ success: false, message }) },
        '../../../utils/productPermission': { productError, assertProductManagement: req => { if (!req.user || !['admin', 'super_admin'].includes(req.user.vai_tro)) throw productError('Forbidden', 403); return req.store; } },
        '../../../services/warehouseWriteGuard.service': { lockStoreForWrite: async (_s, value) => assert.equal(value, session) }
    });
    async function call(method, opts = {}) {
        const req = { store, user: { vai_tro: 'admin' }, params: { unitId: id }, body: {}, ...opts };
        const res = { statusCode: 200, status(v) { this.statusCode = v; return this; }, json(v) { this.data = v; return this; } };
        await api[method](req, res, error => { throw error; }); return res;
    }
    return { row, product, document, call };
}
test('preview reports usage and does not mutate', async () => { const f = fixture(); const res = await f.call('unitDeletionPreview'); assert.equal(res.data.data.products, 2); assert.equal(f.row.trang_thai, 'active'); });
test('deactivation and legacy delete retain all references, even when unused', async () => { for (const count of [0,2]) { const f = fixture(count); const r = await f.call('deactivateUnit'); assert.equal(r.data.action, 'deactivated'); assert.equal(f.row.trang_thai, 'inactive'); assert.equal(f.product.don_vi_tinh_id, id); assert.equal(f.document.don_vi_tinh_id, id); await f.call('reactivateUnit'); assert.equal(f.row.trang_thai, 'active'); await f.call('removeUnit'); assert.equal(f.row.trang_thai, 'inactive'); } });
test('admin cannot change foreign units or change data in history mode', async () => { const f = fixture(); assert.equal((await f.call('deactivateUnit', { store: other })).statusCode,404); assert.equal((await f.call('deactivateUnit', { storeHistory: true })).statusCode,403); assert.equal((await f.call('deactivateUnit', { user: { vai_tro: 'nhan_vien' } })).statusCode,403); assert.equal(f.row.trang_thai,'active'); });
test('rename changes only name, not unit ID or status', async () => { const f = fixture(); await f.call('updateUnit', { body: { ten_don_vi: 'Kilogram', trang_thai: 'inactive' } }); assert.equal(f.row.ten_don_vi,'Kilogram'); assert.equal(f.row.trang_thai,'active'); assert.equal(f.product.don_vi_tinh_id,id); });
test('assignment guard fences active unit, rejects retired/missing and allows unchanged historic reference', async () => { const { validateProductUnitAssignment: validate } = load('services/productUnitWriteGuard.service.js', { '../utils/productPermission': { productError } }); let reads = 0; let active = true; const connection = { model(name) { assert.equal(name,'DonViTinh'); return { async findOneAndUpdate(filter, change, opts) { reads++; assert.equal(filter._id,id); assert.equal(filter.trang_thai.$ne,'inactive'); assert.equal(change.$inc.__v,1); assert.equal(opts.session, session); return active ? { _id:id } : null; } }; } }; await validate({ unitId:id, connection, session }); active = false; await assert.rejects(validate({unitId:id, connection, session}), e => e.status === 409); await validate({unitId:id, previousUnitId:id, connection, session}); assert.equal(reads,2); await assert.rejects(validate({unitId:id, connection}), e => e.status === 503); });
