'use strict';

const { allocateInvoice, splitValue } = require('../utils/invoiceGoods');
const { units, amount } = require('../public/javascripts/return-amount');
const { stockQuantity } = require('../utils/stockQuantity');
const id = v => String(v?._id || v || '');
const invalid = (message, code = 400) => Object.assign(new Error(message), { status: code, statusCode: code });

function candidates(lines, item) {
  const sourceId = id(item.ct_hoa_don_id);
  const product = id(item.hang_hoa_id);
  const lot = id(item.lo_hang_id);
  return lines.filter(row => (sourceId ? id(row._id) === sourceId : product === id(row.hang_hoa_id))
    && (!product || product === id(row.hang_hoa_id))
    && (!lot || !row.lo_hang_id || lot === id(row.lo_hang_id)));
}

// Phân bổ trên toàn hóa đơn trước khi lọc hàng đã trả hết, kể cả dòng chia nhiều lô.
function returnLines(invoice, items, history, expand) {
  const lines = allocateInvoice(invoice, items).flatMap(line => {
    const lots = expand([line]);
    const totals = splitValue(line.net, lots.map(lot => units(lot.so_luong)));
    return lots.map((lot, i) => ({
      ...lot,
      return_price: { sold: Number(lot.so_luong), net: totals[i], returned: 0, used: 0 }
    }));
  });
  // Ưu tiên phiếu ghi rõ dòng gốc. Dòng cũ chỉ có mã hàng/lô được trừ đúng một lần.
  const old = [...history].sort((a,b) => Number(!!b.ct_hoa_don_id) - Number(!!a.ct_hoa_don_id));
  for (const past of old) {
    if (past.loai_dong === 'hang_doi') continue;
    let left = units(past.so_luong);
    let value = Number(past.thanh_tien ?? (past.don_gia * past.so_luong));
    for (const line of candidates(lines, past)) {
      const p = line.return_price;
      const take = Math.min(left, units(p.sold) - units(p.returned));
      if (take <= 0) continue;
      const share = portionOfHistory(value, take, left, p);
      p.returned = (units(p.returned) + take) / 1000000;
      p.used += share;
      value -= share;
      left -= take;
      if (!left) break;
    }
    if (left > 0) throw invalid('Dữ liệu trả trước không khớp với hóa đơn. Vui lòng đối chiếu phiếu trả cũ.', 409);
  }
  return lines.map(line => {
    const p = line.return_price;
    const remaining = (units(p.sold) - units(p.returned)) / 1000000;
    return { ...line, so_luong_da_tra: p.returned, so_luong_con_lai: remaining, so_luong: remaining };
  }).filter(line => line.so_luong > 0);
}

function portionOfHistory(value, take, left, price) {
  if (!Number.isFinite(value)) return amount(price, take / 1000000);
  return take === left ? value : value * take / left;
}

// Không lấy đơn giá, chiết khấu hay thành tiền do trình duyệt gửi làm căn cứ hoàn.
function priceReturn(invoice, items, history, requested, expand) {
  const lines = returnLines(invoice, items, history, expand);
  const seen = new Set();
  return requested.map(item => {
    const matches = candidates(lines, item);
    if (matches.length !== 1) throw invalid('Vui lòng chọn lại đúng dòng hàng và lô còn có thể trả trên hóa đơn.');
    const source = matches[0];
    if (seen.has(source)) throw invalid('Trùng dòng trả hàng. Vui lòng gộp số lượng trên cùng một dòng.');
    seen.add(source);
    let qty;
    try { qty = stockQuantity(item.so_luong, { allowZero: false }); }
    catch (err) { throw invalid(err.message); }
    if (qty > source.so_luong_con_lai) throw invalid('Số lượng trả vượt quá số lượng còn có thể trả.');
    if (item.don_gia_tra != null && (!Number.isSafeInteger(item.don_gia_tra) || item.don_gia_tra < 0)) {
      throw invalid('Đơn giá trả không hợp lệ.');
    }
    const value = amount(source.return_price, qty, item.don_gia_tra);
    return {
      ...item, ct_hoa_don_id: source._id, hang_hoa_id: source.hang_hoa_id,
      lo_hang_id: source.lo_hang_id || item.lo_hang_id, invoiceLine: source,
      so_luong: qty, don_gia: value / qty, thanh_tien: value
    };
  });
}

module.exports = { returnLines, priceReturn };
