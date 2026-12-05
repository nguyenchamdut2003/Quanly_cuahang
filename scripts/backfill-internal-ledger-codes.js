'use strict';
// Dừng toàn bộ tiến trình ghi DB, sao lưu trước khi chạy --apply.
const mongoose = require('mongoose');
const {getSeries,formatCode,nextCode} = require('../services/internalLedgerCode.service');
const directions=['tang','giam'];
const missing = { $or: [{ma_phieu:{$exists:false}},{ma_phieu:null},{ma_phieu:''}] };
function inspectRows(rows) {
  const maxima={tang:0,giam:0}, pending=[], seen=new Set();
  for(const row of rows) {
    const direction=row.loai_giao_dich;
    const {prefix}=getSeries(direction);
    const code=row.ma_phieu;
    if(code==null || code==='') {pending.push(row);continue;}
    const seq=typeof code==='string' && code.startsWith(prefix) ? Number(code.slice(prefix.length)) : NaN;
    if(!Number.isSafeInteger(seq) || seq<=0 || formatCode(direction,seq)!==code || seen.has(code)) throw new Error(`Mã phiếu không hợp lệ hoặc trùng: ${row._id}`);
    seen.add(code);maxima[direction]=Math.max(maxima[direction],seq);
  }
  return {maxima,pending};
}
async function main() {
  require('dotenv').config();
  if(!process.env.MONGO_URI) throw new Error('Thiếu MONGO_URI trong .env');
  const apply=process.argv.includes('--apply');
  await mongoose.connect(process.env.MONGO_URI,{autoIndex:false,autoCreate:false});
  try {
    const db=mongoose.connection.db, ledger=db.collection('giao_dich_so_quy_noi_bo'), counter=db.collection('counters');
    const rows=await ledger.find({}, {projection:{_id:1,ma_phieu:1,loai_giao_dich:1,ngay_giao_dich:1}}).sort({ngay_giao_dich:1,_id:1}).toArray();
    const {maxima,pending}=inspectRows(rows);
    // Validate counters before writing. A counter can be ahead after cancellations; never reset it.
    for(const direction of directions) {
      const current=await counter.findOne({_id:getSeries(direction).key});
      if(current && (!Number.isSafeInteger(current.seq)||current.seq<0)) throw new Error('Bộ đếm nội bộ không hợp lệ: '+getSeries(direction).key);
    }
    console.log(`[MA_PHIEU_NOI_BO] ${pending.length} giao dịch chưa có mã; tổng ${rows.length}.`);
    if(!apply) { console.log('Chỉ kiểm tra, chưa ghi dữ liệu. Dùng --apply để cấp mã.'); return; }
    // Empty strings are not expected in the old schema; normalize only the missing-code field
    // so the partial unique index can be installed even with several empty strings.
    await ledger.updateMany({ma_phieu:''},{$unset:{ma_phieu:''}});
    await ledger.createIndex({ma_phieu:1},{unique:true,partialFilterExpression:{ma_phieu:{$type:'string'}},name:'uq_internal_receipt_code'});
    for(const direction of directions) await counter.updateOne({_id:getSeries(direction).key},{$max:{seq:maxima[direction]}},{upsert:true});
    let count=0;
    const session=await mongoose.startSession();
    try {
      for(let i=0;i<pending.length;i+=100) {
        const batch=pending.slice(i,i+100);
        await session.withTransaction(async()=>{
          for(const row of batch) {
            const filter={_id:row._id,loai_giao_dich:row.loai_giao_dich,...missing};
            if(!await ledger.findOne(filter,{session,projection:{_id:1}})) throw new Error('Dữ liệu đã thay đổi; dừng toàn bộ tiến trình ghi trước khi chạy lại.');
            const code=await nextCode(row.loai_giao_dich,session,counter);
            const result=await ledger.updateOne(filter,{$set:{ma_phieu:code}},{session});
            if(result.matchedCount!==1) throw new Error('Không cấp được mã cho '+row._id);
          }
        });
        count+=batch.length;
      }
    } finally {await session.endSession();}
    console.log(`[MA_PHIEU_NOI_BO] Đã cấp ${count} mã. Chạy lại không --apply để kiểm tra.`);
  } finally {await mongoose.disconnect();}
}
if(require.main===module) main().catch(e=>{console.error('[MA_PHIEU_NOI_BO] DỪNG:',e.message);process.exitCode=1;});
module.exports={inspectRows};
