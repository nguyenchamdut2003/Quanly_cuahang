(function () {
  'use strict';

  const esc = value => String(value == null ? '' : value).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmt = n => Number(n || 0).toLocaleString('vi-VN');
  const fmtMoney = n => fmt(n) + ' VNĐ';
  const fmtDate = value => {
    if (!value) return '—';
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? '—' : date.toLocaleString('vi-VN');
  };
  const root = '/vat-chua/api/returns';
  const requestKey = () => typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : [...crypto.getRandomValues(new Uint8Array(24))].map(n => n.toString(16).padStart(2, '0')).join('');

  let overlay;
  let state;
  let form;
  let historyId = 0;

  async function api(url, payload) {
    const response = await fetch(url, payload ? {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    } : {});
    const result = await response.json();
    if (!response.ok || !result.success) throw new Error(result.message || 'Không thực hiện được nghiệp vụ vật chứa.');
    return result.data;
  }

  const title = direction => direction === 'supplier' ? 'Trả vật chứa cho NCC' : 'Nhận vật chứa khách trả';
  const params = options => new URLSearchParams(Object.entries(options).filter(([, value]) => value != null && value !== ''));
  const historyStatusLabel = status => status === 'cancelled' ? 'Đã hủy' : status === 'unreconciled' ? 'Chưa đối chiếu' : 'Hợp lệ';
  const historyStatusClass = status => status === 'cancelled' ? 'is-cancelled' : status === 'unreconciled' ? 'is-unreconciled' : 'is-active';
  const historyKindLabel = kind => kind === 'nhap' ? 'Nhập vật chứa' : 'Xuất vật chứa';
  const sourceTypeLabel = type => {
    if (type === 'phieu_nhap') return 'Phiếu nhập';
    if (type === 'don_hang') return 'Đơn hàng';
    if (type === 'hoa_don') return 'Hóa đơn';
    return 'Chứng từ';
  };
  const getSelectedText = select => select && select.selectedIndex >= 0 ? (select.options[select.selectedIndex].text || '').trim() : '';
  const matchesSource = (row, options) => !options.sourceId || row.source_id === options.sourceId
    || options.sourceType === 'don_hang' && row.don_hang_id === options.sourceId
    || options.sourceType === 'hoa_don' && row.hoa_don_id === options.sourceId;

  function supplierTotalsTable(totals) {
    if (!totals?.length) return '';
    return `<h4 class="kv-section-title">Số dư vật chứa với nhà cung cấp</h4>
      <div class="table-wrap vc-return-allocation-wrap">
        <table class="admin-table kv-table-text">
          <thead><tr><th>Vật chứa</th><th class="num">Đã nhận</th><th class="num">Thực trả</th>
            <th class="num">Còn nợ NCC</th><th class="num">Trả dư</th></tr></thead>
          <tbody>${totals.map(row => `<tr><td>${esc(row.ten_vat_chua)}</td>
            <td class="num">${fmt(row.received)}</td><td class="num">${fmt(row.returned)}</td>
            <td class="num">${fmt(Math.max(0, row.balance))}</td>
            <td class="num">${fmt(Math.max(0, -row.balance))}</td></tr>`).join('')}</tbody>
        </table>
      </div>`;
  }

  // Suppliers may receive an excess quantity. Customer returns remain capped.
  const mayReturn = (row, supplier) => row.reconciled && (supplier || row.remaining > 0);

  function allocationTable(rows, editable, supplier) {
    const linePrices = editable && supplier;
    return `
      <div class="table-wrap vc-return-allocation-wrap">
        <table class="admin-table kv-table-text vc-return-allocation-table">
          <thead>
            <tr>
              <th>Vật chứa</th>
              <th>${linePrices ? 'Chứng từ nguồn' : 'Chứng từ nguồn / lần giao'}</th>
              <th class="num">${supplier ? 'Đã nhận' : editable ? 'Đã giao' : 'Đã nhận/giao'}</th>
              <th class="num">${supplier ? 'Đã phân bổ' : editable ? 'Đã nhận lại' : 'Đã trả'}</th>
              <th class="num">${supplier ? 'Còn theo phiếu' : 'Còn lại'}</th>
              ${linePrices ? '<th class="num">Đơn giá trả (VNĐ)</th>' : ''}
              ${editable ? `<th class="num">${state?.options?.direction === 'customer' ? 'SL nhận lại' : 'Số lượng trả'}</th>` : '<th>Lịch sử trả</th>'}
            </tr>
          </thead>
          <tbody>
            ${rows.map((row, index) => `
              <tr>
                <td>
                  <strong>${esc(row.ten_vat_chua)}</strong>
                  ${!row.reconciled ? `<p class="kv-form-error">${esc(row.warning)}</p>` : ''}
                </td>
                <td>
                  ${row.source_href
                    ? `<a class="table-code-link" href="${esc(row.source_href)}" target="_blank" rel="noopener">${esc(row.source_code || row.movement_code)}</a>`
                    : esc(row.source_code || row.movement_code)}
                  ${row.source_code && row.movement_code && row.source_code !== row.movement_code
                    ? `<div class="kv-table-secondary">${esc(row.movement_code)}</div>` : ''}
                </td>
                <td class="num">${fmt(row.original)}</td>
                <td class="num">${fmt(row.returned)}</td>
                <td class="num">${fmt(row.remaining)}</td>
                ${linePrices ? `<td class="num">
                  <input type="text" inputmode="numeric" autocomplete="off" class="kv-form-control vc-return-price-input"
                    aria-label="Đơn giá trả ${esc(row.ten_vat_chua)} ${esc(row.movement_code)}" data-vc-number data-line-price="${index}"
                    value="${fmt(row.don_gia)}" ${mayReturn(row, supplier) ? '' : 'disabled'}>
                </td>` : ''}
                <td class="num">
                  ${editable
                    ? `<input class="kv-form-control vc-return-qty-input" aria-label="Số lượng trả ${esc(row.ten_vat_chua)} ${esc(row.source_code || row.movement_code)}" type="text" inputmode="numeric" autocomplete="off" data-vc-number data-remaining="${row.remaining}" value="0" data-allocation="${index}" ${mayReturn(row, supplier) ? '' : 'disabled'}>
                       ${supplier ? `<small class="kv-table-secondary vc-return-excess" data-excess="${index}" aria-live="polite" hidden></small>` : ''}`
                    : (row.history || []).map(item => `<a href="/vat-chua?${item.kind === 'nhap' ? 'nhap' : 'xuat'}_vat_chua=${encodeURIComponent(item.id)}">${esc(item.code)}</a>: ${fmt(item.quantity)}${item.excess ? ' · Trả dư ' + fmt(item.excess) : ''}`).join('<br>') || '—'}
                </td>
              </tr>
            `).join('') || `<tr><td colspan="${linePrices ? 7 : 6}">Chưa có nguồn vật chứa thực tế để trả.</td></tr>`}
          </tbody>
        </table>
      </div>`;
  }

  function historyTable(rows, options) {
    if (!rows.length) return '<div class="purchase-container-empty">Chưa có lịch sử trả vật chứa.</div>';
    return `
      <div class="table-wrap vc-return-history-wrap">
        <table class="admin-table kv-table-text vc-return-history-table">
          <thead>
            <tr>
              <th>Mã phiếu</th>
              <th>Loại phiếu</th>
              <th class="num">Số lượng</th>
              <th>Thời gian</th>
              <th>Trạng thái</th>
              <th>Thao tác</th>
            </tr>
          </thead>
          <tbody>
            ${rows.map(item => `
              <tr>
                <td><a class="table-code-link" href="/vat-chua?${esc(item.kind)}_vat_chua=${encodeURIComponent(item.id)}">${esc(item.code || '—')}</a></td>
                <td>${esc(historyKindLabel(item.kind))}</td>
                <td class="num">${item.quantity == null ? '—' : fmt(item.quantity)}
                  ${item.excess ? `<div class="kv-table-secondary">Trả dư ${fmt(item.excess)}</div>` : ''}
                </td>
                <td>${esc(fmtDate(item.date))}</td>
                <td><span class="vc-return-status ${historyStatusClass(item.status)}">${historyStatusLabel(item.status)}</span></td>
                <td>
                  ${item.independent && item.status !== 'cancelled'
                    ? `<button type="button" class="btn btn-light btn-sm" data-cancel-independent-return="${esc(item.id)}" data-return-code="${esc(item.code || '')}" data-direction="${esc(options.direction)}" data-party-id="${esc(options.partyId || '')}">Hủy phiếu</button>`
                    : '<span class="kv-table-secondary">—</span>'}
                </td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      </div>`;
  }

  function sourceSummaryHtml() {
    const rows = state.rows || [];
    const partyLabel = getSelectedText(form.elements.party) || '—';
    const warehouseLabel = getSelectedText(form.elements.warehouse) || '—';
    const sourceLabel = state.options.sourceId || state.options.movementId
      ? (rows[0] && (rows[0].source_code || rows[0].movement_code) ? rows[0].source_code || rows[0].movement_code : `${sourceTypeLabel(state.options.sourceType)} đã chọn`)
      : 'Tất cả nguồn của đối tượng';
    const totalRemaining = rows.reduce((sum, row) => sum + (row.reconciled ? Number(row.remaining || 0) : 0), 0);
    const uniqueContainers = new Set(rows.map(row => String(row.vat_chua_id || row.ten_vat_chua || ''))).size;
    return `
      <div class="vc-return-source-grid">
        <div class="vc-return-source-item"><span class="vc-return-source-label">Đối tượng</span><strong>${esc(partyLabel)}</strong></div>
        <div class="vc-return-source-item"><span class="vc-return-source-label">Kho nhận / trả</span><strong>${esc(warehouseLabel)}</strong></div>
        <div class="vc-return-source-item"><span class="vc-return-source-label">Nguồn vật chứa</span><strong>${esc(sourceLabel)}</strong></div>
        <div class="vc-return-source-item"><span class="vc-return-source-label">Số loại vật chứa</span><strong>${fmt(uniqueContainers)}</strong></div>
        <div class="vc-return-source-item"><span class="vc-return-source-label">${state.options.direction === 'supplier' ? 'Tổng còn theo phiếu' : 'Tổng có thể trả'}</span><strong>${fmt(totalRemaining)}</strong></div>
      </div>`;
  }

  // The form displays grouped integers. The API only receives integer values.
  function readNumber(input) {
    const raw = input.value.trim();
    if (!raw) return 0;
    if (!/^(?:\d+|\d{1,3}(?:\.\d{3})+)$/.test(raw)) return NaN;
    const n = Number(raw.replace(/\./g, ''));
    return Number.isSafeInteger(n) ? n : NaN;
  }

  function formatInput(input) {
    const raw = input.value;
    const digits = raw.replace(/\./g, '');
    if (/^[\d.]+$/.test(raw) && digits && Number.isSafeInteger(Number(digits))) {
      const left = raw.slice(0, input.selectionStart).replace(/\./g, '').length;
      const display = fmt(Number(digits));
      const digitCount = display.replace(/\./g, '').length;
      let remaining = Math.max(0, left - (digits.length - digitCount));
      let caret = 0;
      while (remaining && caret < display.length) {
        if (display[caret++] !== '.') remaining--;
      }
      input.value = display;
      input.setSelectionRange(caret, caret);
    }
    input.setCustomValidity(Number.isSafeInteger(readNumber(input)) ? '' : 'Vui lòng nhập số nguyên không âm.');
  }

  function priceField(index) {
    return form.elements.price.disabled ? form.querySelector(`[data-line-price="${index}"]`) : form.elements.price;
  }

  function updateSummary() {
    const supplier = state.options.direction === 'supplier';
    let qty = 0, value = 0;
    for (const input of form.querySelectorAll('[data-allocation]')) {
      if (input.disabled) continue;
      const n = readNumber(input);
      const price = priceField(input.dataset.allocation);
      const unit = readNumber(price);
      const remaining = Number(input.dataset.remaining);
      const invalidQty = !Number.isSafeInteger(n) || n < 0 || (!supplier && n > remaining);
      if (supplier) {
        const hint = form.querySelector(`[data-excess="${input.dataset.allocation}"]`);
        const excess = invalidQty ? 0 : Math.max(0, n - remaining);
        hint.hidden = !excess;
        hint.textContent = excess ? 'Trả dư ' + fmt(excess) : '';
      }
      const invalidPrice = !Number.isSafeInteger(unit) || (n > 0 && !price.value.trim());
      input.setCustomValidity(invalidQty
        ? (supplier ? 'Số lượng trả phải là số nguyên không âm.' : 'Số lượng nhận lại không hợp lệ hoặc vượt số còn lại.')
        : '');
      price.setCustomValidity(invalidPrice ? 'Vui lòng nhập đơn giá hợp lệ.' : '');
      qty += invalidQty ? NaN : n;
      value += invalidQty || invalidPrice ? NaN : n * unit;
    }
    const display = Number.isSafeInteger(value) ? fmtMoney(value) : '—';
    form.querySelector('[data-return-total-qty]').textContent = Number.isSafeInteger(qty) ? fmt(qty) : '—';
    form.querySelector('[data-return-total-value]').textContent = display;
    form.querySelector('[data-internal-total]').textContent = display;
    return value;
  }

  async function loadInternalBooks() {
    try {
      const response = await fetch('/api/so-quy/internal/active', { credentials: 'same-origin' });
      const result = await response.json();
      if (!response.ok || !result.success || !Array.isArray(result.items)) throw new Error();
      return result.items;
    } catch {
      // Leave the other modes available if the internal book list is unavailable.
      return null;
    }
  }

  function currentMode() {
    return state.options.direction === 'supplier' ? form.elements.bookMode.value
      : form.elements.cashEnabled.checked ? 'thuc_te' : 'none';
  }

  function updateBookFields() {
    const mode = currentMode();
    for (const [selector, enabled] of [['[data-cash-fields]', mode === 'thuc_te'], ['[data-internal-fields]', mode === 'noi_bo']]) {
      const fields = form.querySelector(selector);
      fields.hidden = fields.disabled = !enabled;
    }
    form.elements.reconciled.checked = false;
    for (const name of ['cash', 'transfer']) {
      form.elements[name].value = '0';
      form.elements[name].setCustomValidity('');
    }
    form.querySelector('[data-return-error]').textContent = '';
  }

  function applySourceDefaults() {
    const supplier = state.options.direction === 'supplier';
    form.elements.price.value = '0';
    form.elements.price.setCustomValidity('');
    if (supplier) {
      const available = state.rows.filter(row => mayReturn(row, true));
      const first = available[0];
      const mode = first?.che_do_ghi_so;
      const commonMode = available.every(row => row.che_do_ghi_so === mode);
      const commonBook = first && available.every(row => row.so_quy_noi_bo_id === first.so_quy_noi_bo_id);
      form.elements.bookMode.value = commonMode && ['noi_bo', 'thuc_te'].includes(mode) ? mode : 'none';
      const books = state.internalBooks;
      const preferred = commonBook && first.so_quy_noi_bo_id;
      const selected = preferred || (books?.length === 1 ? books[0]._id : '');
      form.elements.internalBook.value = books?.some(book => book._id === selected) ? selected : '';
      form.querySelector('[data-internal-help]').textContent = !books ? 'Không tải được danh sách sổ nội bộ. Vui lòng mở lại phiếu.'
        : !books.length ? 'Chưa có sổ nội bộ đang sử dụng.'
        : 'Phiếu chi này chỉ ghi giảm sổ nội bộ. Khi hủy phiếu trả, hệ thống cũng hủy phiếu chi tương ứng.';
    }
    updateBookFields();
  }

  function renderSourceSummary() {
    const wrapper = form.querySelector('[data-return-source-summary]');
    wrapper.innerHTML = sourceSummaryHtml();
    wrapper.hidden = false;
  }

  function showError(error) {
    form.querySelector('[data-return-error]').textContent = error.message;
    if (state?.options.direction === 'supplier' || state?.options.partyTab) window.KvToast?.show({ icon: 'error', text: error.message });
  }

  function ensureModal() {
    if (overlay) return;

    overlay = document.createElement('div');
    overlay.className = 'modal-overlay vc-return-overlay';
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.setAttribute('aria-labelledby', 'vcIndependentTitle');
    overlay.innerHTML = `
      <div class="modal-content product-create-modal kv-ui-standard vc-return-modal">
        <div class="modal-header vc-return-modal-header">
          <div>
            <h3 id="vcIndependentTitle" class="kv-modal-title"></h3>
            <p class="kv-form-help vc-return-modal-subtitle">Mặc định hiển thị vật chứa của đối tượng tại chứng từ đang mở.</p>
          </div>
          <button type="button" class="modal-close" data-close-return aria-label="Đóng">×</button>
        </div>
        <form class="modal-body product-form-body vc-return-modal-body" id="vcIndependentForm">
          <section class="vc-return-section vc-return-info">
            <div class="vc-return-section-title-wrap">
              <h4 class="kv-section-title">Thông tin phiếu</h4>
            </div>
            <div data-return-source-summary hidden></div>
            <div class="store-fields product-fields vc-return-form-grid vc-return-info-grid">
              <label class="kv-form-group">
                <span class="kv-form-label" data-return-party-label>Khách hàng / NCC</span>
                <select class="kv-form-control" name="party" required></select>
              </label>
              <label class="kv-form-group">
                <span class="kv-form-label">Kho nhận / trả</span>
                <select class="kv-form-control" name="warehouse" required></select>
              </label>
              <label class="kv-form-group">
                <span class="kv-form-label">Ngày thực hiện</span>
                <input type="datetime-local" class="kv-form-control" name="date" required>
              </label>
              <label class="kv-form-group" data-single-price>
                <span class="kv-form-label">Đơn giá giao dịch (VNĐ)</span>
                <input type="text" inputmode="numeric" autocomplete="off" data-vc-number value="0" class="kv-form-control" name="price" required>
              </label>
            </div>
          </section>

          <section class="vc-return-section vc-return-lines">
            <div class="vc-return-section-title-wrap">
              <h4 class="kv-section-title" data-return-list-title>Danh sách vật chứa cần trả</h4>
            </div>
            <p class="kv-form-help" data-allocation-help></p>
            <div data-allocation-table></div>
            <div class="vc-return-total-box">
              <div class="vc-return-total-item">
                <span class="vc-return-total-label" data-return-qty-label>Tổng số lượng trả</span>
                <strong class="vc-return-total-value" data-return-total-qty>0</strong>
              </div>
              <div class="vc-return-total-item vc-return-total-item--money">
                <span class="vc-return-total-label">Giá trị giao dịch</span>
                <strong class="vc-return-total-value" data-return-total-value>0 VNĐ</strong>
              </div>
            </div>
          </section>

          <section class="vc-return-section vc-return-posting">
            <div class="vc-return-section-title-wrap" data-payment-heading>
              <h4 class="kv-section-title">Ghi chú và thanh toán</h4>
            </div>
            <label class="kv-form-group vc-return-note">
              <span class="kv-form-label">Ghi chú</span>
              <textarea class="kv-form-control kv-form-control--textarea" name="note" placeholder="Nhập ghi chú (nếu có)"></textarea>
            </label>
            <fieldset class="vc-return-cash-box vc-return-book-modes" data-book-modes hidden disabled>
              <legend class="kv-section-title">Ghi nhận giá trị vật chứa</legend>
              <label><input type="radio" name="bookMode" value="none" checked> Không ghi vào sổ quỹ</label>
              <label><input type="radio" name="bookMode" value="thuc_te"> Ghi vào sổ quỹ thực tế</label>
              <label><input type="radio" name="bookMode" value="noi_bo"> Ghi vào sổ quỹ nội bộ</label>
            </fieldset>
            <fieldset class="vc-return-cash-box" data-internal-fields hidden disabled>
              <legend class="kv-section-title">Phiếu chi nội bộ</legend>
              <div class="store-fields product-fields vc-return-form-grid">
                <label class="kv-form-group">
                  <span class="kv-form-label">Sổ quỹ nội bộ</span>
                  <select class="kv-form-control" name="internalBook" required></select>
                </label>
                <div class="vc-return-total-item vc-return-total-item--money">
                  <span class="vc-return-total-label">Số tiền ghi giảm</span>
                  <strong class="vc-return-total-value" data-internal-total>0 VNĐ</strong>
                </div>
              </div>
              <p class="kv-form-help" data-internal-help></p>
            </fieldset>
            <label class="vc-return-checkbox-line" data-customer-cash><input type="checkbox" name="cashEnabled"> <span>Ghi nhận Thu/Chi thực tế</span></label>
            <fieldset data-cash-fields hidden disabled class="vc-return-cash-box">
              <legend class="kv-section-title" data-cash-label>Tiền thực hoàn</legend>
              <div class="store-fields product-fields vc-return-form-grid">
                <div class="kv-form-group">
                  <label for="vc-return-cash" class="kv-form-label">Tiền mặt</label>
                  <div class="vc-return-payment">
                    <input class="kv-form-control" id="vc-return-cash" type="text" inputmode="numeric" autocomplete="off" data-vc-number name="cash" value="0">
                    <button class="btn btn-light kv-button-text" type="button" data-fill="cash">Tất cả</button>
                  </div>
                </div>
                <label class="kv-form-group">
                  <span class="kv-form-label">Sổ tiền mặt</span>
                  <select class="kv-form-control" name="cashBook"></select>
                </label>
                <div class="kv-form-group">
                  <label for="vc-return-transfer" class="kv-form-label">Chuyển khoản</label>
                  <div class="vc-return-payment">
                    <input class="kv-form-control" id="vc-return-transfer" type="text" inputmode="numeric" autocomplete="off" data-vc-number name="transfer" value="0">
                    <button class="btn btn-light kv-button-text" type="button" data-fill="transfer">Tất cả</button>
                  </div>
                </div>
                <label class="kv-form-group">
                  <span class="kv-form-label">Sổ chuyển khoản</span>
                  <select class="kv-form-control" name="transferBook"></select>
                </label>
              </div>
              <label class="vc-return-checkbox-line"><input type="checkbox" name="reconciled"> <span>Tôi đã đối chiếu khoản thực hoàn với các khoản đã thanh toán/hoàn trước đây.</span></label>
            </fieldset>
          </section>
          <p class="kv-form-error" role="alert" data-return-error></p>
        </form>
        <div class="modal-footer vc-return-modal-footer">
          <button type="button" class="btn btn-light" data-close-return>Bỏ qua</button>
          <button type="submit" form="vcIndependentForm" class="btn btn-primary" data-save-return>Xác nhận trả vật chứa</button>
        </div>
      </div>`;

    const host = document.querySelector('.kv-supplier-page #appRoot')
      || document.querySelector('.kv-customer-page #appRoot') || document.body;
    host.appendChild(overlay);
    form = overlay.querySelector('form');

    overlay.addEventListener('click', event => {
      if (event.target.closest('[data-close-return]')) {
        if (state?.saving) return;
        overlay.classList.remove('is-visible');
        overlay.setAttribute('aria-hidden', 'true');
        state = null;
      }
    });

    form.elements.party.addEventListener('change', () => {
      state.options.sourceId = state.lockedSourceId || '';
      refreshModal().catch(showError);
    });
    form.elements.warehouse.addEventListener('change', renderSourceSummary);
    form.addEventListener('change', event => {
      if (['bookMode', 'cashEnabled'].includes(event.target.name)) updateBookFields();
      if (['cashBook', 'transferBook'].includes(event.target.name)) form.elements.reconciled.checked = false;
    });

    form.addEventListener('focusin', event => {
      const input = event.target;
      if (input.matches('[data-vc-number]') && input.value === '0') input.value = '';
    });
    form.addEventListener('focusout', event => {
      const input = event.target;
      if (!state || !input.matches('[data-vc-number]') || input.value !== '') return;
      input.value = '0';
      input.setCustomValidity('');
      updateSummary();
    });
    form.addEventListener('beforeinput', event => {
      const input = event.target;
      if (!input.matches('[data-vc-number]')) return;
      // Group separators are inserted automatically. Never silently turn a
      // decimal or a negative amount into a different, positive amount.
      if (event.data && (/[−–—-]/.test(event.data)
        || (event.inputType === 'insertText' && !/^\d+$/.test(event.data)))) {
        event.preventDefault();
      }
    });
    form.addEventListener('paste', event => {
      if (!event.target.matches('[data-vc-number]') || !event.clipboardData) return;
      const text = event.clipboardData.getData('text').trim();
      if (!/^(?:\d+|\d{1,3}(?:\.\d{3})+)$/.test(text)) {
        event.preventDefault();
        showError(new Error('Vui lòng dán số nguyên không âm, ví dụ 10.000.'));
      }
    });
    form.addEventListener('input', event => {
      if (!event.target.matches('[data-vc-number]')) return;
      form.querySelector('[data-return-error]').textContent = '';
      // Some mobile keyboards and drop events do not support cancellable beforeinput.
      if (event.target.matches('[data-allocation]') && /[^\d.]/.test(event.target.value)) {
        event.target.value = '';
        showError(new Error('Số lượng trả phải là số nguyên không âm.'));
      }
      formatInput(event.target);
      form.elements.reconciled.checked = false;
      updateSummary();
    });
    form.addEventListener('click', event => {
      const button = event.target.closest('[data-fill]');
      if (!button) return;
      const amount = updateSummary();
      if (!Number.isSafeInteger(amount)) return;
      for (const field of ['cash', 'transfer']) {
        form.elements[field].value = button.dataset.fill === field ? fmt(amount) : '0';
        form.elements[field].setCustomValidity('');
      }
      form.elements.reconciled.checked = false;
    });

    form.addEventListener('submit', save);
  }

  async function open(options) {
    if (state?.saving || ((options.direction === 'supplier' || options.partyTab) && window.isGlobalLoading?.())) return;
    ensureModal();
    form.reset();
    state = {
      options: { ...options },
      rows: [],
      requestKey: requestKey(),
      saving: false,
      lockedSourceId: options.sourceId || '',
      context: null
    };

    overlay.querySelector('h3').textContent = title(options.direction);
    form.querySelector('[data-return-party-label]').textContent = options.direction === 'customer' ? 'Khách hàng' : 'Nhà cung cấp';
    form.querySelector('[data-return-list-title]').textContent = options.direction === 'customer' ? 'Danh sách vật chứa khách trả' : 'Danh sách vật chứa cần trả';
    form.querySelector('[data-return-qty-label]').textContent = options.direction === 'customer' ? 'Tổng số lượng nhận lại' : 'Tổng số lượng trả';
    overlay.querySelector('[data-save-return]').textContent = options.direction === 'customer' ? 'Xác nhận đã nhận' : 'Xác nhận trả vật chứa';
    overlay.classList.add('is-visible');
    overlay.setAttribute('aria-hidden', 'false');
    form.querySelector('[data-return-error]').textContent = '';
    form.querySelector('[data-allocation-table]').textContent = 'Đang tải nguồn vật chứa…';
    form.querySelector('[data-return-source-summary]').hidden = true;
    const supplier = options.direction === 'supplier';
    const modes = form.querySelector('[data-book-modes]');
    modes.hidden = modes.disabled = !supplier;
    form.querySelector('[data-customer-cash]').hidden = form.elements.cashEnabled.disabled = supplier;
    overlay.dataset.direction = options.direction;
    form.querySelector('[data-payment-heading]').hidden = supplier;
    const note = form.querySelector('.vc-return-note');
    if (supplier) form.querySelector('.vc-return-lines').appendChild(note);
    else form.querySelector('.vc-return-posting').insertBefore(note, modes);
    form.querySelector('[data-single-price]').hidden = form.elements.price.disabled = supplier;
    form.querySelector('[data-cash-label]').textContent = supplier ? 'Phiếu thu tiền NCC hoàn lại' : 'Tiền thực hoàn';
    form.querySelector('[data-allocation-help]').textContent = supplier
      ? 'Bạn có thể sửa đơn giá trả. Phần vượt số còn theo phiếu được ghi là trả dư, không tự phân bổ sang phiếu khác.'
      : 'Nhập số lượng nhận lại theo từng nguồn.';
    updateBookFields();
    updateSummary();
    overlay.querySelector('[data-save-return]').disabled = true;

    const opening = state;
    const showWait = supplier && typeof window.showGlobalLoading === 'function';
    if (showWait && window.showGlobalLoading('Đang tải vật chứa cần trả...') === false) {
      overlay.classList.remove('is-visible');
      overlay.setAttribute('aria-hidden', 'true');
      state = null;
      return;
    }
    try {
      const { direction, partyId, sourceType, sourceId } = options;
      const [context, internalBooks] = await Promise.all([
        api(root + '/context?' + params({ direction, partyId, sourceType, sourceId })),
        supplier ? loadInternalBooks() : []
      ]);
      if (state !== opening) return;
      state.internalBooks = internalBooks;
      form.elements.internalBook.innerHTML = '<option value="">Chọn sổ nội bộ</option>' + (internalBooks || [])
        .map(book => `<option value="${esc(book._id)}">${esc(book.ten_so_quy)}</option>`).join('');
      state.context = context;
      state.options.sourceId = state.options.sourceId || context.sourceId || '';
      state.lockedSourceId = state.options.sourceId || '';

      form.elements.party.innerHTML = '<option value="">Chọn đối tượng</option>' + context.parties.map(item => `<option value="${esc(item._id)}">${esc(item.ten_ncc || item.ten_khach_hang || item.ma_ncc || item.ma_khach_hang)}</option>`).join('');
      form.elements.party.value = context.partyId || options.partyId || '';
      form.elements.party.disabled = Boolean(context.sourceId || options.sourceId || options.partyTab);
      if (options.partyTab && form.elements.party.value !== options.partyId) {
        throw new Error(supplier ? 'Nhà cung cấp của phiếu không còn hợp lệ. Vui lòng tải lại.'
          : 'Khách hàng của phiếu không còn hợp lệ. Vui lòng tải lại.');
      }

      form.elements.warehouse.innerHTML = '<option value="">Chọn kho</option>' + context.warehouses.map(item => `<option value="${esc(item._id)}">${esc(item.ten_kho || item.ma_kho)}</option>`).join('');
      form.elements.warehouse.value = context.khoId || options.warehouseId || (context.warehouses.length === 1 ? context.warehouses[0]._id : '');

      for (const [field, kind] of [['cashBook', 'tien_mat'], ['transferBook', 'chuyen_khoan']]) {
        form.elements[field].innerHTML = '<option value="">Chọn sổ quỹ</option>' + context.books
          .filter(item => !item.loai_so_quy || item.loai_so_quy === kind)
          .map(item => `<option value="${esc(item._id)}">${esc(item.ten_so_quy)}</option>`)
          .join('');
      }

      const now = new Date();
      form.elements.date.value = new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
      await refreshModal();
    } catch (error) {
      if (state === opening) showError(error);
    } finally {
      if (showWait) window.hideGlobalLoading();
      if (state === opening) form.elements.warehouse.focus();
    }
  }

  async function refreshModal() {
    state.rows = [];
    const revision = state.revision = (state.revision || 0) + 1;
    form.querySelector('[data-allocation-table]').textContent = 'Đang tải nguồn vật chứa…';
    overlay.querySelector('[data-save-return]').disabled = true;
    applySourceDefaults();
    updateSummary();

    if (!form.elements.party.value) {
      form.querySelector('[data-allocation-table]').textContent = 'Chọn đối tượng để xem nguồn.';
      renderSourceSummary();
      updateSummary();
      return;
    }

    const partyId = form.elements.party.value;
    const opening = state;
    const result = await api(root + '/balances?' + params({ direction: state.options.direction, partyId }));
    if (state !== opening || revision !== state.revision || form.elements.party.value !== partyId) return;

    // Filter by the exact movement, keeping every container type in that delivery.
    state.rows = result.rows.filter(row => matchesSource(row, state.options)
      && (!state.options.movementId || row.movement_id === state.options.movementId));
    form.querySelector('[data-allocation-table]').innerHTML = allocationTable(state.rows, true, state.options.direction === 'supplier');
    applySourceDefaults();
    overlay.querySelector('[data-save-return]').disabled = !state.rows.some(row => mayReturn(row, state.options.direction === 'supplier'));
    renderSourceSummary();
    updateSummary();
  }

  async function save(event) {
    event.preventDefault();
    if (!state || state.saving || overlay.querySelector('[data-save-return]').disabled) return;
    const total = updateSummary();
    if (!form.reportValidity()) return;
    const supplier = state.options.direction === 'supplier';
    const mode = currentMode();
    const real = mode === 'thuc_te';
    const allocations = [...form.querySelectorAll('[data-allocation]')]
      .filter(input => !input.disabled && readNumber(input) > 0)
      .map(input => {
        const index = input.dataset.allocation;
        const row = state.rows[index];
        return { movement_id: row.movement_id, vat_chua_id: row.vat_chua_id, so_luong: readNumber(input),
          ...(supplier ? { don_gia: readNumber(priceField(index)) } : {}) };
      });

    if (!allocations.length) return showError(new Error('Vui lòng nhập số lượng trả vào chứng từ nguồn.'));
    if (!Number.isSafeInteger(total)) return showError(new Error('Giá trị giao dịch không hợp lệ.'));
    if (mode === 'noi_bo') {
      if (!form.elements.internalBook.value) return showError(new Error('Vui lòng chọn sổ quỹ nội bộ.'));
      if (!total) return showError(new Error('Giá trị ghi giảm nội bộ phải lớn hơn 0.'));
    }
    const cash = readNumber(form.elements.cash), transfer = readNumber(form.elements.transfer);
    if (real) {
      if (!Number.isSafeInteger(cash + transfer) || cash + transfer <= 0 || cash + transfer > total) {
        return showError(new Error('Tiền thực hoàn phải lớn hơn 0 và không vượt quá giá trị giao dịch.'));
      }
      if ((cash && !form.elements.cashBook.value) || (transfer && !form.elements.transferBook.value)) {
        return showError(new Error('Vui lòng chọn sổ quỹ cho từng hình thức thanh toán có phát sinh.'));
      }
      if (!form.elements.reconciled.checked) return showError(new Error('Vui lòng xác nhận đã đối chiếu tiền thực hoàn.'));
    }

    const payload = {
      direction: state.options.direction,
      partyId: form.elements.party.value,
      kho_id: form.elements.warehouse.value,
      allocations,
      ...(supplier ? { che_do_ghi_so: mode } : { don_gia: readNumber(form.elements.price) }),
      ...(mode === 'noi_bo' ? { so_quy_noi_bo_id: form.elements.internalBook.value } : {}),
      ngay_thuc_hien: new Date(form.elements.date.value).toISOString(),
      ghi_chu: form.elements.note.value,
      ghi_nhan_thu_chi: real,
      xac_nhan_doi_chieu: real && form.elements.reconciled.checked,
      request_key: state.requestKey
    };
    if (real) payload.payment = {
      tien_mat: cash, chuyen_khoan: transfer,
      so_quy_tien_mat_id: cash ? form.elements.cashBook.value : '',
      so_quy_chuyen_khoan_id: transfer ? form.elements.transferBook.value : ''
    };

    const showWait = (supplier || state.options.partyTab) && typeof window.showGlobalLoading === 'function';
    if (showWait && window.showGlobalLoading('Đang lưu phiếu trả vật chứa...') === false) return;
    state.saving = true;
    overlay.querySelector('[data-save-return]').disabled = true;
    try {
      await api(root, payload);
      if (supplier) window.KvToast?.show({ icon: 'success', text: mode === 'noi_bo'
        ? 'Đã lưu phiếu trả và lập phiếu chi nội bộ.' : real
          ? 'Đã lưu phiếu trả và lập phiếu thu tiền NCC hoàn lại.' : 'Đã lưu phiếu trả vật chứa.' });
      else if (state.options.partyTab) window.KvToast?.show({ icon: 'success', text: 'Đã nhận vật chứa khách trả.' });
      location.reload();
    } catch (error) {
      showError(error);
      state.saving = false;
      overlay.querySelector('[data-save-return]').disabled = false;
    } finally {
      if (showWait) window.hideGlobalLoading();
    }
  }

  async function loadPanel(panel) {
    if (!panel || panel.dataset.loading) return;
    panel.dataset.loading = '1';
    const lazyTab = panel.hasAttribute('data-vc-return-lazy-tab');
    if (lazyTab) panel.textContent = 'Đang tải lịch sử trả vật chứa…';
    const orderPanel = panel.hasAttribute('data-order-container-panel');
    const invoicePanel = panel.hasAttribute('data-invoice-container-panel');
    const salesPanel = orderPanel || invoicePanel;
    const documentPanel = salesPanel || panel.hasAttribute('data-purchase-container-panel');
    const emptyText = orderPanel ? 'Không có vật chứa nào đã giao ở đơn hàng này'
      : invoicePanel ? 'Không có vật chứa nào đã giao ở hóa đơn này' : 'Không có vật chứa nào ở phiếu nhập này';

    const options = {
      direction: panel.dataset.direction,
      partyId: panel.dataset.partyId,
      sourceType: panel.dataset.sourceType,
      sourceId: panel.dataset.sourceId
    };

    try {
      if (!options.partyId) {
        const context = await api(root + '/context?' + params(options));
        options.partyId = context.partyId;
      }
      if (!options.partyId && documentPanel && panel.dataset.hasLinkedContainers !== '1') {
        panel.innerHTML = `<div class="purchase-container-empty">${emptyText}</div>`;
        return;
      }
      if (!options.partyId) throw new Error('Nguồn chưa có đối tượng để đối chiếu vật chứa.');

      const result = await api(root + '/balances?' + params({ direction: options.direction, partyId: options.partyId }));
      const rows = result.rows.filter(row => matchesSource(row, options));

      if (documentPanel) {
        // History tabs share balances with the document's information table.
        const documentSelector = '.po-detail, .order-detail, .invoice-detail';
        const card = lazyTab ? panel.closest(documentSelector) : panel.closest('.purchase-container-card');
        if (card) {
          if (orderPanel && card.querySelector('[data-order-container-table]')) {
            // Keep all reconciled source rows visible, including legacy sources not in the detail snapshot.
            const table = card.querySelector('[data-order-container-table]');
            const existing = new Set([...table.querySelectorAll('[data-purchase-container-line]')].map(line => line.dataset.movementId + ':' + line.dataset.containerId));
            rows.forEach(row => {
              const key = row.movement_id + ':' + row.vat_chua_id;
              if (existing.has(key)) return;
              existing.add(key);
              table.querySelector('tbody').insertAdjacentHTML('beforeend', `<tr data-purchase-container-line data-movement-id="${esc(row.movement_id)}" data-container-id="${esc(row.vat_chua_id)}">
                <td><a class="table-code-link" href="/vat-chua?xuat_vat_chua=${encodeURIComponent(row.movement_id)}">${esc(row.movement_code || '—')}</a></td>
                <td>${esc(row.ten_vat_chua)}<small data-container-warning class="kv-form-error" hidden></small></td>
                <td class="num">${fmt(row.original)}</td><td class="num" data-container-received>—</td><td class="num" data-container-returned>—</td><td class="num" data-container-remaining>—</td><td>—</td></tr>`);
            });
            table.hidden = !existing.size;
            if (existing.size) card.querySelector('[data-order-container-summary]')?.removeAttribute('hidden');
          }
          card.querySelectorAll('[data-purchase-container-line]').forEach(line => {
            if (lazyTab && line.closest(documentSelector) !== card) return;
            const balance = rows.find(row => row.movement_id === line.dataset.movementId && row.vat_chua_id === line.dataset.containerId);
            for (const [field, key] of [['received', 'original'], ['returned', 'returned'], ['remaining', 'remaining']]) {
              line.querySelector('[data-container-' + field + ']').textContent = balance ? fmt(balance[key]) : '—';
            }
            const warning = line.querySelector('[data-container-warning]');
            warning.textContent = balance ? balance.warning || '' : 'Chưa đối chiếu được vật chứa.';
            warning.hidden = !warning.textContent;
          });
          if (lazyTab) card.querySelectorAll('[data-purchase-return-pending]').forEach(hint => {
            if (hint.closest(documentSelector) === card) hint.hidden = true;
          });
        }

        const history = (result.history || []).filter(item => !options.sourceId
          || (item.source_ids || []).includes(options.sourceId)
          || rows.some(row => (item.movement_ids || []).includes(row.movement_id)));

        if (!rows.length && !history.length && panel.dataset.hasLinkedContainers !== '1') {
          panel.innerHTML = `<div class="purchase-container-empty">${emptyText}</div>`;
          return;
        }

        const linkedHistory = new Map();
        rows.forEach(row => (row.history || []).forEach(item => {
          const key = item.kind + ':' + item.id;
          const current = linkedHistory.get(key) || { ...item, quantity: 0, excess: 0 };
          current.quantity += Number(item.quantity || 0) + Number(item.excess || 0);
          current.excess += Number(item.excess || 0);
          linkedHistory.set(key, current);
        }));

        const allHistory = history.map(item => ({
          ...item,
          quantity: linkedHistory.get(item.kind + ':' + item.id)?.quantity ?? item.quantity,
          excess: linkedHistory.get(item.kind + ':' + item.id)?.excess || 0,
          independent: true
        }));
        linkedHistory.forEach(item => {
          if (!history.some(current => current.id === item.id && current.kind === item.kind)) allHistory.push(item);
        });
        if (salesPanel) {
          const receipts = JSON.parse(panel.dataset.linkedReceipts || '[]');
          receipts.forEach(item => {
            if (!allHistory.some(h => h.kind === item.kind && h.id === item.id)) {
              allHistory.push({ ...item, quantity: null, status: 'unreconciled', independent: false });
            }
          });
          // A cancelled return can cover several sources. Only attribute this document's quantity.
          allHistory.forEach(item => {
            if (item.status === 'cancelled' && !linkedHistory.has(item.kind + ':' + item.id)) {
              const movementIds = item.movement_ids || [];
              if (!movementIds.length || movementIds.some(id => !rows.some(row => row.movement_id === id))) item.quantity = null;
            }
          });
        }
        allHistory.sort((a, b) => new Date(b.date || 0) - new Date(a.date || 0));

        const canReturn = rows.some(row => mayReturn(row, options.direction === 'supplier'));
        const id = 'purchase-container-history-' + (++historyId);
        panel.innerHTML = `
          <div class="purchase-container-actions">
            ${lazyTab ? '' : `<button type="button" class="btn btn-light" data-vc-return-history aria-expanded="false" aria-controls="${id}">Xem lịch sử trả</button>`}
            <button type="button" class="btn btn-primary" data-vc-independent-return data-direction="${esc(options.direction)}" data-party-id="${esc(options.partyId)}" data-source-type="${esc(options.sourceType || '')}" data-source-id="${esc(options.sourceId || '')}" ${canReturn ? '' : 'disabled'}>${title(options.direction)}</button>
          </div>
          <div id="${id}" class="purchase-container-history" data-vc-return-history-content ${lazyTab ? '' : 'hidden'}>
            <h4 class="kv-section-title">Lịch sử trả vật chứa</h4>
            ${historyTable(allHistory, options)}
          </div>`;
      } else {
        const historyRows = (result.history || []).filter(item => !options.sourceId
          || (item.source_ids || []).includes(options.sourceId)
          || rows.some(row => (item.movement_ids || []).includes(row.movement_id)));
        panel.innerHTML = `
          ${options.direction === 'supplier' ? supplierTotalsTable(result.supplier_totals) : ''}
          <h4 class="kv-section-title">${options.direction === 'supplier' ? 'Phân bổ theo chứng từ nguồn' : 'Theo dõi trả vật chứa'}</h4>
          <button type="button" class="btn btn-primary" data-vc-independent-return data-direction="${esc(options.direction)}" data-party-id="${esc(options.partyId)}" data-source-type="${esc(options.sourceType || '')}" data-source-id="${esc(options.sourceId || '')}">${title(options.direction)}</button>
          ${allocationTable(rows, false, options.direction === 'supplier')}
          <div class="purchase-container-history-always">
            <h4 class="kv-section-title">Lịch sử phiếu trả độc lập</h4>
            ${historyTable(historyRows, options)}
          </div>`;
      }
    } catch (error) {
      panel.textContent = error.message;
      panel.dataset.loading = '';
      if (documentPanel) {
        const retry = document.createElement('button');
        retry.type = 'button';
        retry.className = 'btn btn-light';
        retry.textContent = 'Thử lại';
        retry.addEventListener('click', () => loadPanel(panel));
        panel.appendChild(retry);
      }
    }
  }

  // Use the project's confirmation shell, with a required reason field.
  // Keep the native dialog in the top layer so other modals cannot be clicked.
  let cancelDialog, cancelTarget, cancelling = false;
  function openCancelDialog(button) {
    if (cancelling || cancelDialog?.open || button.disabled) return;
    if (!cancelDialog) {
      cancelDialog = document.createElement('dialog');
      cancelDialog.className = 'kv-delete-confirm-dialog vc-cancel-return-dialog';
      cancelDialog.setAttribute('aria-labelledby', 'vcCancelReturnTitle');
      cancelDialog.setAttribute('aria-describedby', 'vcCancelReturnMessage');
      cancelDialog.innerHTML = `<form>
        <div class="kv-delete-confirm-head"><h3 id="vcCancelReturnTitle">Xác nhận hủy phiếu</h3><button type="button" class="kv-delete-confirm-close" data-vc-cancel-close aria-label="Đóng">×</button></div>
        <div class="kv-delete-confirm-body">
          <p id="vcCancelReturnMessage">Bạn có chắc chắn muốn hủy phiếu trả vật chứa này? Tồn kho và Thu/Chi liên quan sẽ được hoàn tác theo điều kiện nghiệp vụ.</p>
          <p data-vc-cancel-code hidden></p>
          <label class="vc-cancel-reason-label" for="vcCancelReturnReason">Lý do hủy <span aria-hidden="true">*</span></label>
          <textarea id="vcCancelReturnReason" name="reason" rows="3" required placeholder="Nhập lý do hủy phiếu"></textarea>
          <p class="vc-cancel-error" data-vc-cancel-error role="alert" hidden></p>
        </div>
        <div class="kv-delete-confirm-foot"><button type="button" class="kv-delete-confirm-no" data-vc-cancel-close>Bỏ qua</button><button type="submit" class="kv-delete-confirm-yes">Hủy phiếu</button></div>
      </form>`;
      document.body.appendChild(cancelDialog);
      cancelDialog.querySelectorAll('[data-vc-cancel-close]').forEach(el => el.addEventListener('click', () => {
        if (!cancelling) cancelDialog.close();
      }));
      cancelDialog.addEventListener('cancel', event => {
        event.preventDefault();
        if (!cancelling) cancelDialog.close();
      });
      cancelDialog.addEventListener('close', () => {
        if (cancelTarget?.isConnected) cancelTarget.focus();
        cancelTarget = null;
      });
      cancelDialog.querySelector('form').addEventListener('submit', submitCancellation);
      cancelDialog.querySelector('textarea').addEventListener('input', event => event.target.setCustomValidity(''));
    }
    cancelTarget = button;
    const cancelForm = cancelDialog.querySelector('form');
    cancelForm.reset();
    cancelForm.elements.reason.setCustomValidity('');
    const code = cancelDialog.querySelector('[data-vc-cancel-code]');
    code.textContent = button.dataset.returnCode ? 'Mã phiếu: ' + button.dataset.returnCode : '';
    code.hidden = !code.textContent;
    cancelDialog.querySelector('[data-vc-cancel-error]').hidden = true;
    cancelDialog.showModal();
    cancelForm.elements.reason.focus();
  }

  async function submitCancellation(event) {
    event.preventDefault();
    if (cancelling || !cancelTarget) return;
    const cancelForm = event.currentTarget;
    const reason = cancelForm.elements.reason.value.trim();
    if (!reason) {
      cancelForm.elements.reason.setCustomValidity('Vui lòng nhập lý do hủy phiếu.');
      cancelForm.elements.reason.reportValidity();
      return;
    }
    const button = cancelTarget;
    const errorBox = cancelDialog.querySelector('[data-vc-cancel-error]');
    const controls = [...cancelForm.querySelectorAll('button, textarea')];
    errorBox.hidden = true;
    cancelling = true;
    controls.forEach(el => { el.disabled = true; });
    button.disabled = true;
    let succeeded = false;
    try {
      const task = () => api(root + '/' + encodeURIComponent(button.dataset.cancelIndependentReturn) + '/cancel', {
        direction: button.dataset.direction,
        partyId: button.dataset.partyId,
        reason
      });
      if (window.KvDeleteConfirm && typeof window.KvDeleteConfirm.check === 'function') {
        await window.KvDeleteConfirm.check(task, 'Đang hủy phiếu và hoàn tác dữ liệu liên quan...');
      } else {
        await task();
      }
      succeeded = true;
      location.reload();
    } catch (error) {
      errorBox.textContent = error.message || 'Không thể hủy phiếu. Vui lòng thử lại.';
      errorBox.hidden = false;
    } finally {
      if (!succeeded) {
        cancelling = false;
        controls.forEach(el => { el.disabled = false; });
        button.disabled = false;
        cancelForm.elements.reason.focus();
      }
    }
  }

  document.addEventListener('click', event => {
    const historyButton = event.target.closest('[data-vc-return-history]');
    if (historyButton) {
      event.preventDefault();
      const content = document.getElementById(historyButton.getAttribute('aria-controls'));
      if (content) {
        content.hidden = !content.hidden;
        historyButton.setAttribute('aria-expanded', String(!content.hidden));
      }
      return;
    }

    const openButton = event.target.closest('[data-vc-independent-return]');
    if (openButton) {
      event.preventDefault();
      if (openButton.disabled) return;
      const partyTab = Boolean(openButton.closest('.supplier-containers') || openButton.closest('.customer-containers'));
      open({
        direction: openButton.dataset.direction,
        partyId: openButton.dataset.partyId || '',
        sourceType: openButton.dataset.sourceType || '',
        sourceId: openButton.dataset.sourceId || '',
        partyTab,
        warehouseId: partyTab ? openButton.dataset.warehouseId || '' : '',
        movementId: partyTab ? openButton.dataset.movementId || '' : ''
      });
      return;
    }

    const cancelButton = event.target.closest('[data-cancel-independent-return]');
    if (cancelButton) {
      event.preventDefault();
      openCancelDialog(cancelButton);
    }
  });

  const observer = new IntersectionObserver(entries => entries.filter(entry => entry.isIntersecting).forEach(entry => {
    observer.unobserve(entry.target);
    loadPanel(entry.target);
  }));

  function scan(node) {
    if (node.nodeType !== 1) return;
    const autoPanel = '[data-vc-return-panel]:not([data-vc-return-lazy-tab])';
    if (node.matches(autoPanel)) observer.observe(node);
    node.querySelectorAll(autoPanel).forEach(element => observer.observe(element));
  }

  new MutationObserver(changes => changes.forEach(change => change.addedNodes.forEach(scan))).observe(document.body, { childList: true, subtree: true });
  scan(document.body);
  window.KVVatChuaReturn = { open, loadPanel };
})();
