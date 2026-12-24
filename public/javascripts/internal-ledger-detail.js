(function () {
  'use strict';
  const table = document.getElementById('internalLedgerTable');
  if (!table) return;
  let opened = null, request = null;
  const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c]);
  const money = value => Number(value || 0).toLocaleString('vi-VN') + ' VNĐ';
  const date = value => value && Number.isFinite(new Date(value).getTime()) ? new Date(value).toLocaleString('vi-VN') : '—';
  const sourceLink = (data) => {
    const prefix = data.sourceType === 'nhap_vat_chua' ? '/vat-chua?nhap_vat_chua=' : data.sourceType === 'xuat_vat_chua' ? '/vat-chua?xuat_vat_chua=' : '';
    return prefix ? `<a class="receipt-inline-link ref-link" href="${prefix}${encodeURIComponent(data.sourceId)}">${esc(data.sourceCode)}</a>` : esc(data.sourceCode);
  };
  function purchaseLink(data) {
    return document.querySelector('.kv-header[data-purchase-view="1"]')
      ? `<a class="receipt-inline-link ref-link" href="/nhap-hang?purchase=${encodeURIComponent(data.purchaseId)}">${esc(data.purchaseCode || data.purchaseId)}</a>`
      : esc(data.purchaseCode || data.purchaseId);
  }
  function close() {
    if (request) request.abort();
    request = null;
    if (!opened) return;
    opened.row.classList.remove('receipt-inline-main-row','is-open');
    opened.row.querySelector('.internal-ledger-detail-toggle').setAttribute('aria-expanded','false');
    opened.detail.remove();
    opened = null;
  }
  function render(data) {
    const increase = data.direction === 'tang', cancelled = data.status === 'cancelled';
    const field = (label,value) => `<div class="receipt-inline-field"><span>${esc(label)}</span><b>${esc(value || '—')}</b></div>`;
    return `<div class="receipt-inline-panel">
      <span class="receipt-inline-tab">Thông tin</span>
      <div class="receipt-inline-head"><div><div class="receipt-inline-title">${increase ? 'Ghi tăng nội bộ' : 'Ghi giảm nội bộ'} <span>${esc(data.code)}</span><span class="receipt-inline-badge ${cancelled ? 'no-account' : ''}">${cancelled ? 'Đã hủy' : 'Đã ghi nhận'}</span></div>
      <div class="receipt-inline-meta"><span>Người tạo: ${esc(data.creator)}</span><span>Thời gian: ${esc(date(data.date))}</span>${cancelled && data.cancelledAt ? `<span>Ngày hủy: ${esc(date(data.cancelledAt))}</span>` : ''}</div></div><div>${esc(data.store)}</div></div>
      <div class="receipt-inline-fields">
      <div class="receipt-inline-field"><span>Giá trị</span><b class="${increase ? 'blue' : 'red'}">${increase ? '+' : '-'} ${esc(money(data.amount))}</b></div>
      ${field('Loại thu chi',data.sourceLabel + (increase ? ' · Tăng nội bộ' : ' · Giảm nội bộ'))}
      ${field('Người nộp/nhận',data.supplier || data.customer)}${field('Nhóm',data.supplier ? 'Nhà cung cấp' : data.customer ? 'Khách hàng' : '—')}
      ${field('Sổ quỹ',data.book)}${field('Phương thức','Nội bộ')}${field('Ảnh hưởng tiền thực tế','Không')}${field('Trạng thái',cancelled ? 'Đã hủy' : 'Đã ghi nhận')}
      </div>
      <div class="receipt-inline-allocation"><div class="receipt-inline-allocation-title">Chứng từ liên quan</div><div class="receipt-related-docs-scroll"><table class="receipt-related-docs-table"><thead><tr><th>Loại chứng từ</th><th>Mã chứng từ</th></tr></thead><tbody><tr><td>${esc(data.sourceLabel)}</td><td>${sourceLink(data)}</td></tr>${data.purchaseId ? `<tr><td>Phiếu nhập hàng</td><td>${purchaseLink(data)}</td></tr>` : ''}</tbody></table></div></div>
      <div class="receipt-inline-note"><strong>Ghi chú:</strong> ${esc(data.note || 'Chưa có ghi chú')}</div>
      <div class="receipt-inline-actions"><span>Chỉ theo dõi giá trị nội bộ, không phải phiếu thu/chi tiền thực tế.</span><button type="button" class="btn btn-light" data-close-internal-detail>Đóng</button></div>
      </div>`;
  }
  async function toggle(row) {
    if (opened && opened.row === row) { close(); return; }
    close();
    const detail = document.createElement('tr');
    detail.className = 'receipt-inline-row internal-ledger-detail-row';
    const td = document.createElement('td'); td.colSpan = 9;
    td.innerHTML = '<div class="receipt-inline-panel" role="status">Đang tải thông tin...</div>';
    detail.append(td); row.after(detail);
    row.classList.add('receipt-inline-main-row','is-open');
    row.querySelector('.internal-ledger-detail-toggle').setAttribute('aria-expanded','true');
    const controller = new AbortController();
    request = controller; opened = {row,detail};
    try {
      const res = await fetch('/api/so-quy/internal/ledger/' + encodeURIComponent(row.dataset.internalId),{headers:{Accept:'application/json'},signal:controller.signal,cache:'no-store'});
      const json = await res.json();
      if (!res.ok || !json.success) throw new Error(json.message || 'Không tải được chi tiết.');
      if (request === controller) td.innerHTML = render(json.data);
    } catch (error) {
      if (request !== controller || error.name === 'AbortError') return;
      td.innerHTML = `<div class="receipt-inline-panel"><span role="alert">${esc(error.message || 'Không tải được chi tiết.')}</span> <button type="button" class="btn btn-light" data-close-internal-detail>Đóng</button></div>`;
    }
  }
  table.addEventListener('click',event => {
    if (event.target.closest('[data-close-internal-detail]')) { close(); return; }
    const row = event.target.closest('tr.internal-ledger-main-row');
    if (!row) return;
    if (event.target.closest('a,input,select,textarea,button') && !event.target.closest('.internal-ledger-detail-toggle')) return;
    toggle(row);
  });
})();
