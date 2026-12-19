'use strict';
(() => {
  const main = document.querySelector('[data-vcm-page]');
  if (!main) return;
  main.addEventListener('click', event => {
    const button = event.target.closest('[data-vcm-detail]');
    if (!button) return;
    const row = document.getElementById(button.dataset.vcmDetail);
    if (!row) return;
    row.hidden = !row.hidden;
    main.querySelectorAll('[data-vcm-detail]').forEach(b => { if (b.dataset.vcmDetail === row.id) b.setAttribute('aria-expanded', String(!row.hidden)); });
  });
  const dialog = document.getElementById('vcmCreateDialog');
  if (!dialog) return;
  const form = document.getElementById('vcmCreateForm');
  const open = main.querySelector('[data-vcm-open]');
  const save = form.querySelector('[data-vcm-save]');
  const error = form.querySelector('[data-vcm-error]');
  const search = form.querySelector('[data-vcm-container-search]');
  const lines = Array.from(form.querySelectorAll('[data-vcm-line]'));
  const stocktake = main.dataset.vcmPage === 'kiem-kho';
  const fmt = n => Number(n).toLocaleString('vi-VN');
  let saving = false;
  function showError(message) { error.textContent = message; error.hidden = !message; }
  function summary() {
    let inc = 0, dec = 0, value = 0;
    for (const line of lines) {
      const n = Number(line.querySelector('[data-vcm-qty]').value), stock = Number(line.dataset.stock);
      if (stocktake) { const diff = n - stock; line.querySelector('[data-vcm-diff]').textContent = (diff > 0 ? '+' : '') + fmt(diff); if (diff > 0) inc += diff; else dec -= diff; }
      else { dec += n; value += n * Number(line.querySelector('[data-vcm-cost]').value); }
    }
    form.querySelector('[data-vcm-summary]').textContent = stocktake ? `Tăng: ${fmt(inc)} — Giảm: ${fmt(dec)}` : `Tổng số lượng hủy: ${fmt(dec)} — Giá trị: ${fmt(value)}`;
  }
  function filterRows() {
    const q = search.value.trim().toLocaleLowerCase('vi');
    lines.forEach(line => { line.hidden = !line.dataset.search.toLocaleLowerCase('vi').includes(q); });
  }
  function close() { if (!saving) { dialog.hidden = true; open.focus(); } }
  open.addEventListener('click', () => { form.reset(); filterRows(); showError(''); summary(); dialog.hidden = false; search.focus(); });
  dialog.addEventListener('click', e => { if (e.target === dialog || e.target.closest('[data-vcm-close]')) close(); });
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && !dialog.hidden) close(); });
  search.addEventListener('input', filterRows);
  form.addEventListener('input', summary);
  form.addEventListener('submit', async e => {
    e.preventDefault(); if (saving || !form.reportValidity()) return;
    showError('');
    const items = [];
    for (const line of lines) {
      const n = Number(line.querySelector('[data-vcm-qty]').value), stock = Number(line.dataset.stock);
      if (!Number.isSafeInteger(n) || n < 0 || (!stocktake && n > stock)) { showError('Số lượng không hợp lệ hoặc vượt tồn kho.'); return; }
      if (stocktake ? n === stock : n === 0) continue;
      const cost = stocktake ? Number(line.dataset.cost) : Number(line.querySelector('[data-vcm-cost]').value);
      if (!Number.isFinite(cost) || cost < 0) { showError('Giá vốn không hợp lệ.'); return; }
      items.push({ vat_chua_id: line.dataset.id, gia_von: cost, expected_stock: stock,
        ...(stocktake ? { so_luong_thuc_te: n } : { so_luong: n }) });
    }
    if (!items.length) { showError(stocktake ? 'Không có chênh lệch cần cân bằng.' : 'Vui lòng nhập số lượng xuất hủy.'); return; }
    const note = form.elements.note.value.trim();
    if (!stocktake && !note) { showError('Vui lòng nhập lý do hủy.'); return; }
    saving = true; save.disabled = true;
    try {
      const response = await fetch('/vat-chua/' + main.dataset.vcmPage, { method: 'POST', credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ items, expected_store_id: main.dataset.storeId, ...(stocktake ? { ghi_chu: note } : { ly_do_huy: note }) }) });
      const result = await response.json();
      if (!response.ok || !result.success) throw new Error(result.message || 'Không lưu được chứng từ.');
      // Return to the unfiltered newest list; do not resubmit writes.
      const feedback = main.querySelector('[data-vcm-feedback]');
      feedback.textContent = result.message || 'Đã ghi nhận chứng từ.';
      feedback.hidden = false;
      location.assign('/vat-chua/' + main.dataset.vcmPage);
    } catch (err) { showError(err.message + ' Nếu mất kết nối, hãy tải lại danh sách để kiểm tra trước khi gửi lại.'); saving = false; save.disabled = false; }
  });
})();
