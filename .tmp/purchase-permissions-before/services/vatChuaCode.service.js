'use strict';

// Keep one sequence per store and prefix, like the existing unique movement indexes.
// Only new documents get a code; edits/retries keep their original movement code.
function prefixFor(kind, sourceType) {
  if (kind === 'nhap') {
    if (sourceType === 'phieu_nhap') return 'NVC_NH';
    if (sourceType === 'tra_hang_ban') return 'NVC_BH';
    return 'NVC';
  }
  if (kind === 'xuat') {
    if (sourceType === 'phieu_tra_hang_nhap' || sourceType === 'phieu_nhap_tong_hop' || sourceType === 'phieu_tra_hang_tong_hop') return 'TVC_TH';
    if (['hoa_don', 'hoa_don_tong_hop', 'don_hang', 'tra_hang_ban'].includes(sourceType)) return 'XVC_BH';
    return 'XVC';
  }
  throw new Error('Loại chứng từ vật chứa không hợp lệ.');
}

function formatCode(prefix, seq) {
  if (!Number.isSafeInteger(seq) || seq < 1) throw new Error('Bộ đếm mã vật chứa không hợp lệ.');
  return prefix + String(seq).padStart(4, '0');
}

const scoped = (query, session) => session ? query.session(session) : query;

async function nextCode(kind, storeId, session, sourceType = 'manual', models = require('../models/kiot.model')) {
  const prefix = prefixFor(kind, sourceType);
  const store = String(storeId?._id || storeId || '');
  if (!/^[a-f0-9]{24}$/i.test(store)) throw new Error('Cửa hàng cấp mã vật chứa không hợp lệ.');
  const movement = kind === 'nhap' ? models.NhapVatChua : models.XuatVatChua;
  const field = kind === 'nhap' ? 'ma_nhap_vat_chua' : 'ma_xuat_vat_chua';
  const counter = models.Counter;
  const key = { _id: `vat-chua-code:${store.toLowerCase()}:${prefix}` };
  const opts = session ? { session } : {};

  // Seed only on the first use. Include cancelled documents and both the old
  // six-digit manual format and the new minimum-four-digit format. Compare
  // numerically rather than lexicographically (which breaks across widths).
  const existing = await scoped(counter.findOne(key).select('seq'), session).lean();
  if (!existing) {
    const pattern = new RegExp('^' + prefix + '([0-9]+)$');
    const docs = await scoped(movement.find({ cua_hang_id: store, [field]: pattern }).select(field), session).lean();
    let max = 0;
    for (const doc of docs) {
      const match = pattern.exec(String(doc[field] || ''));
      if (!match) continue;
      const n = Number(match[1]);
      if (!Number.isSafeInteger(n) || n < 0) throw new Error('Mã vật chứa vượt giới hạn bộ đếm.');
      max = Math.max(max, n);
    }
    await counter.updateOne(key, { $max: { seq: max } }, { ...opts, upsert: true });
  } else if (!Number.isSafeInteger(existing.seq) || existing.seq < 0) {
    throw new Error('Bộ đếm mã vật chứa không hợp lệ.');
  }

  // Atomic allocation. A transaction rollback also rolls back the sequence.
  // Exact-code checks protect against old/imported records added after seeding;
  // the existing (store, code) unique index remains the final guard.
  for (let attempt = 0; attempt < 100; attempt++) {
    const row = await counter.findOneAndUpdate(key, { $inc: { seq: 1 } }, { ...opts, returnDocument: 'after' }).lean();
    const code = formatCode(prefix, row?.seq);
    const occupied = await scoped(movement.findOne({ cua_hang_id: store, [field]: code }).select('_id'), session).lean();
    if (!occupied) return code;
  }
  throw new Error('Bộ đếm mã vật chứa bị lệch. Vui lòng kiểm tra dữ liệu trước khi cấp mã tiếp.');
}

module.exports = { prefixFor, formatCode, nextCode };
