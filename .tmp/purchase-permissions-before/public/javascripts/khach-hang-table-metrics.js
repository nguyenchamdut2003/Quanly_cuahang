(function(global) {
  'use strict';
  var table, sequence = 0, controller;
  var fields = {
    'tong-no': 'tong_no', 'tong-ban': 'tong_ban',
    'tong-ban-tru-tra-hang': 'tong_ban_tru_tra_hang',
    'tam-ung': 'tam_ung', 'tong-no-cuoi': 'tong_no_cuoi'
  };
  var totals = {
    'tong-no': 'totalDebt', 'tong-ban': 'totalSales',
    'tong-ban-tru-tra-hang': 'totalNetSales',
    'tam-ung': 'totalAdvance', 'tong-no-cuoi': 'totalFinalDebt'
  };
  function rows() { return Array.from(table.querySelectorAll('tr.customer-row[data-customer-id]')); }
  function setTone(el, value) {
    if (!el) return;
    el.classList.toggle('customer-money-positive', value > 0);
    el.classList.toggle('customer-money-negative', value < 0);
  }
  function display(value) { return Number(value).toLocaleString('vi-VN'); }
  function cellTarget(row, key) {
    var cell = row.querySelector('[data-field="' + key + '"]');
    return cell && (cell.querySelector('.js-customer-advance-link') || cell);
  }
  function markPending(row, text) {
    row.dataset.metricsPending = '1';
    row.dataset.metricTongNo = row.dataset.metricTamUng = row.dataset.metricTongNoCuoi = '';
    Object.keys(fields).forEach(function(key) {
      var el = cellTarget(row, key);
      if (el) { el.textContent = text; setTone(el, 0); }
    });
  }
  function updateRow(row, metric) {
    if (!metric || Object.keys(fields).some(function(key) { return !Number.isFinite(metric[fields[key]]); })) {
      markPending(row, '—'); return;
    }
    Object.keys(fields).forEach(function(key) {
      var el = cellTarget(row, key);
      if (el) { el.textContent = display(metric[fields[key]]); if (key === 'tong-no-cuoi') setTone(el, metric[fields[key]]); }
    });
    row.dataset.metricTongNo = String(metric.tong_no);
    row.dataset.metricTamUng = String(metric.tam_ung);
    row.dataset.metricTongNoCuoi = String(metric.tong_no_cuoi);
    row.dataset.metricsPending = '0';
  }
  function updateTotals(data, placeholder) {
    Object.keys(totals).forEach(function(key) {
      var el = table.querySelector('[data-summary-field="' + key + '"] strong');
      if (!el) return;
      var value = data && data[totals[key]];
      el.textContent = Number.isFinite(value) ? display(value) : placeholder;
      if (key === 'tong-no-cuoi') setTone(el, Number.isFinite(value) ? value : 0);
    });
  }
  function setRetry(visible) {
    var button = table.querySelector('[data-customer-metrics-retry]');
    if (button) { button.hidden = !visible; button.style.display = visible ? '' : 'none'; }
  }
  async function refresh(options) {
    if (!table) return;
    if (options && options.membershipChanged && table.dataset.financialFilter === '1') {
      // Financial mutations may change which rows match an amount filter.
      global.location.reload(); return;
    }
    var request = ++sequence;
    if (controller) controller.abort();
    controller = new AbortController();
    var signal = controller.signal;
    var params = new URLSearchParams(table.dataset.metricsQuery || '');
    params.set('ids', rows().map(function(row) { return row.dataset.customerId; }).join(','));
    rows().forEach(function(row) { markPending(row, '…'); });
    updateTotals(null, '…'); setRetry(false);
    try {
      var response = await fetch('/khach-hang/api/table-metrics?' + params.toString(), {
        credentials: 'same-origin', signal: signal,
        headers: { Accept: 'application/json', 'X-Requested-With': 'XMLHttpRequest' }
      });
      if (!response.ok) throw new Error('HTTP ' + response.status);
      var json = await response.json();
      if (!json.success || !json.data || !Array.isArray(json.data.rows) || !json.data.summaryTotals) throw new Error('Invalid metrics');
      if (request !== sequence) return;
      var map = new Map(json.data.rows.map(function(metric) { return [String(metric._id), metric]; }));
      rows().forEach(function(row) { updateRow(row, map.get(row.dataset.customerId)); });
      updateTotals(json.data.summaryTotals, '—');
    } catch (error) {
      if (request !== sequence || error.name === 'AbortError') return;
      rows().forEach(function(row) { markPending(row, '—'); });
      updateTotals(null, '—'); setRetry(true);
    }
  }
  function init() {
    table = document.querySelector('table[data-kv-master="khach-hang"]');
    if (!table) return;
    var button = table.querySelector('[data-customer-metrics-retry]');
    if (button) button.addEventListener('click', function() { refresh(); });
    if (table.dataset.metricsLazy === '1') refresh();
  }
  global.KvCustomerMetrics = { refresh: refresh };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})(window);
