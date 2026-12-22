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

  function allocationTable(rows, editable, supplier) {
    return `
      <div class="table-wrap vc-return-allocation-wrap">
        <table class="admin-table kv-table-text vc-return-allocation-table">
          <thead>
            <tr>
              <th>Vật chứa</th>
              <th>Chứng từ nguồn / lần giao</th>
              <th class="num">${supplier ? 'Đã nhận' : editable ? 'Đã giao' : 'Đã nhận/giao'}</th>
              <th class="num">${supplier ? 'Đã phân bổ' : editable ? 'Đã nhận lại' : 'Đã trả'}</th>
              <th class="num">${supplier ? 'Còn theo phiếu' : 'Còn lại'}</th>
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
                  <div class="kv-table-secondary">${esc(row.movement_code || '—')}</div>
                </td>
                <td class="num">${fmt(row.original)}</td>
                <td class="num">${fmt(row.returned)}</td>
                <td class="num">${fmt(row.remaining)}</td>
                <td class="num">
                  ${editable
                    ? `<input class="kv-form-control vc-return-qty-input" aria-label="Số lượng trả ${esc(row.source_code || row.movement_code)}" type="number" min="0" step="1" max="${row.remaining}" value="0" data-allocation="${index}" ${!row.reconciled || !row.remaining ? 'disabled' : ''}>`
                    : (row.history || []).map(item => `<a href="/vat-chua?${item.kind === 'nhap' ? 'nhap' : 'xuat'}_vat_chua=${encodeURIComponent(item.id)}">${esc(item.code)}</a>: ${fmt(item.quantity)}`).join('<br>') || '—'}
                </td>
              </tr>
            `).join('') || '<tr><td colspan="6">Chưa có nguồn vật chứa thực tế để trả.</td></tr>'}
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
                <td class="num">${item.quantity == null ? '—' : fmt(item.quantity)}</td>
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
        <div class="vc-return-source-item"><span class="vc-return-source-label">Tổng có thể trả</span><strong>${fmt(totalRemaining)}</strong></div>
      </div>`;
  }

  function updateSummary() {
    let qty = 0;
    form.querySelectorAll('[data-allocation]').forEach(input => {
      const n = Number(input.value);
      input.setCustomValidity(!Number.isSafeInteger(n) || n < 0 || n > Number(input.max)
        ? 'Số lượng trả vượt số còn lại hoặc không hợp lệ.'
        : '');
      qty += Number.isFinite(n) ? n : 0;
    });
    const value = qty * Number(form.elements.price.value || 0);
    form.querySelector('[data-return-total-qty]').textContent = fmt(qty);
    form.querySelector('[data-return-total-value]').textContent = fmtMoney(value);
  }

  function renderSourceSummary() {
    const wrapper = form.querySelector('[data-return-source-summary]');
    wrapper.innerHTML = sourceSummaryHtml();
    wrapper.hidden = false;
  }

  function showError(error) {
    form.querySelector('[data-return-error]').textContent = error.message;
    if (state?.options.supplierTab) window.KvToast?.show({ icon: 'error', text: error.message });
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
          <section class="vc-return-section">
            <div class="vc-return-section-title-wrap">
              <h4 class="kv-section-title">Thông tin phiếu</h4>
            </div>
            <div data-return-source-summary hidden></div>
            <div class="store-fields product-fields vc-return-form-grid">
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
              <label class="kv-form-group">
                <span class="kv-form-label">Đơn giá giao dịch (nếu có)</span>
                <input type="number" min="0" step="1" value="0" class="kv-form-control" name="price" required>
              </label>
            </div>
          </section>

          <section class="vc-return-section">
            <div class="vc-return-section-title-wrap">
              <h4 class="kv-section-title" data-return-list-title>Danh sách vật chứa cần trả</h4>
            </div>
            <p class="kv-form-help">Nhập số lượng trả theo từng nguồn. Hệ thống đang ưu tiên lọc theo NCC/khách hàng và phiếu đang mở.</p>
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

          <section class="vc-return-section">
            <div class="vc-return-section-title-wrap">
              <h4 class="kv-section-title">Ghi chú và thanh toán</h4>
            </div>
            <label class="kv-form-group">
              <span class="kv-form-label">Ghi chú</span>
              <textarea class="kv-form-control kv-form-control--textarea" name="note" placeholder="Nhập ghi chú (nếu có)"></textarea>
            </label>
            <label class="vc-return-checkbox-line"><input type="checkbox" name="cashEnabled"> <span>Ghi nhận Thu/Chi thực tế</span></label>
            <fieldset data-cash-fields hidden disabled class="vc-return-cash-box">
              <legend class="kv-section-title">Tiền thực hoàn</legend>
              <div class="store-fields product-fields vc-return-form-grid">
                <label class="kv-form-group">
                  <span class="kv-form-label">Tiền mặt</span>
                  <input class="kv-form-control" type="number" min="0" step="1" name="cash" value="0">
                </label>
                <label class="kv-form-group">
                  <span class="kv-form-label">Sổ tiền mặt</span>
                  <select class="kv-form-control" name="cashBook"></select>
                </label>
                <label class="kv-form-group">
                  <span class="kv-form-label">Chuyển khoản</span>
                  <input class="kv-form-control" type="number" min="0" step="1" name="transfer" value="0">
                </label>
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

    const host = document.querySelector('.kv-supplier-page #appRoot') || document.body;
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
    form.elements.price.addEventListener('input', updateSummary);

    form.elements.cashEnabled.addEventListener('change', () => {
      const fields = form.querySelector('[data-cash-fields]');
      fields.hidden = !form.elements.cashEnabled.checked;
      fields.disabled = fields.hidden;
      if (fields.hidden) {
        form.elements.cash.value = '0';
        form.elements.transfer.value = '0';
        form.elements.reconciled.checked = false;
      }
    });

    form.addEventListener('input', event => {
      if (event.target.matches('[data-allocation], [name="price"]')) updateSummary();
    });

    form.addEventListener('submit', save);
  }

  async function open(options) {
    if (options.supplierTab && window.isGlobalLoading?.()) return;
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
    overlay.querySelector('[data-save-return]').textContent = options.direction === 'customer' ? 'Xác nhận nhận vật chứa' : 'Xác nhận trả vật chứa';
    overlay.classList.add('is-visible');
    overlay.setAttribute('aria-hidden', 'false');
    form.querySelector('[data-return-error]').textContent = '';
    form.querySelector('[data-allocation-table]').textContent = 'Đang tải nguồn vật chứa…';
    form.querySelector('[data-return-source-summary]').hidden = true;
    form.querySelector('[data-cash-fields]').hidden = true;
    form.querySelector('[data-cash-fields]').disabled = true;
    overlay.querySelector('[data-save-return]').disabled = true;

    const opening = state;
    const showWait = options.supplierTab && typeof window.showGlobalLoading === 'function';
    if (showWait && window.showGlobalLoading('Đang tải vật chứa cần trả...') === false) {
      overlay.classList.remove('is-visible');
      overlay.setAttribute('aria-hidden', 'true');
      state = null;
      return;
    }
    try {
      const { direction, partyId, sourceType, sourceId } = options;
      const context = await api(root + '/context?' + params({ direction, partyId, sourceType, sourceId }));
      if (state !== opening) return;
      state.context = context;
      state.options.sourceId = state.options.sourceId || context.sourceId || '';
      state.lockedSourceId = state.options.sourceId || '';

      form.elements.party.innerHTML = '<option value="">Chọn đối tượng</option>' + context.parties.map(item => `<option value="${esc(item._id)}">${esc(item.ten_ncc || item.ten_khach_hang || item.ma_ncc || item.ma_khach_hang)}</option>`).join('');
      form.elements.party.value = context.partyId || options.partyId || '';
      form.elements.party.disabled = Boolean(context.sourceId || options.sourceId || options.supplierTab);
      if (options.supplierTab && form.elements.party.value !== options.partyId) {
        throw new Error('Nhà cung cấp của phiếu không còn hợp lệ. Vui lòng tải lại.');
      }

      form.elements.warehouse.innerHTML = '<option value="">Chọn kho</option>' + context.warehouses.map(item => `<option value="${esc(item._id)}">${esc(item.ten_kho || item.ma_kho)}</option>`).join('');
      form.elements.warehouse.value = context.khoId || (context.warehouses.length === 1 ? context.warehouses[0]._id : '');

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
    overlay.querySelector('[data-save-return]').disabled = true;

    if (!form.elements.party.value) {
      form.querySelector('[data-allocation-table]').textContent = 'Chọn đối tượng để xem nguồn.';
      renderSourceSummary();
      updateSummary();
      return;
    }

    const partyId = form.elements.party.value;
    const opening = state;
    const result = await api(root + '/balances?' + params({ direction: state.options.direction, partyId }));
    if (state !== opening || form.elements.party.value !== partyId) return;

    state.rows = result.rows.filter(row => matchesSource(row, state.options)
      && (!state.options.movementId || row.movement_id === state.options.movementId)
      && (!state.options.containerId || row.vat_chua_id === state.options.containerId));
    form.querySelector('[data-allocation-table]').innerHTML = allocationTable(state.rows, true, state.options.direction === 'supplier');
    overlay.querySelector('[data-save-return]').disabled = !state.rows.some(row => row.remaining && row.reconciled);
    renderSourceSummary();
    updateSummary();
  }

  async function save(event) {
    event.preventDefault();
    if (state.saving || !form.reportValidity()) return;

    const allocations = [...form.querySelectorAll('[data-allocation]')]
      .filter(input => Number(input.value) > 0)
      .map(input => ({
        movement_id: state.rows[Number(input.dataset.allocation)].movement_id,
        vat_chua_id: state.rows[Number(input.dataset.allocation)].vat_chua_id,
        so_luong: Number(input.value)
      }));

    if (!allocations.length) return showError(new Error('Vui lòng nhập số lượng trả vào chứng từ nguồn.'));
    if (form.elements.cashEnabled.checked && !form.elements.reconciled.checked) {
      return showError(new Error('Vui lòng xác nhận đã đối chiếu tiền thực hoàn.'));
    }

    const payload = {
      direction: state.options.direction,
      partyId: form.elements.party.value,
      kho_id: form.elements.warehouse.value,
      allocations,
      don_gia: Number(form.elements.price.value),
      ngay_thuc_hien: new Date(form.elements.date.value).toISOString(),
      ghi_chu: form.elements.note.value,
      ghi_nhan_thu_chi: form.elements.cashEnabled.checked,
      xac_nhan_doi_chieu: form.elements.reconciled.checked,
      request_key: state.requestKey,
      payment: {
        tien_mat: Number(form.elements.cash.value),
        chuyen_khoan: Number(form.elements.transfer.value),
        so_quy_tien_mat_id: form.elements.cashBook.value,
        so_quy_chuyen_khoan_id: form.elements.transferBook.value
      }
    };

    const showWait = state.options.supplierTab && typeof window.showGlobalLoading === 'function';
    if (showWait && window.showGlobalLoading('Đang lưu phiếu trả vật chứa...') === false) return;
    state.saving = true;
    overlay.querySelector('[data-save-return]').disabled = true;
    try {
      await api(root, payload);
      if (state.options.supplierTab) window.KvToast?.show({ icon: 'success', text: 'Đã lưu phiếu trả vật chứa.' });
      location.reload();
    } catch (error) {
      showError(error);
      state.saving = false;
      overlay.querySelector('[data-save-return]').disabled = false;
    } finally {
      if (showWait && !state.saving) window.hideGlobalLoading();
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
          const current = linkedHistory.get(key) || { ...item, quantity: 0 };
          current.quantity += Number(item.quantity || 0);
          linkedHistory.set(key, current);
        }));

        const allHistory = history.map(item => ({
          ...item,
          quantity: linkedHistory.get(item.kind + ':' + item.id)?.quantity ?? item.quantity,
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

        const canReturn = rows.some(row => row.reconciled && Number(row.remaining) > 0);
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
      const supplierTab = Boolean(openButton.closest('.supplier-containers'));
      open({
        direction: openButton.dataset.direction,
        partyId: openButton.dataset.partyId || '',
        sourceType: openButton.dataset.sourceType || '',
        sourceId: openButton.dataset.sourceId || '',
        supplierTab,
        movementId: supplierTab ? openButton.dataset.movementId || '' : '',
        containerId: supplierTab ? openButton.dataset.containerId || '' : ''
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
