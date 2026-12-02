const { createHash } = require('node:crypto');
const { StockRequest } = require('../models/fifo.model');
const { lockStoreForWrite } = require('./warehouseWriteGuard.service');
function canonical(value) {
  if (value == null || typeof value !== 'object') return value;
  if (value instanceof Date) return value.toISOString();
  if (typeof value.toHexString === 'function') return value.toHexString();
  if (Array.isArray(value)) return value.map(canonical);
  return Object.fromEntries(Object.keys(value).sort().filter(key => !['session', '_csrf', 'stock_request_key', 'idempotency_key'].includes(key))
    .map(key => [key, canonical(value[key])]));
}
function input(p, requireTransaction = true) {
  const key = String(p.key || '').trim();
  if (requireTransaction && (!p.session || !p.session.inTransaction())) throw new Error('Mã yêu cầu chứng từ cần cùng transaction.');
  if (key.length > 160) throw new Error('Mã yêu cầu chứng từ quá dài.');
  return { key, filter: { cua_hang_id: p.storeId, operation: p.operation, request_key: key },
    digest: createHash('sha256').update(JSON.stringify(canonical(p.payload || {}))).digest('hex') };
}
async function lookupStockRequest(p) {
  const { key, filter, digest } = input(p, false);
  if (!key) return { replay: false };
  let query = StockRequest.findOne(filter);
  if (p.session) query = query.session(p.session);
  const previous = await query.lean();
  if (!previous) return { replay: false };
  if (previous.digest !== digest) throw Object.assign(new Error('Mã yêu cầu đã được dùng với nội dung chứng từ khác.'), { status: 409, statusCode: 409, code: 'STOCK_REQUEST_CONFLICT' });
  return previous.document_id ? { replay: true, documentId: previous.document_id, result: previous.result } : { replay: false };
}
async function beginStockRequest(p) {
  const { key, filter, digest } = input(p);
  if (!key) return { replay: false };
  // Reuse the store write fence: concurrent retries wait/retry in MongoDB,
  // and the request result commits or rolls back with the entire document.
  await lockStoreForWrite(p.storeId, p.session, StockRequest.db, true);
  const previous = await StockRequest.findOne(filter).session(p.session).lean();
  if (previous) {
    if (previous.digest !== digest) throw Object.assign(new Error('Mã yêu cầu đã được dùng với nội dung chứng từ khác.'), { status: 409, statusCode: 409, code: 'STOCK_REQUEST_CONFLICT' });
    if (!previous.document_id) throw new Error('Yêu cầu trước chưa hoàn tất. Vui lòng gửi lại.');
    return { replay: true, documentId: previous.document_id, result: previous.result };
  }
  await StockRequest.create([{ ...filter, digest }], { session: p.session });
  return { replay: false };
}
async function finishStockRequest(p) {
  const { key, filter } = input(p);
  if (!key) return;
  if (!p.documentId) throw new Error('Thiếu chứng từ kết quả để lưu mã yêu cầu.');
  await StockRequest.updateOne(filter, { $set: { document_id: String(p.documentId), result: p.result } }, { session: p.session });
}
module.exports = { beginStockRequest, finishStockRequest, lookupStockRequest };
