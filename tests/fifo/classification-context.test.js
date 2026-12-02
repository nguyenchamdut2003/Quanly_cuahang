const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const mongoose = require('mongoose');

const id = n => String(n).padStart(24, '0');
const store = id(1), warehouse = id(2), product = id(3), purchase = id(4), line = id(5);
const sourceFile = path.resolve(__dirname, '../../services/phanLoaiHang.service.js');
const plain = value => JSON.parse(JSON.stringify(value));
function query(value) {
  return { session() { return this; }, sort() { return this; }, async lean() { return plain(value); } };
}
function fixture({ remaining = 100, held = 0, actual = 1090, actualHeld = 0, verified = true, status = 'completed' } = {}) {
  const source = { verified, reason: verified ? '' : 'Nguồn FIFO chưa được xác minh.', so_luong_nhap: 100,
    so_luong_da_xuat: 100 - remaining, so_luong_dang_giu: held, quy_cach: verified ? [
      { ten_quy_cach: 'Chưa phân loại', so_luong: remaining, so_luong_dang_dat: held, so_luong_kha_dung: remaining - held }
    ] : [] };
  const calls = [];
  const dependencies = {
    mongoose,
    'node:crypto': require('node:crypto'),
    '../models/kiot.model': new Proxy({
      HangHoa: { findOne: () => query({ _id: product, cua_hang_id: store, quan_ly_theo_lo: false, trang_thai: 'active' }) },
      Kho: { find: () => query([{ _id: warehouse, cua_hang_id: store, trang_thai: 'active' }]) },
      PhieuNhap: { findOne: () => query({ _id: purchase, cua_hang_id: store, kho_id: warehouse, trang_thai: status,
        ma_phieu_nhap: 'PN002', ngay_nhap: '2020-01-01' }) },
      CTPhieuNhap: { findOne: () => query({ _id: line, phieu_nhap_id: purchase, hang_hoa_id: product, so_luong: 100 }) },
      GiaBanHangHoa: { find: () => query([]) }
    }, { get(target, key) {
      assert(Object.hasOwn(target, key), 'Source checks must not infer FIFO from date-based activity: ' + String(key));
      return target[key];
    } }),
    './kho.service': { ensureQuyCachStock: async () => ({ rows: [{ _id: id(20), ten_quy_cach: 'Chưa phân loại', so_luong: actual, gia_von: 12 }] }) },
    './availability.service': {
      getReservedQuantitiesForSale: async () => ({}),
      getReservedQuantityForScope: () => actualHeld
    },
    './fifoSource.service': { getPurchaseSourceSummary: async params => { calls.push(params); return plain(source); } }
  };
  const module = { exports: {} };
  vm.runInNewContext(fs.readFileSync(sourceFile, 'utf8'), { module, exports: module.exports,
    require(key) { assert(Object.hasOwn(dependencies, key), 'Unexpected dependency ' + key); return dependencies[key]; }
  }, { filename: sourceFile });
  const params = { cua_hang_id: store, kho_id: warehouse, hang_hoa_id: product, phieu_nhap_id: purchase,
    ct_phieu_nhap_id: line, nguon_thao_tac: 'phieu_nhap' };
  return { service: module.exports, params, calls };
}

test('PN002 shows 100 of its own source after a sale, not 1090 from warehouse', async () => {
  const { service, params, calls } = fixture();
  const result = await service.getClassificationContext(params);
  assert.equal(result.purchase_eligibility.allowed, true);
  assert.equal(result.purchase.ma_phieu_nhap, 'PN002');
  assert.equal(result.source_summary.so_luong_nhap, 100);
  assert.equal(result.quy_cach[0].so_luong, 100);
  assert.equal(result.quy_cach[0].so_luong_kha_dung, 100);
  assert.equal(result.quy_cach[0].so_luong_ton_thuc_te, 1090);
  assert.equal(calls[0].ct_phieu_nhap_id, line);
  assert.equal(calls[0].phieu_nhap_id, purchase);
});

test('PN002 after 1050 sold exposes only the remaining 50', async () => {
  const { service, params } = fixture({ remaining: 50, actual: 50 });
  const result = await service.getClassificationContext(params);
  assert.equal(result.purchase_eligibility.allowed, true);
  assert.equal(result.quy_cach[0].so_luong_kha_dung, 50);
  assert.equal(result.source_summary.so_luong_da_xuat, 50);
});

test('source holds and physical availability both cap PN classification quantity', async () => {
  for (const [options, expected] of [
    [{ held: 80, actualHeld: 80 }, 20],
    [{ actual: 12, actualHeld: 5 }, 7]
  ]) {
    const { service, params } = fixture(options);
    const result = await service.getClassificationContext(params);
    assert.equal(result.quy_cach[0].so_luong_kha_dung, expected);
    assert.equal(result.source_summary.quy_cach[0].so_luong_kha_dung, expected);
  }
});

test('exhausted or unverified purchase sources are denied with a warehouse alternative', async () => {
  for (const options of [{ remaining: 0 }, { held: 100 }, { verified: false }]) {
    const { service, params } = fixture(options);
    const result = await service.getClassificationContext(params);
    assert.equal(result.purchase_eligibility.allowed, false);
    assert.match(result.purchase_eligibility.reason, /Phân loại tại kho/);
    if (options.verified === false) assert.equal(result.quy_cach.length, 0);
  }
});

test('warehouse classification remains available without a verified PN source', async () => {
  const { service, params, calls } = fixture({ verified: false, actual: 120, actualHeld: 20 });
  const result = await service.getClassificationContext({ ...params, nguon_thao_tac: 'ton_kho' });
  assert.equal(result.purchase_eligibility.allowed, true);
  assert.equal(result.quy_cach[0].so_luong_kha_dung, 100);
  assert.equal(calls.length, 0);
});

test('draft and cancelled PN cannot be considered active FIFO sources', async () => {
  for (const status of ['draft', 'cancelled', 'huy']) {
    const { service, params, calls } = fixture({ status });
    const result = await service.validatePurchaseClassification(params);
    assert.equal(result.allowed, false);
    assert.equal(calls.length, 0);
  }
});

test('source summary UI shows initial, issued, held and remaining variants with escaped names', () => {
  const source = fs.readFileSync(path.resolve(__dirname, '../../public/javascripts/phan-loai-hang.js'), 'utf8');
  const start = source.indexOf('function purchaseSourceSummary('), end = source.indexOf('function render(', start);
  const render = vm.runInNewContext('(' + source.slice(start, end) + ')', {
    fmt: value => String(value || 0),
    esc: value => String(value).replace(/</g, '&lt;').replace(/>/g, '&gt;'),
    label: row => row.ten_quy_cach
  });
  const html = render({ source_summary: { so_luong_nhap: 100, so_luong_da_xuat: 10, so_luong_dang_giu: 5,
    quy_cach: [{ ten_quy_cach: '<Cà nhỏ>', so_luong: 60, so_luong_dang_dat: 5, so_luong_kha_dung: 55 }] } });
  assert.match(html, /Nhập ban đầu/);
  assert.match(html, /Đã xuất theo FIFO/);
  assert.match(html, /Đang giữ theo PN/);
  assert.match(html, /&lt;Cà nhỏ&gt;/);
  assert.doesNotMatch(html, /<Cà nhỏ>/);
});
