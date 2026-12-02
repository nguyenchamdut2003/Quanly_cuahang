// Deliberately does not load dotenv, db.model's application connection, or a
// default URI. The operator must name both the database and the stock scope.
const fs = require('node:fs');
const mongoose = require('mongoose');

function argument(name) {
  const index = process.argv.indexOf('--' + name);
  return index >= 0 ? process.argv[index + 1] : '';
}

async function main() {
  if (process.argv.includes('--help')) {
    console.log('FIFO_MONGO_URI=<explicit target URI> node scripts/reconcile-fifo.js --store <id> --warehouse <id> --product <id> [--out <report.json>]');
    console.log('Default: read-only dry-run. Apply requires --apply --confirm-database <database> --digest <dry-run digest>.');
    return;
  }
  const uri = process.env.FIFO_MONGO_URI;
  if (!uri) throw new Error('Thiếu FIFO_MONGO_URI. Script không dùng MONGO_URI của ứng dụng.');
  const scope = { cua_hang_id: argument('store'), kho_id: argument('warehouse'), hang_hoa_id: argument('product') };
  for (const [key, value] of Object.entries(scope)) if (!mongoose.isObjectIdOrHexString(value)) throw new Error('Thiếu hoặc sai ' + key);
  const applying = process.argv.includes('--apply');
  // Register models on this explicitly connected instance without invoking
  // the application's eager connection or startup migrations.
  const dbPath = require.resolve('../models/db.model');
  require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: { mongoose } };
  mongoose.set('autoIndex', false);
  mongoose.set('autoCreate', false);
  await mongoose.connect(uri, { serverSelectionTimeoutMS: 10000, autoIndex: false, autoCreate: false });
  try {
    const actualDatabase = mongoose.connection.name;
    if (applying && (!argument('confirm-database') || argument('confirm-database') !== actualDatabase)) {
      throw new Error('Áp dụng yêu cầu --confirm-database khớp chính xác tên database.');
    }
    require('../models/kiot.model');
    const fifoModels = require('../models/fifo.model');
    const reconciliation = require('../services/fifoReconciliation.service');
    let report;
    if (applying) {
      // Index creation is an explicit apply action; dry-run never creates
      // collections/indexes or writes any existing stock/history documents.
      for (const model of Object.values(fifoModels)) if (model && typeof model.createIndexes === 'function') await model.createIndexes();
      report = await reconciliation.applyFifoHistory(scope, { expectedDigest: argument('digest') });
    } else {
      const [plan, existing] = await Promise.all([reconciliation.inspectFifoHistory(scope), reconciliation.inspectExistingFifo(scope)]);
      report = { ...plan, safe_to_apply: plan.safe_to_apply && !existing.initialized, existing_fifo: existing,
        ...(existing.initialized ? { apply_blocked_reason: 'Sổ FIFO đã khởi tạo; chỉ đối soát, không ghi đè hoặc tính lại phân bổ đã có.' } : {}) };
    }
    const output = JSON.stringify({ mode: applying ? 'apply' : 'dry-run', database: actualDatabase, ...report }, null, 2);
    if (argument('out')) fs.writeFileSync(argument('out'), output + '\n', 'utf8');
    console.log(output);
    if (!applying && !report.safe_to_apply) process.exitCode = 2;
  } finally { await mongoose.disconnect(); }
}

main().catch(error => { console.error(error.message); if (error.issues) console.error(JSON.stringify(error.issues, null, 2)); process.exitCode = 1; });
