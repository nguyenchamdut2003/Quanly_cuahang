// Cùng công thức cho màn hình trả hàng và máy chủ. Không nhân ngược đơn giá hiển thị.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.KVReturnAmount = factory();
})(this, function () {
  'use strict';
  // Cùng độ chính xác với stockQuantity (kg, lít...). Tránh 0.1 + 0.2 > 0.3.
  const units = qty => Math.round(Number(qty) * 1000000);

  // Chỉ chuyển thành đồng ở mốc lũy kế. Hai lần trả liền kề dùng chung một mốc.
  function portion(total, part, whole) {
    if (part <= 0 || whole <= 0) return 0;
    if (part >= whole) return total;
    // Giữ phần lẻ của hóa đơn có giá theo cân hoặc giảm theo phần trăm.
    if (!Number.isInteger(total)) return total * (part / whole);
    if (Number.isSafeInteger(total) && Number.isSafeInteger(part) && Number.isSafeInteger(whole)) {
      const divisor = BigInt(whole);
      return Number((BigInt(total) * BigInt(part) + divisor / 2n) / divisor);
    }
    return Math.round(total * part / whole);
  }

  function amount(price, quantity, override) {
    const sold = units(price.sold);
    const prior = units(price.returned);
    const end = Math.min(sold, prior + units(quantity));
    // Nếu phiếu cũ đã tính theo giá gốc, không hoàn lại phần đã trả thừa.
    const used = Math.max(price.used, portion(price.net, prior, sold));
    const limit = Math.max(0, portion(price.net, end, sold) - used);
    if (override == null) return limit;
    return Math.min(limit, Math.max(0, override * quantity));
  }
  return { units, portion, amount };
});
