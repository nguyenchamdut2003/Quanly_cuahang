'use strict';
const series = Object.freeze({tang: {key:'phieu_tang_noi_bo',prefix:'TNB'}, giam: {key:'phieu_giam_noi_bo',prefix:'GNB'}});
function getSeries(direction) {
  if (!Object.hasOwn(series,direction)) throw new Error('Loại giao dịch nội bộ không hợp lệ.');
  return series[direction];
}
function formatCode(direction, seq) {
  if (!Number.isSafeInteger(seq) || seq <= 0) throw new Error('Bộ đếm mã phiếu nội bộ không hợp lệ.');
  return getSeries(direction).prefix + String(seq).padStart(6,'0');
}
async function nextCode(direction, session, counter = require('../models/kiot.model').Counter) {
  if (!session || !session.inTransaction()) throw new Error('Cấp mã phiếu nội bộ cần transaction.');
  const {key} = getSeries(direction);
  const row = await counter.findOneAndUpdate({_id:key},{$inc:{seq:1}},{upsert:true,returnDocument:'after',session});
  return formatCode(direction,row?.seq);
}
module.exports={getSeries,formatCode,nextCode};
