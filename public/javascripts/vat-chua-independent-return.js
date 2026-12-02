(function () {
  'use strict';
  const esc = value => String(value == null ? '' : value).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmt = n => Number(n || 0).toLocaleString('vi-VN');
  const root = '/vat-chua/api/returns';
  const requestKey = () => typeof crypto.randomUUID === 'function' ? crypto.randomUUID() : [...crypto.getRandomValues(new Uint8Array(24))].map(n => n.toString(16).padStart(2, '0')).join('');
  let overlay, state, form;
  async function api(url, payload) {
    const response = await fetch(url, payload ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) } : {});
    const result = await response.json();
    if (!response.ok || !result.success) throw new Error(result.message || 'Không thực hiện được nghiệp vụ vật chứa.');
    return result.data;
  }
  const title = direction => direction === 'supplier' ? 'Trả vật chứa cho NCC' : 'Nhận vật chứa khách trả';
  const params = options => new URLSearchParams(Object.entries(options).filter(([, v]) => v != null && v !== ''));
  const matchesSource = (row, options) => !options.sourceId || row.source_id === options.sourceId
    || options.sourceType === 'don_hang' && row.don_hang_id === options.sourceId
    || options.sourceType === 'hoa_don' && row.hoa_don_id === options.sourceId;
  function allocationTable(rows, editable) {
    return `<div class="table-wrap"><table class="admin-table kv-table-text"><thead><tr><th>Chứng từ nguồn / lần giao</th><th>Vật chứa</th><th>Đã nhận/giao</th><th>Đã trả</th><th>Còn lại</th>${editable ? '<th>Số lượng trả</th>' : '<th>Lịch sử trả</th>'}</tr></thead><tbody>${rows.map((r, i) => `<tr>
      <td>${r.source_href ? `<a class="table-code-link" href="${esc(r.source_href)}" target="_blank" rel="noopener">${esc(r.source_code || r.movement_code)}</a>` : esc(r.source_code || r.movement_code)}<br><small>${esc(r.movement_code)}</small></td>
      <td>${esc(r.ten_vat_chua)}${!r.reconciled ? `<p class="kv-form-error">${esc(r.warning)}</p>` : ''}</td><td>${fmt(r.original)}</td><td>${fmt(r.returned)}</td><td>${fmt(r.remaining)}</td>
      <td>${editable ? `<input class="kv-form-control" aria-label="Số lượng trả ${esc(r.source_code || r.movement_code)}" type="number" min="0" step="1" max="${r.remaining}" value="0" data-allocation="${i}" ${!r.reconciled || !r.remaining ? 'disabled' : ''}>`
        : r.history.map(h => `<a href="/vat-chua?${h.kind === 'nhap' ? 'nhap' : 'xuat'}_vat_chua=${encodeURIComponent(h.id)}">${esc(h.code)}</a>: ${fmt(h.quantity)}`).join('<br>') || '—'}</td></tr>`).join('') || '<tr><td colspan="6">Chưa có nguồn vật chứa thực tế để trả.</td></tr>'}</tbody></table></div>`;
  }
  function ensureModal() {
    if (overlay) return;
    overlay = document.createElement('div');
    overlay.className = 'modal-overlay'; overlay.setAttribute('role', 'dialog'); overlay.setAttribute('aria-modal', 'true'); overlay.setAttribute('aria-labelledby', 'vcIndependentTitle');
    overlay.innerHTML = `<div class="modal-content product-create-modal kv-ui-standard"><div class="modal-header"><h3 id="vcIndependentTitle" class="kv-modal-title"></h3><button type="button" class="modal-close" data-close-return aria-label="Đóng">×</button></div>
      <form class="modal-body product-form-body" id="vcIndependentForm"><div class="store-fields product-fields">
      <label class="kv-form-group"><span class="kv-form-label">Khách hàng / NCC</span><select class="kv-form-control" name="party" required></select></label>
      <label class="kv-form-group"><span class="kv-form-label">Kho nhận / trả</span><select class="kv-form-control" name="warehouse" required></select></label>
      <label class="kv-form-group"><span class="kv-form-label">Ngày thực hiện</span><input type="datetime-local" class="kv-form-control" name="date" required></label>
      <label class="kv-form-group"><span class="kv-form-label">Đơn giá giao dịch (nếu có)</span><input type="number" min="0" step="1" value="0" class="kv-form-control" name="price" required></label></div>
      <p class="kv-form-help">Nhập số lượng trả vào từng nguồn. Chỉ tính vật chứa đã thực giao/nhận. Tồn vật chứa được quản lý chung theo cửa hàng.</p>
      <div data-allocation-table></div><p class="kv-body-text" data-return-total>Tổng số lượng trả: 0</p>
      <label class="kv-form-group"><span class="kv-form-label">Ghi chú</span><textarea class="kv-form-control" name="note"></textarea></label>
      <label class="kv-form-label"><input type="checkbox" name="cashEnabled"> Ghi nhận Thu/Chi thực tế</label>
      <fieldset data-cash-fields hidden disabled><legend class="kv-section-title">Tiền thực hoàn</legend><div class="store-fields product-fields">
      <label class="kv-form-group"><span class="kv-form-label">Tiền mặt</span><input class="kv-form-control" type="number" min="0" step="1" name="cash" value="0"></label>
      <label class="kv-form-group"><span class="kv-form-label">Sổ tiền mặt</span><select class="kv-form-control" name="cashBook"></select></label>
      <label class="kv-form-group"><span class="kv-form-label">Chuyển khoản</span><input class="kv-form-control" type="number" min="0" step="1" name="transfer" value="0"></label>
      <label class="kv-form-group"><span class="kv-form-label">Sổ chuyển khoản</span><select class="kv-form-control" name="transferBook"></select></label></div>
      <label class="kv-form-label"><input type="checkbox" name="reconciled"> Tôi đã đối chiếu khoản thực hoàn với các khoản đã thanh toán/hoàn trước đây.</label></fieldset>
      <p class="kv-form-error" role="alert" data-return-error></p></form>
      <div class="modal-footer"><button type="button" class="btn btn-light" data-close-return>Đóng</button><button type="submit" form="vcIndependentForm" class="btn btn-primary" data-save-return>Xác nhận trả vật chứa</button></div></div>`;
    document.body.appendChild(overlay);
    form = overlay.querySelector('form');
    overlay.addEventListener('click', e => { if (e.target === overlay || e.target.closest('[data-close-return]')) { if (!state.saving) overlay.classList.remove('is-visible'); } });
    form.elements.party.addEventListener('change', () => { state.options.sourceId = ''; refreshModal().catch(showError); });
    form.elements.cashEnabled.addEventListener('change', () => {
      const fields = form.querySelector('[data-cash-fields]'); fields.hidden = !form.elements.cashEnabled.checked; fields.disabled = fields.hidden;
      if (fields.hidden) { form.elements.cash.value = '0'; form.elements.transfer.value = '0'; form.elements.reconciled.checked = false; }
    });
    form.addEventListener('input', () => {
      let qty = 0;
      form.querySelectorAll('[data-allocation]').forEach(el => {
        const n = Number(el.value); el.setCustomValidity(!Number.isSafeInteger(n) || n < 0 || n > Number(el.max) ? 'Số lượng trả vượt số còn lại hoặc không hợp lệ.' : ''); qty += n;
      });
      form.querySelector('[data-return-total]').textContent = 'Tổng số lượng trả: ' + fmt(qty) + ' — Giá trị giao dịch: ' + fmt(qty * Number(form.elements.price.value));
    });
    form.addEventListener('submit', save);
    document.addEventListener('keydown', e => { if (e.key === 'Escape' && state && !state.saving) overlay.classList.remove('is-visible'); });
  }
  function showError(error) { form.querySelector('[data-return-error]').textContent = error.message; }
  async function open(options) {
    ensureModal(); form.reset();
    state = { options: { ...options }, rows: [], requestKey: requestKey(), saving: false };
    overlay.querySelector('h3').textContent = title(options.direction);
    overlay.classList.add('is-visible');
    form.querySelector('[data-return-error]').textContent = '';
    form.querySelector('[data-allocation-table]').textContent = 'Đang tải nguồn vật chứa…';
    form.querySelector('[data-cash-fields]').hidden = true; form.querySelector('[data-cash-fields]').disabled = true;
    overlay.querySelector('[data-save-return]').disabled = true;
    try {
      const context = await api(root + '/context?' + params(options));
      form.elements.party.innerHTML = '<option value="">Chọn đối tượng</option>' + context.parties.map(p => `<option value="${esc(p._id)}">${esc(p.ten_ncc || p.ten_khach_hang || p.ma_ncc || p.ma_khach_hang)}</option>`).join('');
      form.elements.party.value = context.partyId || '';
      form.elements.warehouse.innerHTML = '<option value="">Chọn kho</option>' + context.warehouses.map(w => `<option value="${esc(w._id)}">${esc(w.ten_kho || w.ma_kho)}</option>`).join('');
      form.elements.warehouse.value = context.khoId || (context.warehouses.length === 1 ? context.warehouses[0]._id : '');
      for (const [field, kind] of [['cashBook', 'tien_mat'], ['transferBook', 'chuyen_khoan']]) {
        form.elements[field].innerHTML = '<option value="">Chọn sổ quỹ</option>' + context.books.filter(b => !b.loai_so_quy || b.loai_so_quy === kind).map(b => `<option value="${esc(b._id)}">${esc(b.ten_so_quy)}</option>`).join('');
      }
      const now = new Date(); form.elements.date.value = new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
      await refreshModal(); form.elements.party.focus();
    } catch (error) { showError(error); }
  }
  async function refreshModal() {
    state.rows = []; overlay.querySelector('[data-save-return]').disabled = true;
    if (!form.elements.party.value) { form.querySelector('[data-allocation-table]').textContent = 'Chọn đối tượng để xem nguồn.'; return; }
    const partyId = form.elements.party.value;
    const result = await api(root + '/balances?' + params({ direction: state.options.direction, partyId }));
    if (form.elements.party.value !== partyId) return;
    state.rows = result.rows.filter(r => matchesSource(r, state.options));
    form.querySelector('[data-allocation-table]').innerHTML = allocationTable(state.rows, true);
    overlay.querySelector('[data-save-return]').disabled = !state.rows.some(r => r.remaining && r.reconciled);
  }
  async function save(event) {
    event.preventDefault(); if (state.saving || !form.reportValidity()) return;
    const allocations = [...form.querySelectorAll('[data-allocation]')].filter(el => Number(el.value) > 0).map(el => ({
      movement_id: state.rows[Number(el.dataset.allocation)].movement_id, vat_chua_id: state.rows[Number(el.dataset.allocation)].vat_chua_id, so_luong: Number(el.value)
    }));
    if (!allocations.length) return showError(new Error('Vui lòng nhập số lượng trả vào chứng từ nguồn.'));
    if (form.elements.cashEnabled.checked && !form.elements.reconciled.checked) return showError(new Error('Vui lòng xác nhận đã đối chiếu tiền thực hoàn.'));
    state.saving = true; overlay.querySelector('[data-save-return]').disabled = true;
    const payload = { direction: state.options.direction, partyId: form.elements.party.value, kho_id: form.elements.warehouse.value,
      allocations, don_gia: Number(form.elements.price.value), ngay_thuc_hien: new Date(form.elements.date.value).toISOString(), ghi_chu: form.elements.note.value,
      ghi_nhan_thu_chi: form.elements.cashEnabled.checked, xac_nhan_doi_chieu: form.elements.reconciled.checked, request_key: state.requestKey,
      payment: { tien_mat: Number(form.elements.cash.value), chuyen_khoan: Number(form.elements.transfer.value), so_quy_tien_mat_id: form.elements.cashBook.value, so_quy_chuyen_khoan_id: form.elements.transferBook.value } };
    try {
      await api(root, payload); location.reload();
    } catch (error) { showError(error); state.saving = false; overlay.querySelector('[data-save-return]').disabled = false; }
  }
  async function loadPanel(panel) {
    if (panel.dataset.loading) return; panel.dataset.loading = '1';
    const options = { direction: panel.dataset.direction, partyId: panel.dataset.partyId, sourceType: panel.dataset.sourceType, sourceId: panel.dataset.sourceId };
    try {
      if (!options.partyId) { const context = await api(root + '/context?' + params(options)); options.partyId = context.partyId; }
      if (!options.partyId) throw new Error('Nguồn chưa có đối tượng để đối chiếu vật chứa.');
      const result = await api(root + '/balances?' + params({ direction: options.direction, partyId: options.partyId }));
      const rows = result.rows.filter(r => matchesSource(r, options));
      panel.innerHTML = `<h4 class="kv-section-title">Theo dõi trả vật chứa</h4><button type="button" class="btn btn-primary" data-vc-independent-return data-direction="${esc(options.direction)}" data-party-id="${esc(options.partyId)}" data-source-type="${esc(options.sourceType || '')}" data-source-id="${esc(options.sourceId || '')}">${title(options.direction)}</button>${allocationTable(rows, false)}
        <p class="kv-form-help">Lịch sử phiếu trả độc lập</p>${result.history.filter(h => !options.sourceId || (h.source_ids || []).includes(options.sourceId) || rows.some(r => (h.movement_ids || []).includes(r.movement_id))).map(h => `<p><a href="/vat-chua?${h.kind}_vat_chua=${encodeURIComponent(h.id)}">${esc(h.code)}</a> — ${fmt(h.quantity)} — ${esc(new Date(h.date).toLocaleString('vi-VN'))} — ${h.status === 'cancelled' ? 'Đã hủy' : 'Hợp lệ'} ${h.status !== 'cancelled' ? `<button type="button" class="btn btn-light" data-cancel-independent-return="${esc(h.id)}" data-direction="${esc(options.direction)}" data-party-id="${esc(options.partyId)}">Hủy phiếu</button>` : ''}</p>`).join('') || '<p>Chưa có phiếu trả độc lập.</p>'}`;
    } catch (error) { panel.textContent = error.message; panel.dataset.loading = ''; }
  }
  document.addEventListener('click', event => {
    const button = event.target.closest('[data-vc-independent-return]');
    if (button) { event.preventDefault(); open({ direction: button.dataset.direction, partyId: button.dataset.partyId || '', sourceType: button.dataset.sourceType || '', sourceId: button.dataset.sourceId || '' }); }
    const cancel = event.target.closest('[data-cancel-independent-return]');
    if (cancel) {
      event.preventDefault(); const reason = prompt('Lý do hủy phiếu trả vật chứa (tồn và Thu/Chi liên quan sẽ được hoàn tác):');
      if (!reason) return; cancel.disabled = true;
      api(root + '/' + encodeURIComponent(cancel.dataset.cancelIndependentReturn) + '/cancel', { direction: cancel.dataset.direction, partyId: cancel.dataset.partyId, reason })
        .then(() => location.reload()).catch(error => { alert(error.message); cancel.disabled = false; });
    }
  });
  const observer = new IntersectionObserver(entries => entries.filter(e => e.isIntersecting).forEach(e => { observer.unobserve(e.target); loadPanel(e.target); }));
  function scan(node) { if (node.nodeType !== 1) return; if (node.matches('[data-vc-return-panel]')) observer.observe(node); node.querySelectorAll('[data-vc-return-panel]').forEach(el => observer.observe(el)); }
  new MutationObserver(changes => changes.forEach(c => c.addedNodes.forEach(scan))).observe(document.body, { childList: true, subtree: true });
  scan(document.body);
  window.KVVatChuaReturn = { open };
})();
