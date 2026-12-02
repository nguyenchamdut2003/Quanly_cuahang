const assert = require('node:assert/strict');
const { test } = require('node:test');
const { buildFifoReplayPlan } = require('../../services/fifoReconciliation.service');
const scope = { cua_hang_id: 'store', kho_id: 'warehouse', hang_hoa_id: 'product' };
const at = step => new Date(1700000000000 + step * 1000);
const receipt = (id, amount) => ({ _id: id, ...scope, ma_phieu_nhap: id, trang_thai: 'completed', created_at: at(0), so_luong: amount });
const line = (id, receiptId, amount) => ({ _id: id, phieu_nhap_id: receiptId, hang_hoa_id: scope.hang_hoa_id, so_luong: amount });
const event = (id, code, amount, step, type = amount > 0 ? 'nhap_hang' : 'ban_hang', name) => ({ _id: id, ...scope, ma_phieu: code,
  so_luong_thay_doi: amount, created_at: at(step), loai_phieu: type, ...(name ? { ten_quy_cach: name, cap_ton: 'quy_cach' } : {}) });
const build = input => buildFifoReplayPlan({ scope, ...input });

test('legacy receipts replay FIFO and preserve separate PN002 source', () => {
  const plan = build({ purchases: [receipt('PN1'), receipt('PN2')], purchaseLines: [line('L1', 'PN1', 1000), line('L2', 'PN2', 100)],
    history: [event('H1', 'PN1', 1000, 1), event('H2', 'PN2', 100, 2), event('H3', 'HD1', -10, 3)], physicalVariants: [{ so_luong: 1090 }] });
  assert.equal(plan.safe_to_apply, true);
  assert.deepEqual(plan.sources.map(source => source.variants[0].so_luong), [990, 100]);
  assert.equal(plan.sources[0].issued, 10);
  assert.equal(plan.sources[1].issued, 0);
});

test('legacy missing evidence reports discrepancies without inventing quantity', () => {
  const plan = build({ purchases: [receipt('PN2')], purchaseLines: [line('L2', 'PN2', 100)],
    history: [event('H2', 'PN2', 100, 2)], physicalVariants: [{ so_luong: 1090 }] });
  assert.equal(plan.safe_to_apply, false);
  assert.equal(plan.sources.length, 1);
  assert.equal(plan.sources[0].received, 100);
  assert.ok(plan.issues.some(issue => issue.code === 'physical_balance_mismatch'));
});

test('warehouse classification consumes matching sources and preserves total', () => {
  const plan = build({ purchases: [receipt('PN1'), receipt('PN2')], purchaseLines: [line('L1', 'PN1', 50), line('L2', 'PN2', 100)],
    history: [event('H1', 'PN1', 50, 1), event('H2', 'PN2', 100, 2), event('H3', 'HD1', -10, 4, 'ban_hang', 'Nhỏ')],
    classifications: [{ _id: 'PL1', ...scope, created_at: at(3), nguon_thao_tac: 'ton_kho', chi_tiet: [
      { ten_quy_cach: 'Chưa phân loại', so_luong_thay_doi: -100 }, { ten_quy_cach: 'Nhỏ', so_luong_thay_doi: 100 }
    ] }], physicalVariants: [{ ten_quy_cach: 'Chưa phân loại', so_luong: 50 }, { ten_quy_cach: 'Nhỏ', so_luong: 90 }] });
  assert.equal(plan.safe_to_apply, true);
  assert.equal(plan.sources[0].variants.find(row => row.ten_quy_cach === 'Nhỏ').so_luong, 40);
  assert.equal(plan.sources[1].variants.find(row => row.ten_quy_cach === 'Nhỏ').so_luong, 50);
  assert.equal(plan.sources[1].variants.find(row => row.ten_quy_cach === 'Chưa phân loại').so_luong, 50);
});

test('draft/cancelled receipt is never an effective historical source', () => {
  for (const status of ['draft', 'cancelled', 'merged']) {
    const purchase = { ...receipt('PN1'), trang_thai: status };
    const plan = build({ purchases: [purchase], purchaseLines: [line('L1', 'PN1', 10)], history: [event('H1', 'PN1', 10, 1)], physicalVariants: [{ so_luong: 10 }] });
    assert.equal(plan.safe_to_apply, false);
    assert.equal(plan.sources.length, 0);
  }
});

test('unlinked addition stays an explicit adjustment rather than latest receipt', () => {
  const plan = build({ history: [event('H1', 'KK1', 20, 1, 'kiem_kho')], physicalVariants: [{ so_luong: 20 }] });
  assert.equal(plan.safe_to_apply, true);
  assert.equal(plan.sources[0].source_type, 'adjustment');
  assert.equal(plan.sources[0].phieu_nhap_id, undefined);
  assert.equal(plan.warnings.length, 1);
});

test('missing actual stock time blocks replay even with a backdated document date', () => {
  const history = { ...event('H1', 'KK1', 20, 1, 'kiem_kho'), created_at: undefined, ngay: at(1) };
  const plan = build({ history: [history], physicalVariants: [{ so_luong: 20 }] });
  assert.equal(plan.safe_to_apply, false);
  assert.ok(plan.issues.some(issue => issue.code === 'missing_effective_time'));
});

test('replay digest is deterministic for identical evidence and changes with physical balance', () => {
  const input = { history: [event('H1', 'KK1', 20, 1, 'kiem_kho')], physicalVariants: [{ so_luong: 20 }] };
  assert.equal(build(input).digest, build(input).digest);
  assert.notEqual(build(input).digest, build({ ...input, physicalVariants: [{ so_luong: 19 }] }).digest);
});

test('matching final stock cannot hide missing earlier opening stock checkpoint evidence', () => {
  const plan = build({ history: [
    { ...event('H1', 'KK1', 20, 1, 'kiem_kho'), ton_kho_sau: 120 },
    { ...event('H2', 'HD1', -10, 2), ton_kho_sau: 10 }
  ], physicalVariants: [{ so_luong: 10 }] });
  assert.equal(plan.differences[0].difference, 0);
  assert.equal(plan.safe_to_apply, false);
  assert.ok(plan.issues.some(issue => issue.code === 'history_checkpoint_mismatch'));
});
