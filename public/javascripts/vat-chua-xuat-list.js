/* Trang danh sách phiếu Xuất vật chứa thủ công.
 * Tái sử dụng POST /vat-chua/xuat và GET/POST /vat-chua/xuat/:id/edit.
 * Không tự thay đổi tồn kho hay công nợ trong trình duyệt.
 */
(function () {
  'use strict';
  const byId = id => document.getElementById(id);
  const formOverlay = byId('xvcFormOverlay');
  const detailOverlay = byId('xvcDetailOverlay');
  const form = byId('xvcCreateForm');
  if (!formOverlay || !form) return;
  const submit = byId('xvcSubmit');
  const errorEl = byId('xvcFormError');
  const partnerType = byId('xvcPartnerType');
  const customer = byId('xvcCustomerId');
  const supplier = byId('xvcSupplierId');
  const vc = byId('xvcVatChuaId');
  const qty = byId('xvcQty');
  const cash = byId('xvcCash');
  const transfer = byId('xvcTransfer');
  const cashBook = byId('xvcCashBook');
  const bankBook = byId('xvcBankBook');
  let editId = '';
  let editOriginalVatChuaId = '';
  let editOriginalQty = 0;
  let cacheCash = null;
  let cacheBank = null;

  let documents = [];
  try { documents = JSON.parse(byId('xvcDocumentsData').textContent || '[]'); }
  catch (_) { documents = []; }

  const number = value => Math.max(0, Number(value) || 0);
  const money = value => Math.round(number(value)).toLocaleString('vi-VN') + ' VNĐ';
  const fmtNumber = value => number(value).toLocaleString('vi-VN');
  const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, c => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[c]));

  function showError(message) {
    errorEl.textContent = String(message || '');
    errorEl.hidden = !message;
  }
  function closeAll() {
    formOverlay.hidden = true;
    detailOverlay.hidden = true;
    document.body.style.removeProperty('overflow');
    showError('');
  }
  document.querySelectorAll('[data-xvc-close]').forEach(btn => btn.addEventListener('click', closeAll));
  // Keep the create/edit form open until its X or Cancel button is used.
  detailOverlay.addEventListener('click', event => {
    if (event.target === detailOverlay && formOverlay.hidden) closeAll();
  });
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && formOverlay.hidden && !detailOverlay.hidden) closeAll();
  });
  function showOverlay(overlay) {
    closeAll();
    overlay.hidden = false;
    document.body.style.overflow = 'hidden';
  }

  function togglePartner() {
    const isCustomer = partnerType.value === 'khach_hang';
    const isSupplier = partnerType.value === 'nha_cung_cap';
    byId('xvcCustomerField').hidden = !isCustomer;
    byId('xvcSupplierField').hidden = !isSupplier;
    customer.disabled = !isCustomer;
    supplier.disabled = !isSupplier;
    if (!isCustomer) customer.value = '';
    if (!isSupplier) supplier.value = '';
  }
  partnerType.addEventListener('change', togglePartner);

  function selectedStock() {
    const opt = vc.selectedOptions && vc.selectedOptions[0];
    const stock = opt ? number(opt.dataset.stock) : 0;
    return stock + (editId && editOriginalVatChuaId === vc.value ? editOriginalQty : 0);
  }
  function estimatedTotal() {
    const opt = vc.selectedOptions && vc.selectedOptions[0];
    return Math.round((opt ? number(opt.dataset.cost) : 0) * Math.floor(number(qty.value)));
  }
  function redraw() {
    byId('xvcStockHint').textContent = vc.value ? 'Tồn khả dụng: ' + fmtNumber(selectedStock()) : 'Tồn khả dụng: —';
    const total = estimatedTotal();
    byId('xvcEstimatedTotal').textContent = money(total);
    byId('xvcDebt').textContent = money(Math.max(total - number(cash.value) - number(transfer.value), 0));
    cashBook.disabled = !(number(cash.value) > 0);
    bankBook.disabled = !(number(transfer.value) > 0);
    if (cashBook.disabled) cashBook.value = '';
    if (bankBook.disabled) bankBook.value = '';
  }
  [vc, qty, cash, transfer].forEach(input => input.addEventListener('input', redraw));

  async function fetchJson(url, options) {
    const response = await fetch(url, {
      credentials: 'same-origin',
      headers: { 'Accept': 'application/json', 'X-Requested-With': 'XMLHttpRequest',
        ...(options && options.headers ? options.headers : {}) },
      ...options
    });
    let body;
    try { body = await response.json(); }
    catch (_) { throw new Error('Máy chủ không trả về dữ liệu JSON hợp lệ.'); }
    if (!response.ok || !body || !body.success) {
      throw new Error(body && body.message ? body.message : 'Không xử lý được phiếu xuất.');
    }
    return body;
  }
  async function getCashBooks(type) {
    const json = await fetchJson('/api/so-quy/active?loai_so_quy=' + encodeURIComponent(type));
    return (Array.isArray(json.items) ? json.items : []).filter(item =>
      String(item.loai_so_quy || '') === type && String(item.trang_thai || 'active') === 'active'
    );
  }
  function renderBookOptions(select, items, label) {
    select.replaceChildren();
    select.add(new Option(label, ''));
    items.forEach(item => {
      const bank = item.thong_tin_ngan_hang || {};
      const labelText = [bank.ten_ngan_hang, bank.so_tai_khoan].filter(Boolean).join(' - ') || item.ten_so_quy || 'Sổ quỹ';
      select.add(new Option(labelText, String(item._id)));
    });
    const defaults = items.filter(item => item.mac_dinh);
    if (defaults.length === 1) select.value = String(defaults[0]._id);
    else if (!defaults.length && items.length === 1) select.value = String(items[0]._id);
  }
  async function loadBooks() {
    try {
      if (!cacheCash) cacheCash = await getCashBooks('tien_mat');
      if (!cacheBank) cacheBank = await getCashBooks('chuyen_khoan');
      renderBookOptions(cashBook, cacheCash, 'Chọn sổ tiền mặt');
      renderBookOptions(bankBook, cacheBank, 'Chọn tài khoản chuyển khoản');
    } catch (err) {
      showError('Không tải được sổ quỹ: ' + err.message + '. Chỉ xuất không thu tiền hoặc thử lại.');
    }
    redraw();
  }
  function resetFields() {
    form.reset();
    editId = '';
    editOriginalVatChuaId = '';
    editOriginalQty = 0;
    cash.value = '0'; transfer.value = '0';
    byId('xvcPaymentBlock').hidden = false;
    byId('xvcFormTitle').textContent = 'Xuất vật chứa';
    submit.textContent = 'Xuất vật chứa';
    submit.disabled = false;
    togglePartner();
    redraw();
    showError('');
  }
  byId('xvcCreateBtn').addEventListener('click', async () => {
    resetFields();
    showOverlay(formOverlay);
    await loadBooks();
  });

  async function openEdit(id) {
    resetFields();
    showOverlay(formOverlay);
    showError('Đang tải phiếu xuất...');
    try {
      const json = await fetchJson('/vat-chua/xuat/' + encodeURIComponent(id) + '/edit');
      const data = json.data || {};
      if (data.edit_mode !== 'manual_export') throw new Error('Chỉ sửa phiếu xuất thủ công.');
      editId = String(data._id || id);
      editOriginalVatChuaId = String(data.vat_chua_id || '');
      editOriginalQty = number(data.so_luong);
      partnerType.value = data.doi_tuong_type === 'khach_hang' ? 'khach_hang' : 'nha_cung_cap';
      togglePartner();
      if (partnerType.value === 'khach_hang') customer.value = data.khach_hang_id || '';
      else supplier.value = data.nha_cung_cap_id || '';
      vc.value = data.vat_chua_id || '';
      qty.value = data.so_luong || '';
      byId('xvcNote').value = data.ghi_chu || '';
      byId('xvcPaymentBlock').hidden = true; // API sửa hiện tại không nhận thanh toán bổ sung
      byId('xvcFormTitle').textContent = 'Sửa phiếu ' + (data.ma_xuat_vat_chua || '');
      submit.textContent = 'Lưu thay đổi';
      redraw(); showError('');
    } catch (err) { showError(err.message); submit.disabled = true; }
  }

  function detailLine(label, value) {
    return '<div class="xvc-detail-row"><span>' + escapeHtml(label) + '</span><strong>' + escapeHtml(value) + '</strong></div>';
  }
  function openDetail(id) {
    const doc = documents.find(item => String(item._id) === id);
    if (!doc) return;
    byId('xvcDetailTitle').textContent = 'Phiếu ' + (doc.ma_xuat_vat_chua || '');
    const items = Array.isArray(doc.items) ? doc.items : [];
    let html = detailLine('Mã phiếu', doc.ma_xuat_vat_chua || '—') +
      detailLine('Đối tượng', doc.doi_tuong_ten || '—') +
      detailLine('Loại đối tượng', doc.doi_tuong_type === 'nha_cung_cap' ? 'Nhà cung cấp' : 'Khách hàng') +
      detailLine('Trạng thái', doc.trang_thai === 'cancelled' ? 'Đã hủy' : 'Đã xuất');
    items.forEach((line, index) => {
      html += detailLine('Vật chứa ' + (index + 1),
        [line.ma_vat_chua, line.ten_vat_chua].filter(Boolean).join(' - '));
      html += detailLine('Số lượng', fmtNumber(line.so_luong));
      html += detailLine('Giá vốn', money(line.gia_von));
      html += detailLine('Thành tiền', money(line.thanh_tien));
    });
    html += detailLine('Tổng số lượng', fmtNumber(doc.tong_so_luong));
    html += detailLine('Tổng giá trị', money(doc.tong_tien));
    html += detailLine('Ghi chú', doc.ghi_chu || '—');
    byId('xvcDetailBody').innerHTML = html;
    showOverlay(detailOverlay);
  }
  document.addEventListener('click', event => {
    const edit = event.target.closest('[data-xvc-edit]');
    const detail = event.target.closest('[data-xvc-detail]');
    if (edit) openEdit(edit.dataset.xvcEdit);
    if (detail) openDetail(detail.dataset.xvcDetail);
  });

  form.addEventListener('submit', async event => {
    event.preventDefault();
    showError('');
    const qtyInt = Math.floor(number(qty.value));
    const customerId = partnerType.value === 'khach_hang' ? customer.value : '';
    const supplierId = partnerType.value === 'nha_cung_cap' ? supplier.value : '';
    if (!customerId && !supplierId) return showError('Vui lòng chọn khách hàng hoặc nhà cung cấp.');
    if (!vc.value) return showError('Vui lòng chọn vật chứa.');
    if (qtyInt <= 0 || qtyInt !== Number(qty.value)) return showError('Số lượng xuất phải là số nguyên dương.');
    if (qtyInt > selectedStock()) return showError('Số lượng xuất vượt tồn khả dụng: ' + fmtNumber(selectedStock()));
    const payload = {
      khach_hang_id: customerId, nha_cung_cap_id: supplierId,
      vat_chua_id: vc.value, so_luong: qtyInt,
      ghi_chu: byId('xvcNote').value.trim()
    };
    if (!editId) {
      const total = estimatedTotal();
      const cashAmount = number(cash.value);
      const transferAmount = number(transfer.value);
      if (!Number.isInteger(cashAmount) || !Number.isInteger(transferAmount)) return showError('Số tiền phải là số nguyên không âm.');
      if (cashAmount + transferAmount > total) return showError('Tiền thu vượt tổng giá trị dự kiến.');
      if (cashAmount && !cashBook.value) return showError('Vui lòng chọn sổ tiền mặt.');
      if (transferAmount && !bankBook.value) return showError('Vui lòng chọn tài khoản chuyển khoản.');
      payload.payment_v2 = '1';
      payload.chi_tiet_thanh_toan = {
        tien_mat: cashAmount, so_quy_tien_mat_id: cashBook.value,
        chuyen_khoan: transferAmount, so_quy_chuyen_khoan_id: bankBook.value,
        tien_tra_khach: 0
      };
    }
    const url = editId ? '/vat-chua/xuat/' + encodeURIComponent(editId) + '/edit' : '/vat-chua/xuat';
    submit.disabled = true;
    submit.textContent = editId ? 'Đang lưu...' : 'Đang xuất...';
    try {
      await fetchJson(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      window.location.assign('/vat-chua/xuat?status=all');
    } catch (err) {
      showError(err.message);
      submit.disabled = false;
      submit.textContent = editId ? 'Lưu thay đổi' : 'Xuất vật chứa';
    }
  });
})();
