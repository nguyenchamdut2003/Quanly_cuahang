// Opt-in fence reuse ONLY for a purchase-return transaction attempt. The
// callback is re-entered by the driver on retry, with a brand-new context.
const { AsyncLocalStorage } = require('node:async_hooks');
const { performance } = require('node:perf_hooks');
const contexts = new AsyncLocalStorage();
const ref = value => String(value && value._id || value || '');
function context(session) {
  const ctx = contexts.getStore();
  return ctx && ctx.open && ctx.session === session && session?.inTransaction() ? ctx : null;
}
function mapFor(ctx, connection) {
  if (!ctx.maps.has(connection)) ctx.maps.set(connection, new Map());
  return ctx.maps.get(connection);
}
function cachedFence(session, connection, model, id, predicate = () => true, readOnly = false) {
  const ctx = context(session);
  const entry = ctx && mapFor(ctx, connection).get(model + ':' + ref(id));
  if (!entry || !predicate(entry.doc, entry.proof)) return null;
  const counts = readOnly ? ctx.readHits : ctx.hits;
  counts[model] = (counts[model] || 0) + 1;
  return entry.doc;
}
function rememberFence(session, connection, model, id, doc, proof = {}) {
  const ctx = context(session);
  if (ctx && doc) {
    mapFor(ctx, connection).set(model + ':' + ref(id), { doc, proof });
    ctx.writes[model] = (ctx.writes[model] || 0) + 1;
  }
  return doc;
}
async function phase(session, name, fn) {
  const ctx = context(session);
  if (!ctx) return fn();
  const t = performance.now();
  try { return await fn(); }
  finally { ctx.phases[name] = (ctx.phases[name] || 0) + performance.now() - t; }
}
async function runReturnTransaction(session, work, label = 'return') {
  const start = performance.now();
  let attempt = 0, lastEnd = start;
  try {
    return await session.withTransaction(async () => {
      const ctx = { session, open: true, maps: new Map(), hits: {}, readHits: {}, writes: {}, phases: {} };
      const t = performance.now();
      attempt++;
      try { return await contexts.run(ctx, work); }
      finally {
        ctx.open = false;
        lastEnd = performance.now();
        console.info('[PERF][TRA_HANG_NHAP]', JSON.stringify({ label, attempt,
          work_ms: Math.round(lastEnd - t), phases_ms: Object.fromEntries(Object.entries(ctx.phases).map(([k,v]) => [k, Math.round(v)])),
          fence_writes: ctx.writes, fence_reused: ctx.hits, scope_reads_reused: ctx.readHits }));
      }
    });
  } finally {
    console.info('[PERF][TRA_HANG_NHAP]', JSON.stringify({ label, attempts: attempt,
      transaction_ms: Math.round(performance.now() - start), after_last_attempt_ms: Math.round(performance.now() - lastEnd) }));
  }
}
module.exports = { cachedFence, rememberFence, runReturnTransaction, phase };
