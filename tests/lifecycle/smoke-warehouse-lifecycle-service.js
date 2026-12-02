const assert = require('node:assert/strict');
const mongoose = require('mongoose');

// Replace the connection module before compiling real schemas. This test must
// never read .env, connect to MongoDB, or run the application's startup writes.
const dbPath = require.resolve('../../models/db.model');
require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: { mongoose } };
const realModels = require('../../models/kiot.model');
const { createWarehouseLifecycleService, warehouseReferencePaths } = require('../../services/warehouseLifecycle.service');
const W = '111111111111111111111111';
const S = '222222222222222222222222';
const P = '333333333333333333333333';
const D = '444444444444444444444444';

function eq(a, b) { return String(a || '') === String(b || ''); }
function matches(row, filter) {
    return Object.entries(filter).every(([key, value]) => {
        if (key === '$or') return value.some(branch => matches(row, branch));
        if (value && typeof value === 'object' && '$in' in value) return value.$in.some(item => eq(row[key], item));
        return eq(row[key], value);
    });
}
function query(result) {
    return {
        select() { return this; }, session() { return this; },
        lean() { return Promise.resolve(result); },
        then(onResolve, onReject) { return Promise.resolve(result).then(onResolve, onReject); }
    };
}
function service(extra = {}) {
    const data = { Kho: [{ _id: W, cua_hang_id: S, trang_thai: 'active' }], ...extra };
    const mocks = {};
    for (const [name, model] of Object.entries(realModels)) {
        mocks[name] = {
            schema: model.schema,
            find: filter => query((data[name] || []).filter(row => matches(row, filter))),
            findOne: filter => query((data[name] || []).find(row => matches(row, filter)) || null),
            exists: filter => query((data[name] || []).some(row => matches(row, filter)) ? { _id: D } : null)
        };
    }
    return createWarehouseLifecycleService(mocks).inspectWarehouseUsage;
}

async function main() {
    const cases = [
        ['unused', {}, 'delete'],
        ['historical completed', { PhieuNhap: [{ _id: D, kho_id: W, trang_thai: 'completed' }] }, 'deactivate'],
        ['zero dependent row', { TonKho: [{ _id: D, kho_id: W, hang_hoa_id: P, so_luong: 0 }] }, 'deactivate'],
        ['goods', { TonKho: [{ _id: D, kho_id: W, hang_hoa_id: P, so_luong: 5 }] }, 'blocked'],
        ['negative stock', { TonKho: [{ _id: D, kho_id: W, hang_hoa_id: P, so_luong: -5 }] }, 'blocked'],
        ['offset rows', { TonKhoLoQuyCach: [{ _id: D, kho_id: W, hang_hoa_id: P, so_luong: 5 }, { _id: D, kho_id: W, hang_hoa_id: P, so_luong: -5 }] }, 'blocked'],
        ['lot', { TonKhoLo: [{ _id: D, kho_id: W, hang_hoa_id: P, so_luong: 1 }] }, 'blocked'],
        ['lot legacy', { LoHang: [{ _id: D, kho_id: W, hang_hoa_id: P, so_luong_con_lai: 1 }] }, 'blocked'],
        ['draft', { PhieuNhap: [{ _id: D, kho_id: W, trang_thai: 'draft' }] }, 'blocked'],
        ['trashed draft historical', { PhieuNhap: [{ _id: D, kho_id: W, trang_thai: 'draft', trang_thai_du_lieu: 'inactive' }] }, 'deactivate'],
        ['order', { DonHang: [{ _id: D, kho_id: W, trang_thai: 'draft', trang_thai_giao_hang: 'chua_giao' }] }, 'blocked'],
        ['completed order', { DonHang: [{ _id: D, kho_id: W, trang_thai: 'completed', trang_thai_giao_hang: 'giao_du' }] }, 'deactivate'],
        ['completed history plus pending shipment', { DonHang: [{ _id: D, kho_id: W, trang_thai: 'completed', trang_thai_giao_hang: 'giao_du' }], VanDon: [{ _id: P, don_hang_id: D, trang_thai: 'shipping' }] }, 'blocked'],
        ['invoice stock applied unpaid', { HoaDonBanHang: [{ _id: D, kho_id: W, trang_thai: 'unpaid', da_tru_ton_kho: true }] }, 'deactivate'],
        ['invoice stock pending', { HoaDonBanHang: [{ _id: D, kho_id: W, trang_thai: 'unpaid', da_tru_ton_kho: false }] }, 'blocked'],
        ['unrelated container stock', { VatChua: [{ _id: P, cua_hang_id: S, so_luong_ton: 20 }] }, 'delete'],
        ['linked container stock', { PhieuNhap: [{ _id: D, kho_id: W, trang_thai: 'completed' }], NhapVatChua: [{ _id: P, cua_hang_id: S, source_type: 'phieu_nhap', source_id: D, trang_thai: 'active', items: [{ vat_chua_id: P, so_luong: 20 }] }], VatChua: [{ _id: P, cua_hang_id: S, so_luong_ton: 20 }] }, 'blocked'],
        ['depleted linked containers', { PhieuNhap: [{ _id: D, kho_id: W, trang_thai: 'completed' }], NhapVatChua: [{ _id: P, cua_hang_id: S, source_type: 'phieu_nhap', source_id: D, trang_thai: 'active', items: [{ vat_chua_id: P, so_luong: 20 }] }], VatChua: [{ _id: P, cua_hang_id: S, so_luong_ton: 0 }] }, 'deactivate']
    ];
    for (const [name, data, expected] of cases) {
        const result = await service(data)({ warehouseId: W, storeId: S });
        assert.equal(result.action, expected, name);
    }
    await assert.rejects(service()({ warehouseId: 'bad', storeId: S }), { status: 400 });
    await assert.rejects(service()({ warehouseId: W, storeId: P }), { status: 404 });
    const references = Object.entries(realModels).filter(([name, model]) => name !== 'Kho' && warehouseReferencePaths(model.schema).length);
    assert.equal(references.length, 17, 'audit the reference inventory when adding a new warehouse model');
    console.log(`PASS: ${cases.length + 3} isolated warehouse lifecycle checks; no MongoDB connection.`);
}

main().catch(error => { console.error(error); process.exitCode = 1; });
