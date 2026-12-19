document.addEventListener('DOMContentLoaded', function() {
  var pageMeta = {};
  try {
    var metaEl = document.getElementById('vatChuaPageMeta');
    pageMeta = metaEl && metaEl.textContent ? JSON.parse(metaEl.textContent) : {};
  } catch (_) {
    pageMeta = {};
  }

  function redirectImportResult(success, id) {
    var url = new URL(pageMeta.importListPage ? window.location.href : '/vat-chua', window.location.origin);
    ['mode', 'error', 'nhap_vat_chua', 'xuat_vat_chua'].forEach(function(key) { url.searchParams.delete(key); });
    url.searchParams.set('success', success);
    if (id) url.searchParams.set('nhap_vat_chua', id);
    window.location.href = url.pathname + url.search;
  }

  var masterTable = document.querySelector('table[data-kv-master="vat-chua"]');
  var kvVatChuaDetail = null;
  if (masterTable && typeof KvInlineDetail !== 'undefined') {
    kvVatChuaDetail = new KvInlineDetail({
      table: masterTable,
      colspan: 7,
      buildUrl: function(id) {
        return '/vat-chua/api/' + encodeURIComponent(id) + '/detail';
      }
    });
  }
  if (pageMeta.openDetailVatChuaId && kvVatChuaDetail) {
    kvVatChuaDetail.openById(pageMeta.openDetailVatChuaId);
    try {
      var detailUrl = new URL(window.location.href);
      if (detailUrl.searchParams.has('nhap_vat_chua')) {
        detailUrl.searchParams.delete('nhap_vat_chua');
      }
      if (detailUrl.searchParams.has('xuat_vat_chua')) {
        detailUrl.searchParams.delete('xuat_vat_chua');
      }
      if (!detailUrl.searchParams.has('nhap_vat_chua') && !detailUrl.searchParams.has('xuat_vat_chua')) {
        window.history.replaceState({}, '', detailUrl.pathname + (detailUrl.searchParams.toString() ? '?' + detailUrl.searchParams.toString() : ''));
      }
    } catch (_) {}
  }

  var overlay = document.getElementById('addVatChuaModalOverlay');
  var importOverlay = document.getElementById('importVatChuaModalOverlay');
  var openBtn = document.getElementById('openAddVatChuaModal');
  var openImportBtn = document.getElementById('openImportVatChuaModal');
  var closeBtn = document.getElementById('addVatChuaModalClose');
  var cancelBtn = document.getElementById('addVatChuaModalCancel');
  var importCloseBtn = document.getElementById('importVatChuaModalClose');
  var importCancelBtn = document.getElementById('importVatChuaModalCancel');
  var createForm = document.getElementById('vatChuaCreateForm');
  var importForm = document.getElementById('vatChuaImportForm');
  var importGiaVonInput = document.getElementById('importGiaVonInput');
  var importSoLuongInput = document.getElementById('importSoLuongInput');
  var importGrandTotal = document.getElementById('importGrandTotal');
  var importPaymentCash = document.getElementById('importPaymentCash');
  var importPaymentTransfer = document.getElementById('importPaymentTransfer');
  var importCashBookId = document.getElementById('importCashBookId');
  var importBankBookId = document.getElementById('importBankBookId');
  var importPayAllCashBtn = document.getElementById('importPayAllCashBtn');
  var importPayAllTransferBtn = document.getElementById('importPayAllTransferBtn');
  var importPaymentFormError = document.getElementById('importPaymentFormError');
  var importCashBookRequiredMark = document.getElementById('importCashBookRequiredMark');
  var importBankBookRequiredMark = document.getElementById('importBankBookRequiredMark');
  var importSupplierPayable = document.getElementById('importSupplierPayable');
  var importSupplierPaid = document.getElementById('importSupplierPaid');
  var importSupplierDebt = document.getElementById('importSupplierDebt');
  var editImportOverlay = document.getElementById('vcImportEditModalOverlay');
  var editImportForm = document.getElementById('vcImportEditForm');
  var editImportClose = document.getElementById('vcImportEditModalClose');
  var editImportCancel = document.getElementById('vcImportEditModalCancel');
  var editImportSave = document.getElementById('vcImportEditModalSave');
  var editImportId = document.getElementById('editNhapVatChuaId');
  var editImportSupplier = document.getElementById('editNhapVatChuaSupplier');
  var editImportSupplierHint = document.getElementById('editNhapVatChuaSupplierHint');
  var editImportVatChua = document.getElementById('editNhapVatChuaVatChua');
  var editImportQty = document.getElementById('editNhapVatChuaQty');
  var editImportGiaVon = document.getElementById('editNhapVatChuaGiaVon');
  var editImportNote = document.getElementById('editNhapVatChuaNote');
  var editImportGrandTotal = document.getElementById('editNhapVatChuaGrandTotal');
  var editImportPaid = document.getElementById('editNhapVatChuaPaid');
  var editImportReturned = document.getElementById('editNhapVatChuaReturned');
  var editImportReturnedLine = document.getElementById('editNhapVatChuaReturnedLine');
  var editImportPay = document.getElementById('editNhapVatChuaPay');
  var editImportDebt = document.getElementById('editNhapVatChuaDebt');
  var editImportError = document.getElementById('editNhapVatChuaError');
  var editImportSavedRow = null;
  var payImportOverlay = document.getElementById('vcImportPaymentModalOverlay');
  var payImportForm = document.getElementById('vcImportPaymentForm');
  var payImportClose = document.getElementById('vcImportPaymentModalClose');
  var payImportCancel = document.getElementById('vcImportPaymentModalCancel');
  var payImportSave = document.getElementById('vcImportPaymentModalSave');
  var payImportId = document.getElementById('payNhapVatChuaId');
  var payImportCode = document.getElementById('payNhapVatChuaCode');
  var payImportSupplier = document.getElementById('payNhapVatChuaSupplier');
  var payImportGrandTotal = document.getElementById('payNhapVatChuaGrandTotal');
  var payImportPaid = document.getElementById('payNhapVatChuaPaid');
  var payImportReturned = document.getElementById('payNhapVatChuaReturned');
  var payImportReturnedLine = document.getElementById('payNhapVatChuaReturnedLine');
  var payImportOutstanding = document.getElementById('payNhapVatChuaOutstanding');
  var payImportCash = document.getElementById('payNhapVatChuaCash');
  var payImportTransfer = document.getElementById('payNhapVatChuaTransfer');
  var payImportCashBook = document.getElementById('payNhapVatChuaCashBook');
  var payImportBankBook = document.getElementById('payNhapVatChuaBankBook');
  var payImportCashRequired = document.getElementById('payNhapVatChuaCashRequired');
  var payImportBankRequired = document.getElementById('payNhapVatChuaBankRequired');
  var payImportPayAllCash = document.getElementById('payNhapVatChuaPayAllCash');
  var payImportPayAllTransfer = document.getElementById('payNhapVatChuaPayAllTransfer');
  var payImportDebt = document.getElementById('payNhapVatChuaDebt');
  var payImportNote = document.getElementById('payNhapVatChuaNote');
  var payImportError = document.getElementById('payNhapVatChuaError');
  var payImportSavedRow = null;
  var payImportSubmitting = false;
  var returnImportOverlay = document.getElementById('vcImportReturnModalOverlay');
  var returnImportForm = document.getElementById('vcImportReturnForm');
  var vcImportReturnModalTitle = document.getElementById('vcImportReturnModalTitle');
  var returnImportClose = document.getElementById('vcImportReturnModalClose');
  var returnImportCancel = document.getElementById('vcImportReturnModalCancel');
  var returnImportSave = document.getElementById('vcImportReturnModalSave');
  var returnImportId = document.getElementById('returnNhapVatChuaId');
  var returnVatChuaId = document.getElementById('returnVatChuaId');
  var returnImportCode = document.getElementById('vcImportReturnCode');
  var returnImportQty = document.getElementById('returnVatChuaQty');
  var returnImportPrice = document.getElementById('returnVatChuaPrice');
  var returnImportTotal = document.getElementById('returnVatChuaTotal');
  var returnImportCash = document.getElementById('returnVatChuaCash');
  var returnImportTransfer = document.getElementById('returnVatChuaTransfer');
  var returnImportCashBook = document.getElementById('returnVatChuaCashBook');
  var returnImportBankBook = document.getElementById('returnVatChuaBankBook');
  var returnImportCashBookRequired = document.getElementById('returnVatChuaCashBookRequired');
  var returnImportBankRequired = document.getElementById('returnVatChuaBankRequired');
  var returnImportPayAllCash = document.getElementById('returnVatChuaPayAllCash');
  var returnImportPayAllTransfer = document.getElementById('returnVatChuaPayAllTransfer');
  var returnImportDebt = document.getElementById('returnVatChuaDebt');
  var returnImportError = document.getElementById('returnVatChuaError');
  var returnImportMode = 'create';
  var returnEditSourceId = '';
  var openStocktakeBtn = document.getElementById('openVatChuaStocktakeModal');
  var openExportBtn = document.getElementById('openVatChuaExportModal');
  var openDestroyBtn = document.getElementById('openVatChuaDestroyModal');
  var stocktakeOverlay = document.getElementById('vcStocktakeModalOverlay');
  var stocktakeForm = document.getElementById('vcStocktakeForm');
  var stocktakeBody = document.getElementById('vcStocktakeBody');
  var stocktakeSummary = document.getElementById('vcStocktakeSummary');
  var stocktakeError = document.getElementById('vcStocktakeError');
  var stocktakeSave = document.getElementById('vcStocktakeModalSave');
  var stocktakeClose = document.getElementById('vcStocktakeModalClose');
  var stocktakeCancel = document.getElementById('vcStocktakeModalCancel');
  var exportOverlay = document.getElementById('vcExportModalOverlay');
  var exportForm = document.getElementById('vcExportForm');
  var exportModalTitle = document.getElementById('vcExportModalTitle');
  var exportEditId = document.getElementById('exportEditId');
  var exportCustomerSelect = document.getElementById('exportCustomerSelect');
  var exportSupplierSelect = document.getElementById('exportSupplierSelect');
  var exportVatChuaSelect = document.getElementById('exportVatChuaSelect');
  var exportSoLuongInput = document.getElementById('exportSoLuongInput');
  var exportGhiChuInput = document.getElementById('exportGhiChuInput');
  var exportStockHint = document.getElementById('exportVatChuaStockHint');
  var exportPaymentBlock = document.getElementById('vcExportPaymentBlock');
  var exportVatChuaTotal = document.getElementById('exportVatChuaTotal');
  var exportVatChuaCash = document.getElementById('exportVatChuaCash');
  var exportVatChuaTransfer = document.getElementById('exportVatChuaTransfer');
  var exportVatChuaCashBook = document.getElementById('exportVatChuaCashBook');
  var exportVatChuaBankBook = document.getElementById('exportVatChuaBankBook');
  var exportVatChuaCashBookRequired = document.getElementById('exportVatChuaCashBookRequired');
  var exportVatChuaBankRequired = document.getElementById('exportVatChuaBankRequired');
  var exportVatChuaDebt = document.getElementById('exportVatChuaDebt');
  var exportVatChuaPayAllCash = document.getElementById('exportVatChuaPayAllCash');
  var exportVatChuaPayAllTransfer = document.getElementById('exportVatChuaPayAllTransfer');
  var exportError = document.getElementById('vcExportError');
  var exportSave = document.getElementById('vcExportModalSave');
  var exportClose = document.getElementById('vcExportModalClose');
  var exportCancel = document.getElementById('vcExportModalCancel');
  var exportEditOriginalVatChuaId = '';
  var exportEditOriginalQty = 0;
  var destroyOverlay = document.getElementById('vcDestroyModalOverlay');
  var destroyForm = document.getElementById('vcDestroyForm');
  var destroyBody = document.getElementById('vcDestroyBody');
  var destroySummary = document.getElementById('vcDestroySummary');
  var destroyError = document.getElementById('vcDestroyError');
  var destroySave = document.getElementById('vcDestroyModalSave');
  var destroyClose = document.getElementById('vcDestroyModalClose');
  var destroyCancel = document.getElementById('vcDestroyModalCancel');
  var cashBookOptions = [];
  var bankBookOptions = [];
  var selectAll = document.getElementById('selectAllVatChua');
  var checkboxes = Array.prototype.slice.call(document.querySelectorAll('.vat-chua-checkbox'));
  var customDateRange = document.getElementById('customDateRange');
  var createdRadios = Array.prototype.slice.call(document.querySelectorAll('input[name="created"]'));

  var fmt = function(n) {
    return Number(n || 0).toLocaleString('vi-VN');
  };
  var fmtMoney = function(n) {
    return fmt(n) + ' VNĐ';
  };
  var numeric = function(value) {
    return Math.max(0, Number(String(value || '').replace(/\./g, '').replace(/,/g, '').replace(/[^\d]/g, '').trim()) || 0);
  };
  function applyLiveVNFormat(el) {
    if (!el) return;
    var start = el.selectionStart == null ? el.value.length : el.selectionStart;
    var digitsBefore = String(el.value).slice(0, start).replace(/\D/g, '').length;
    var raw = String(el.value).replace(/\./g, '').replace(/,/g, '').replace(/[^\d]/g, '');
    if (!raw) {
      el.value = '';
      return;
    }
    var formatted = fmt(Number(raw));
    el.value = formatted;
    var pos = formatted.length;
    if (digitsBefore > 0) {
      var digits = 0;
      for (var i = 0; i < formatted.length; i++) {
        if (/\d/.test(formatted[i])) {
          digits++;
          if (digits === digitsBefore) {
            pos = i + 1;
            break;
          }
        }
      }
    } else {
      pos = 0;
    }
    try { el.setSelectionRange(pos, pos); } catch (_) {}
  }
  function bindVNNumberInput(el) {
    if (!el || el.dataset.vnBound === '1') return;
    el.dataset.vnBound = '1';
    el.addEventListener('input', function() {
      applyLiveVNFormat(el);
    });
    el.addEventListener('blur', function() {
      var n = numeric(el.value);
      el.value = n ? fmt(n) : '';
    });
  }

  function escapeHtml(value) {
    return String(value || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }
  function getVatChuaActionRows() {
    var checked = checkboxes.filter(function(cb) { return cb.checked; });
    var source = checked.length
      ? checked.map(function(cb) { return cb.closest('[data-vc-row]'); })
      : Array.prototype.slice.call(document.querySelectorAll('[data-vc-row]'));
    return source.filter(function(row) {
      return row && row.dataset.vcActive === '1';
    }).map(function(row) {
      return {
        id: row.dataset.vcId || '',
        code: row.dataset.vcCode || '',
        name: row.dataset.vcName || '',
        stock: Math.max(0, Number(row.dataset.vcStock || 0)),
        cost: Math.max(0, Number(row.dataset.vcCost || 0))
      };
    });
  }
  function setActionError(el, message) {
    if (!el) return;
    el.textContent = message || '';
    el.style.display = message ? 'block' : 'none';
  }
  function showVcActionModal(el) {
    if (!el) return;
    el.classList.add('is-visible');
  }
  function hideVcActionModal(el) {
    if (!el) return;
    el.classList.remove('is-visible');
  }
  function renderStocktakeRows() {
    var rows = getVatChuaActionRows();
    if (!rows.length) {
      alert('Không có vật chứa đang sử dụng để kiểm kho.');
      return false;
    }
    if (stocktakeBody) {
      stocktakeBody.innerHTML = rows.map(function(row) {
        return '<tr data-vc-stocktake-line data-id="' + escapeHtml(row.id) + '" data-stock="' + row.stock + '" data-cost="' + row.cost + '">' +
          '<td><strong class="kv-table-code">' + escapeHtml(row.code || '---') + '</strong></td>' +
          '<td class="kv-object-name">' + escapeHtml(row.name || '---') + '</td>' +
          '<td class="text-right">' + fmt(row.stock) + '</td>' +
          '<td><input class="kv-form-control kv-form-control--compact" type="number" min="0" step="1" value="' + row.stock + '" data-actual></td>' +
          '<td class="text-right" data-diff>0</td>' +
        '</tr>';
      }).join('');
    }
    if (document.getElementById('vcStocktakeNote')) document.getElementById('vcStocktakeNote').value = '';
    setActionError(stocktakeError, '');
    refreshStocktakeSummary();
    return true;
  }
  function refreshStocktakeSummary() {
    var lines = Array.prototype.slice.call(document.querySelectorAll('[data-vc-stocktake-line]'));
    var inc = 0;
    var dec = 0;
    lines.forEach(function(line) {
      var stock = Math.max(0, Number(line.dataset.stock || 0));
      var actual = Math.max(0, Math.floor(Number(line.querySelector('[data-actual]')?.value || 0)));
      var diff = actual - stock;
      var diffEl = line.querySelector('[data-diff]');
      if (diffEl) diffEl.textContent = diff > 0 ? ('+' + fmt(diff)) : fmt(diff);
      if (diff > 0) inc += diff;
      if (diff < 0) dec += Math.abs(diff);
    });
    if (stocktakeSummary) {
      stocktakeSummary.textContent = (inc || dec)
        ? ('Lệch tăng: ' + fmt(inc) + ' | Lệch giảm: ' + fmt(dec))
        : 'Chưa có chênh lệch';
    }
  }
  function renderDestroyRows() {
    var rows = getVatChuaActionRows().filter(function(row) { return row.stock > 0; });
    if (!rows.length) {
      alert('Không có vật chứa còn tồn để xuất hủy.');
      return false;
    }
    if (destroyBody) {
      destroyBody.innerHTML = rows.map(function(row) {
        return '<tr data-vc-destroy-line data-id="' + escapeHtml(row.id) + '" data-stock="' + row.stock + '">' +
          '<td><strong class="kv-table-code">' + escapeHtml(row.code || '---') + '</strong></td>' +
          '<td class="kv-object-name">' + escapeHtml(row.name || '---') + '</td>' +
          '<td class="text-right">' + fmt(row.stock) + '</td>' +
          '<td><input class="kv-form-control kv-form-control--compact" type="number" min="0" max="' + row.stock + '" step="1" value="0" data-destroy-qty></td>' +
          '<td><input class="kv-form-control kv-form-control--compact" type="text" value="' + (row.cost ? fmt(row.cost) : '') + '" inputmode="numeric" data-destroy-cost></td>' +
        '</tr>';
      }).join('');
      Array.prototype.slice.call(destroyBody.querySelectorAll('[data-destroy-cost]')).forEach(bindVNNumberInput);
    }
    if (document.getElementById('vcDestroyReason')) document.getElementById('vcDestroyReason').value = 'Hỏng/mất vật chứa';
    setActionError(destroyError, '');
    refreshDestroySummary();
    return true;
  }
  function refreshDestroySummary() {
    var lines = Array.prototype.slice.call(document.querySelectorAll('[data-vc-destroy-line]'));
    var qty = 0;
    var amount = 0;
    lines.forEach(function(line) {
      var rowQty = Math.max(0, Math.floor(Number(line.querySelector('[data-destroy-qty]')?.value || 0)));
      var cost = numeric(line.querySelector('[data-destroy-cost]')?.value || 0);
      qty += rowQty;
      amount += rowQty * cost;
    });
    if (destroySummary) {
      destroySummary.textContent = qty
        ? ('Tổng SL hủy: ' + fmt(qty) + ' | Tổng giá trị: ' + fmtMoney(amount))
        : 'Chưa nhập số lượng hủy';
    }
  }
  async function postVatChuaAction(url, payload, saveBtn, defaultText, submittingText) {
    if (saveBtn) {
      saveBtn.disabled = true;
      saveBtn.textContent = submittingText;
    }
    try {
      var res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      var data = await res.json();
      if (!data.success) throw new Error(data.message || 'Không thực hiện được thao tác.');
      var successKey = 'ok';
      if (url.indexOf('kiem-kho') >= 0) successKey = 'stocktake';
      else if (url.indexOf('xuat-huy') >= 0) successKey = 'destroyed';
      else if (url.indexOf('/xuat') >= 0) successKey = 'exported';
      window.location.href = '/vat-chua?success=' + encodeURIComponent(successKey);
    } catch (error) {
      if (saveBtn) {
        saveBtn.disabled = false;
        saveBtn.textContent = defaultText;
      }
      throw error;
    }
  }
  function getExportSelectedStock() {
    if (!exportVatChuaSelect || !exportVatChuaSelect.selectedOptions || !exportVatChuaSelect.selectedOptions[0]) return 0;
    var base = Math.max(0, Number(exportVatChuaSelect.selectedOptions[0].getAttribute('data-stock') || 0));
    var selectedId = String(exportVatChuaSelect.value || '');
    if (exportEditId && exportEditId.value && selectedId && selectedId === String(exportEditOriginalVatChuaId || '')) {
      base += Math.max(0, Number(exportEditOriginalQty || 0));
    }
    return base;
  }
  function refreshExportStockHint() {
    var stock = getExportSelectedStock();
    if (exportStockHint) {
      exportStockHint.textContent = exportVatChuaSelect && exportVatChuaSelect.value
        ? ('Tồn khả dụng: ' + fmt(stock))
        : 'Tồn khả dụng: —';
    }
    if (exportSoLuongInput) {
      exportSoLuongInput.max = stock > 0 ? String(stock) : '';
    }
  }
  function syncExportPartnerSelects(changed) {
    if (!exportCustomerSelect || !exportSupplierSelect) return;
    if (changed === 'customer' && exportCustomerSelect.value) {
      exportSupplierSelect.value = '';
    }
    if (changed === 'supplier' && exportSupplierSelect.value) {
      exportCustomerSelect.value = '';
    }
  }
  function getExportEstimatedTotal() {
    if (!exportVatChuaSelect || !exportVatChuaSelect.selectedOptions || !exportVatChuaSelect.selectedOptions[0]) return 0;
    var cost = Math.max(0, Number(exportVatChuaSelect.selectedOptions[0].getAttribute('data-cost') || 0));
    var qty = Math.max(0, Math.floor(Number(exportSoLuongInput && exportSoLuongInput.value || 0)));
    return Math.round(cost * qty);
  }
  function renderExportPaymentSummary() {
    var total = getExportEstimatedTotal();
    if (exportVatChuaTotal) exportVatChuaTotal.textContent = fmtMoney(total);
    var tienMat = numeric(exportVatChuaCash ? exportVatChuaCash.value : 0);
    var chuyenKhoan = numeric(exportVatChuaTransfer ? exportVatChuaTransfer.value : 0);
    if (tienMat + chuyenKhoan > total && total > 0) {
      var overflow = tienMat + chuyenKhoan - total;
      if (chuyenKhoan >= overflow) chuyenKhoan -= overflow;
      else {
        tienMat = Math.max(0, tienMat - (overflow - chuyenKhoan));
        chuyenKhoan = 0;
      }
    }
    if (exportVatChuaCash) exportVatChuaCash.value = fmt(tienMat);
    if (exportVatChuaTransfer) exportVatChuaTransfer.value = fmt(chuyenKhoan);
    var cashRequired = tienMat > 0;
    var bankRequired = chuyenKhoan > 0;
    if (exportVatChuaCashBook) {
      exportVatChuaCashBook.disabled = !cashRequired;
      if (!cashRequired) exportVatChuaCashBook.value = '';
      if (cashRequired && !exportVatChuaCashBook.value) exportVatChuaCashBook.value = autoSelectCashBook(cashBookOptions);
      exportVatChuaCashBook.classList.toggle('field-invalid', cashRequired && !String(exportVatChuaCashBook.value || '').trim());
    }
    if (exportVatChuaBankBook) {
      exportVatChuaBankBook.disabled = !bankRequired;
      if (!bankRequired) exportVatChuaBankBook.value = '';
      if (bankRequired && !exportVatChuaBankBook.value) exportVatChuaBankBook.value = autoSelectCashBook(bankBookOptions);
      exportVatChuaBankBook.classList.toggle('field-invalid', bankRequired && !String(exportVatChuaBankBook.value || '').trim());
    }
    if (exportVatChuaCashBookRequired) exportVatChuaCashBookRequired.style.display = cashRequired ? 'inline' : 'none';
    if (exportVatChuaBankRequired) exportVatChuaBankRequired.style.display = bankRequired ? 'inline' : 'none';
    if (exportVatChuaDebt) exportVatChuaDebt.textContent = fmtMoney(Math.max(total - tienMat - chuyenKhoan, 0));
  }
  function validateExportPayment() {
    var total = getExportEstimatedTotal();
    var tienMat = numeric(exportVatChuaCash ? exportVatChuaCash.value : 0);
    var chuyenKhoan = numeric(exportVatChuaTransfer ? exportVatChuaTransfer.value : 0);
    if (tienMat + chuyenKhoan > total && total > 0) {
      setActionError(exportError, 'Số tiền thu không được vượt tổng giá trị xuất.');
      return false;
    }
    if (tienMat > 0 && !String(exportVatChuaCashBook ? exportVatChuaCashBook.value : '').trim()) {
      setActionError(exportError, 'Vui lòng chọn sổ tiền mặt.');
      return false;
    }
    if (chuyenKhoan > 0 && !String(exportVatChuaBankBook ? exportVatChuaBankBook.value : '').trim()) {
      setActionError(exportError, 'Vui lòng chọn tài khoản chuyển khoản.');
      return false;
    }
    return true;
  }
  async function ensureExportCashBooks() {
    if (!cashBookOptions.length || !bankBookOptions.length) {
      try {
        var lists = await Promise.all([
          loadCashBooksByType('tien_mat'),
          loadCashBooksByType('chuyen_khoan')
        ]);
        cashBookOptions = lists[0];
        bankBookOptions = lists[1];
      } catch (_) {
        cashBookOptions = [];
        bankBookOptions = [];
      }
    }
    renderCashBookSelect(exportVatChuaCashBook, cashBookOptions, cashBookOptions.length ? 'Chọn sổ tiền mặt' : 'Chưa có sổ tiền mặt active');
    renderCashBookSelect(exportVatChuaBankBook, bankBookOptions, bankBookOptions.length ? 'Chọn tài khoản chuyển khoản' : 'Chưa có tài khoản active');
  }
  function resetExportModalFields() {
    if (exportEditId) exportEditId.value = '';
    exportEditOriginalVatChuaId = '';
    exportEditOriginalQty = 0;
    if (exportCustomerSelect) exportCustomerSelect.value = '';
    if (exportSupplierSelect) exportSupplierSelect.value = '';
    if (exportVatChuaSelect) exportVatChuaSelect.value = '';
    if (exportSoLuongInput) exportSoLuongInput.value = '';
    if (exportGhiChuInput) exportGhiChuInput.value = '';
    if (exportVatChuaCash) exportVatChuaCash.value = '0';
    if (exportVatChuaTransfer) exportVatChuaTransfer.value = '0';
    if (exportPaymentBlock) exportPaymentBlock.style.display = '';
    setActionError(exportError, '');
    if (exportModalTitle) exportModalTitle.textContent = 'Xuất vật chứa';
    if (exportSave) {
      exportSave.disabled = false;
      exportSave.textContent = 'Xuất';
    }
    refreshExportStockHint();
    renderExportPaymentSummary();
  }
  async function openExportModal() {
    if (!exportOverlay) return false;
    resetExportModalFields();
    await ensureExportCashBooks();
    renderExportPaymentSummary();
    showVcActionModal(exportOverlay);
    return true;
  }
  function closeExportModal() {
    hideVcActionModal(exportOverlay);
    resetExportModalFields();
  }
  async function openExportEditModal(id) {
    if (!exportOverlay || !id) return;
    setActionError(exportError, '');
    if (exportSave) exportSave.disabled = true;
    try {
      var res = await fetch('/vat-chua/xuat/' + encodeURIComponent(id) + '/edit', {
        credentials: 'same-origin',
        headers: { 'Accept': 'application/json', 'X-Requested-With': 'XMLHttpRequest' }
      });
      var json = await res.json();
      if (!res.ok || !json || !json.success) throw new Error((json && json.message) || 'Không tải được phiếu xuất vật chứa.');
      var row = json.data || {};
      if (row.edit_mode && row.edit_mode !== 'manual_export') {
        throw new Error('Phiếu này không phải xuất thủ công. Vui lòng dùng chức năng trả vật chứa.');
      }
      if (exportEditId) exportEditId.value = row._id || id;
      exportEditOriginalVatChuaId = row.vat_chua_id || '';
      exportEditOriginalQty = Math.max(0, Number(row.so_luong || 0));
      if (exportCustomerSelect) exportCustomerSelect.value = row.khach_hang_id || '';
      if (exportSupplierSelect) exportSupplierSelect.value = row.nha_cung_cap_id || '';
      if (exportVatChuaSelect) exportVatChuaSelect.value = row.vat_chua_id || '';
      if (exportSoLuongInput) exportSoLuongInput.value = row.so_luong || '';
      if (exportGhiChuInput) exportGhiChuInput.value = row.ghi_chu || '';
      if (exportVatChuaCash) exportVatChuaCash.value = '0';
      if (exportVatChuaTransfer) exportVatChuaTransfer.value = '0';
      if (exportPaymentBlock) exportPaymentBlock.style.display = 'none';
      if (exportModalTitle) exportModalTitle.textContent = 'Chỉnh sửa xuất vật chứa' + (row.ma_xuat_vat_chua ? (' — ' + row.ma_xuat_vat_chua) : '');
      if (exportSave) {
        exportSave.disabled = false;
        exportSave.textContent = 'Lưu';
      }
      refreshExportStockHint();
      renderExportPaymentSummary();
      showVcActionModal(exportOverlay);
    } catch (error) {
      alert(error && error.message ? error.message : 'Không tải được phiếu xuất vật chứa.');
      if (exportSave) {
        exportSave.disabled = false;
        exportSave.textContent = 'Xuất';
      }
    }
  }
  async function deleteManualExport(btn) {
    if (!btn) return;
    var id = String(btn.getAttribute('data-vc-export-id') || '').trim();
    var code = String(btn.getAttribute('data-vc-export-code') || '').trim();
    if (!id) return;
    if (!(await window.KvDeleteConfirm.ask('Xóa phiếu xuất ' + (code || '') + '? Tồn kho sẽ được hoàn lại.'))) return;
    try {
      var res = await fetch('/vat-chua/xuat/' + encodeURIComponent(id) + '/delete', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', 'Accept': 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
        body: JSON.stringify({})
      });
      var json = await res.json();
      if (!res.ok || !json || !json.success) throw new Error((json && json.message) || 'Không xóa được phiếu xuất vật chứa.');
      window.location.href = '/vat-chua?success=export_deleted&xuat_vat_chua=' + encodeURIComponent(id);
    } catch (error) {
      alert(error && error.message ? error.message : 'Không xóa được phiếu xuất vật chứa.');
    }
  }
  function cashBookLabel(book) {
    var bank = book && book.thong_tin_ngan_hang ? book.thong_tin_ngan_hang : {};
    var bankLabel = [bank.ten_ngan_hang, bank.so_tai_khoan].filter(Boolean).join(' - ');
    return bankLabel || (book && book.ten_so_quy) || 'Sổ quỹ';
  }
  function autoSelectCashBook(list) {
    var defaults = list.filter(function(book) { return book.mac_dinh; });
    if (defaults.length === 1) return String(defaults[0]._id);
    if (!defaults.length && list.length === 1) return String(list[0]._id);
    return '';
  }
  function renderCashBookSelect(select, list, placeholder) {
    if (!select) return;
    select.innerHTML = '<option value="">' + escapeHtml(placeholder) + '</option>' + list.map(function(book) {
      return '<option value="' + escapeHtml(book._id) + '">' + escapeHtml(cashBookLabel(book)) + '</option>';
    }).join('');
    select.value = autoSelectCashBook(list);
  }
  async function loadCashBooksByType(type) {
    var response = await fetch('/api/so-quy/active?loai_so_quy=' + encodeURIComponent(type), {
      headers: { 'Accept': 'application/json' }
    });
    var json = await response.json();
    if (!json || !json.success) throw new Error((json && json.message) || 'Không tải được danh sách sổ quỹ.');
    return (Array.isArray(json.items) ? json.items : [])
      .filter(function(book) { return String(book.loai_so_quy || '') === type && String(book.trang_thai || 'active') === 'active'; })
      .map(function(book) { return Object.assign({}, book, { _id: String(book._id || '') }); })
      .filter(function(book) { return book._id; });
  }
  async function loadActiveCashBooks() {
    var response = await fetch('/api/so-quy/active', {
      headers: { 'Accept': 'application/json' }
    });
    var json = await response.json();
    if (!json || !json.success) throw new Error((json && json.message) || 'Không tải được danh sách sổ quỹ.');
    return (Array.isArray(json.items) ? json.items : [])
      .filter(function(book) { return String(book.trang_thai || 'active') === 'active'; })
      .map(function(book) { return Object.assign({}, book, { _id: String(book._id || '') }); })
      .filter(function(book) { return book._id; });
  }
  async function loadImportPaymentCashBooks() {
    try {
      var lists = await Promise.all([
        loadCashBooksByType('tien_mat'),
        loadCashBooksByType('chuyen_khoan')
      ]);
      cashBookOptions = lists[0];
      bankBookOptions = lists[1];
      renderCashBookSelect(importCashBookId, cashBookOptions, cashBookOptions.length ? 'Chọn sổ tiền mặt' : 'Chưa có sổ tiền mặt active');
      renderCashBookSelect(importBankBookId, bankBookOptions, bankBookOptions.length ? 'Chọn tài khoản chuyển khoản' : 'Chưa có tài khoản active');
    } catch (error) {
      cashBookOptions = [];
      bankBookOptions = [];
      renderCashBookSelect(importCashBookId, [], 'Không tải được sổ tiền mặt');
      renderCashBookSelect(importBankBookId, [], 'Không tải được tài khoản');
    }
    renderImportPaymentSummary();
  }
  async function ensureEditPaymentCashBooks() {
    if (!cashBookOptions.length || !bankBookOptions.length) {
      try {
        var lists = await Promise.all([
          loadCashBooksByType('tien_mat'),
          loadCashBooksByType('chuyen_khoan')
        ]);
        cashBookOptions = lists[0];
        bankBookOptions = lists[1];
      } catch (_) {
        cashBookOptions = [];
        bankBookOptions = [];
      }
    }
    renderCashBookSelect(payImportCashBook, cashBookOptions, cashBookOptions.length ? 'Chọn sổ tiền mặt' : 'Chưa có sổ tiền mặt đang hoạt động');
    renderCashBookSelect(payImportBankBook, bankBookOptions, bankBookOptions.length ? 'Chọn tài khoản chuyển khoản' : 'Chưa có tài khoản đang hoạt động');
  }
  async function ensureReturnCashBooks() {
    if (!cashBookOptions.length || !bankBookOptions.length) {
      try {
        var lists = await Promise.all([
          loadCashBooksByType('tien_mat'),
          loadCashBooksByType('chuyen_khoan')
        ]);
        cashBookOptions = lists[0];
        bankBookOptions = lists[1];
      } catch (_) {
        cashBookOptions = [];
        bankBookOptions = [];
      }
    }
    renderCashBookSelect(returnImportCashBook, cashBookOptions, cashBookOptions.length ? 'Chọn sổ tiền mặt' : 'Chưa có sổ tiền mặt active');
    renderCashBookSelect(returnImportBankBook, bankBookOptions, bankBookOptions.length ? 'Chọn tài khoản chuyển khoản' : 'Chưa có tài khoản active');
  }
  function getImportGrandTotal() {
    var qty = Math.max(0, Math.floor(Number(importSoLuongInput ? importSoLuongInput.value : 0) || 0));
    var gia = numeric(importGiaVonInput ? importGiaVonInput.value : 0);
    return Math.round(gia * qty);
  }
  function getEditImportGrandTotal() {
    var qty = Math.max(0, Math.floor(Number(editImportQty ? editImportQty.value : 0) || 0));
    var gia = numeric(editImportGiaVon ? editImportGiaVon.value : 0);
    return Math.round(gia * qty);
  }
  function showImportPaymentError(message) {
    if (!importPaymentFormError) return;
    if (!message) {
      importPaymentFormError.style.display = 'none';
      importPaymentFormError.textContent = '';
      return;
    }
    importPaymentFormError.style.display = 'block';
    importPaymentFormError.textContent = message;
  }
  function showEditImportError(message) {
    if (!editImportError) return;
    if (!message) {
      editImportError.style.display = 'none';
      editImportError.textContent = '';
      return;
    }
    editImportError.style.display = 'block';
    editImportError.textContent = message;
  }
  function showReturnImportError(message) {
    if (!returnImportError) return;
    if (!message) {
      returnImportError.style.display = 'none';
      returnImportError.textContent = '';
      return;
    }
    returnImportError.style.display = 'block';
    returnImportError.textContent = message;
  }
  function renderImportPaymentSummary() {
    var grandTotal = getImportGrandTotal();
    if (importGrandTotal) importGrandTotal.textContent = fmtMoney(grandTotal);
    var tienMat = numeric(importPaymentCash ? importPaymentCash.value : 0);
    var chuyenKhoan = numeric(importPaymentTransfer ? importPaymentTransfer.value : 0);
    if (tienMat + chuyenKhoan > grandTotal && grandTotal > 0) {
      var overflow = tienMat + chuyenKhoan - grandTotal;
      if (chuyenKhoan >= overflow) chuyenKhoan -= overflow;
      else {
        tienMat = Math.max(0, tienMat - (overflow - chuyenKhoan));
        chuyenKhoan = 0;
      }
    }
    var daTra = tienMat + chuyenKhoan;
    if (importPaymentCash) importPaymentCash.value = fmt(tienMat);
    if (importPaymentTransfer) importPaymentTransfer.value = fmt(chuyenKhoan);
    var cashRequired = tienMat > 0;
    var bankRequired = chuyenKhoan > 0;
    if (importCashBookId) {
      importCashBookId.disabled = !cashRequired;
      if (!cashRequired) importCashBookId.value = '';
      if (cashRequired && !importCashBookId.value) importCashBookId.value = autoSelectCashBook(cashBookOptions);
      importCashBookId.classList.toggle('field-invalid', cashRequired && !String(importCashBookId.value || '').trim());
    }
    if (importBankBookId) {
      importBankBookId.disabled = !bankRequired;
      if (!bankRequired) importBankBookId.value = '';
      if (bankRequired && !importBankBookId.value) importBankBookId.value = autoSelectCashBook(bankBookOptions);
      importBankBookId.classList.toggle('field-invalid', bankRequired && !String(importBankBookId.value || '').trim());
    }
    if (importCashBookRequiredMark) importCashBookRequiredMark.style.display = cashRequired ? 'inline' : 'none';
    if (importBankBookRequiredMark) importBankBookRequiredMark.style.display = bankRequired ? 'inline' : 'none';
    var conNo = Math.max(grandTotal - daTra, 0);
    if (importSupplierPayable) importSupplierPayable.textContent = fmtMoney(grandTotal);
    if (importSupplierPaid) importSupplierPaid.textContent = fmtMoney(daTra);
    if (importSupplierDebt) importSupplierDebt.textContent = fmtMoney(conNo);
  }
  function renderEditImportPaymentSummary() {
    var grandTotal = getEditImportGrandTotal();
    if (editImportGrandTotal) editImportGrandTotal.textContent = fmtMoney(grandTotal);
    var paidAmount = Number(editImportSavedRow && editImportSavedRow.paid_amount || 0);
    var returnedAmount = Number(editImportSavedRow && editImportSavedRow.returned_amount || 0);
    if (editImportPaid) editImportPaid.textContent = fmtMoney(paidAmount);
    if (editImportReturned) editImportReturned.textContent = fmtMoney(returnedAmount);
    if (editImportReturnedLine) editImportReturnedLine.style.display = returnedAmount > 0 ? 'grid' : 'none';
    if (editImportDebt) editImportDebt.textContent = fmtMoney(Math.max(grandTotal - paidAmount - returnedAmount, 0));
    if (editImportPay) editImportPay.disabled = !editImportSavedRow || Number(editImportSavedRow.remaining_amount || 0) <= 0;
  }
  function renderPayImportSummary() {
    var row = payImportSavedRow || {};
    var outstanding = Number(row.remaining_amount || 0);
    if (payImportGrandTotal) payImportGrandTotal.textContent = fmtMoney(row.tong_tien || 0);
    if (payImportPaid) payImportPaid.textContent = fmtMoney(row.paid_amount || 0);
    if (payImportReturned) payImportReturned.textContent = fmtMoney(row.returned_amount || 0);
    if (payImportReturnedLine) payImportReturnedLine.style.display = Number(row.returned_amount || 0) > 0 ? 'grid' : 'none';
    if (payImportOutstanding) payImportOutstanding.textContent = fmtMoney(outstanding);
    var tienMat = numeric(payImportCash ? payImportCash.value : 0);
    var chuyenKhoan = numeric(payImportTransfer ? payImportTransfer.value : 0);
    var cashRequired = tienMat > 0;
    var bankRequired = chuyenKhoan > 0;
    if (payImportCashBook) {
      payImportCashBook.disabled = !cashRequired;
      if (!cashRequired) payImportCashBook.value = '';
      if (cashRequired && !payImportCashBook.value) payImportCashBook.value = autoSelectCashBook(cashBookOptions);
      payImportCashBook.classList.toggle('field-invalid', cashRequired && !String(payImportCashBook.value || '').trim());
    }
    if (payImportBankBook) {
      payImportBankBook.disabled = !bankRequired;
      if (!bankRequired) payImportBankBook.value = '';
      if (bankRequired && !payImportBankBook.value) payImportBankBook.value = autoSelectCashBook(bankBookOptions);
      payImportBankBook.classList.toggle('field-invalid', bankRequired && !String(payImportBankBook.value || '').trim());
    }
    if (payImportCashRequired) payImportCashRequired.style.display = cashRequired ? 'inline' : 'none';
    if (payImportBankRequired) payImportBankRequired.style.display = bankRequired ? 'inline' : 'none';
    if (payImportDebt) payImportDebt.textContent = fmtMoney(Math.max(outstanding - tienMat - chuyenKhoan, 0));
    if (payImportSave) payImportSave.disabled = payImportSubmitting || outstanding <= 0;
  }
  function getReturnImportTotal() {
    var qty = Math.max(0, Math.floor(Number(returnImportQty ? returnImportQty.value : 0) || 0));
    var price = numeric(returnImportPrice ? returnImportPrice.value : 0);
    return Math.round(qty * price);
  }
  function renderReturnImportSummary() {
    var total = getReturnImportTotal();
    if (returnImportTotal) returnImportTotal.textContent = fmtMoney(total);
    var tienMat = numeric(returnImportCash ? returnImportCash.value : 0);
    var chuyenKhoan = numeric(returnImportTransfer ? returnImportTransfer.value : 0);
    if (tienMat + chuyenKhoan > total && total > 0) {
      var overflow = tienMat + chuyenKhoan - total;
      if (chuyenKhoan >= overflow) chuyenKhoan -= overflow;
      else {
        tienMat = Math.max(0, tienMat - (overflow - chuyenKhoan));
        chuyenKhoan = 0;
      }
    }
    if (returnImportCash) returnImportCash.value = fmt(tienMat);
    if (returnImportTransfer) returnImportTransfer.value = fmt(chuyenKhoan);
    var cashRequired = tienMat > 0;
    var bankRequired = chuyenKhoan > 0;
    if (returnImportCashBook) {
      returnImportCashBook.disabled = !cashRequired;
      if (!cashRequired) returnImportCashBook.value = '';
      if (cashRequired && !returnImportCashBook.value) returnImportCashBook.value = autoSelectCashBook(cashBookOptions);
      returnImportCashBook.classList.toggle('field-invalid', cashRequired && !String(returnImportCashBook.value || '').trim());
    }
    if (returnImportBankBook) {
      returnImportBankBook.disabled = !bankRequired;
      if (!bankRequired) returnImportBankBook.value = '';
      if (bankRequired && !returnImportBankBook.value) returnImportBankBook.value = autoSelectCashBook(bankBookOptions);
      returnImportBankBook.classList.toggle('field-invalid', bankRequired && !String(returnImportBankBook.value || '').trim());
    }
    if (returnImportCashBookRequired) returnImportCashBookRequired.style.display = cashRequired ? 'inline' : 'none';
    if (returnImportBankRequired) returnImportBankRequired.style.display = bankRequired ? 'inline' : 'none';
    if (returnImportDebt) returnImportDebt.textContent = fmtMoney(Math.max(total - tienMat - chuyenKhoan, 0));
  }
  function validateImportPayment() {
    showImportPaymentError('');
    var grandTotal = getImportGrandTotal();
    if (grandTotal <= 0) {
      showImportPaymentError('Vui lòng nhập giá vốn và số lượng hợp lệ.');
      return false;
    }
    var tienMat = numeric(importPaymentCash ? importPaymentCash.value : 0);
    var chuyenKhoan = numeric(importPaymentTransfer ? importPaymentTransfer.value : 0);
    var daTra = tienMat + chuyenKhoan;
    if (daTra > grandTotal) {
      showImportPaymentError('Số tiền thanh toán không được vượt tổng tiền.');
      return false;
    }
    if (tienMat > 0 && !String(importCashBookId ? importCashBookId.value : '').trim()) {
      showImportPaymentError('Vui lòng chọn sổ tiền mặt.');
      if (importCashBookId) importCashBookId.focus();
      return false;
    }
    if (chuyenKhoan > 0 && !String(importBankBookId ? importBankBookId.value : '').trim()) {
      showImportPaymentError('Vui lòng chọn tài khoản chuyển khoản.');
      if (importBankBookId) importBankBookId.focus();
      return false;
    }
    return true;
  }
  function validateEditImport() {
    showEditImportError('');
    var grandTotal = getEditImportGrandTotal();
    if (!String(editImportSupplier ? editImportSupplier.value : '').trim()) {
      showEditImportError('Vui lòng chọn nhà cung cấp.');
      if (editImportSupplier) editImportSupplier.focus();
      return false;
    }
    if (!String(editImportVatChua ? editImportVatChua.value : '').trim()) {
      showEditImportError('Vui lòng chọn vật chứa.');
      if (editImportVatChua) editImportVatChua.focus();
      return false;
    }
    if (grandTotal <= 0) {
      showEditImportError('Vui lòng nhập số lượng và giá vốn hợp lệ.');
      return false;
    }
    if (grandTotal < Number(editImportSavedRow && editImportSavedRow.tong_tien || 0)
      && grandTotal < Number(editImportSavedRow && editImportSavedRow.paid_amount || 0) + Number(editImportSavedRow && editImportSavedRow.returned_amount || 0)) {
      showEditImportError('Tổng tiền không được nhỏ hơn tổng số tiền đã trả và giá trị đã trả hàng.');
      return false;
    }
    return true;
  }

  function clearUrlMode(mode) {
    if (window.location.search.indexOf('mode=' + mode) < 0) return;
    var url = new URL(window.location.href);
    url.searchParams.delete('mode');
    url.searchParams.delete('error');
    window.history.replaceState({}, '', url.pathname + (url.searchParams.toString() ? '?' + url.searchParams.toString() : ''));
  }

  function openModal() {
    if (!overlay) return;
    if (importOverlay) importOverlay.classList.remove('is-visible');
    overlay.classList.add('is-visible');
  }
  function closeModal() {
    if (!overlay) return;
    overlay.classList.remove('is-visible');
    clearUrlMode('create');
  }
  function openImportModal() {
    if (!importOverlay) return;
    if (overlay) overlay.classList.remove('is-visible');
    importOverlay.classList.add('is-visible');
    loadImportPaymentCashBooks();
    renderImportPaymentSummary();
  }
  function closeImportModal() {
    if (!importOverlay) return;
    importOverlay.classList.remove('is-visible');
    clearUrlMode('nhap');
  }
  function closeEditImportModal() {
    if (!editImportOverlay) return;
    editImportOverlay.classList.remove('is-visible');
    if (editImportError) {
      editImportError.style.display = 'none';
      editImportError.textContent = '';
    }
  }
  function closePayImportModal() {
    if (payImportSubmitting) return;
    if (payImportOverlay) payImportOverlay.classList.remove('is-visible');
    setActionError(payImportError, '');
  }
  function closeReturnImportModal() {
    if (!returnImportOverlay) return;
    returnImportOverlay.classList.remove('is-visible');
    returnImportMode = 'create';
    returnEditSourceId = '';
    if (vcImportReturnModalTitle) vcImportReturnModalTitle.textContent = 'Trả vật chứa';
    if (returnImportError) {
      returnImportError.style.display = 'none';
      returnImportError.textContent = '';
    }
    if (returnImportSave) returnImportSave.disabled = false;
  }
  function closeStocktakeModal() {
    hideVcActionModal(stocktakeOverlay);
    setActionError(stocktakeError, '');
    if (stocktakeSave) {
      stocktakeSave.disabled = false;
      stocktakeSave.textContent = 'Cân bằng kho';
    }
  }
  function closeDestroyModal() {
    hideVcActionModal(destroyOverlay);
    setActionError(destroyError, '');
    if (destroySave) {
      destroySave.disabled = false;
      destroySave.textContent = 'Xuất hủy';
    }
  }

  if (openBtn) openBtn.addEventListener('click', openModal);
  if (openImportBtn) openImportBtn.addEventListener('click', openImportModal);
  if (openStocktakeBtn) openStocktakeBtn.addEventListener('click', function() {
    if (renderStocktakeRows()) showVcActionModal(stocktakeOverlay);
  });
  if (openExportBtn) openExportBtn.addEventListener('click', openExportModal);
  if (openDestroyBtn) openDestroyBtn.addEventListener('click', function() {
    if (renderDestroyRows()) showVcActionModal(destroyOverlay);
  });
  if (closeBtn) closeBtn.addEventListener('click', closeModal);
  if (cancelBtn) cancelBtn.addEventListener('click', closeModal);
  if (stocktakeClose) stocktakeClose.addEventListener('click', closeStocktakeModal);
  if (stocktakeCancel) stocktakeCancel.addEventListener('click', closeStocktakeModal);
  if (exportClose) exportClose.addEventListener('click', closeExportModal);
  if (exportCancel) exportCancel.addEventListener('click', closeExportModal);
  if (destroyClose) destroyClose.addEventListener('click', closeDestroyModal);
  if (destroyCancel) destroyCancel.addEventListener('click', closeDestroyModal);
  if (importCloseBtn) importCloseBtn.addEventListener('click', closeImportModal);
  if (importCancelBtn) importCancelBtn.addEventListener('click', closeImportModal);
  if (overlay) {
    if (overlay.getAttribute('data-auto-open') === '1') openModal();
  }
  if (importOverlay) {
    var importModalContent = importOverlay.querySelector('.modal-content');
    if (importModalContent) {
      importModalContent.addEventListener('click', function(e) {
        e.stopPropagation();
      });
    }
    if (importOverlay.getAttribute('data-auto-open') === '1') openImportModal();
  }
  document.addEventListener('keydown', function(e) {
    if (e.key === 'Escape') {
      if ((payImportOverlay && payImportOverlay.classList.contains('is-visible'))
        || (editImportOverlay && editImportOverlay.classList.contains('is-visible'))) {
        return;
      }
      closeImportModal();
      closeReturnImportModal();
      closeExportModal();
      closeStocktakeModal();
      closeDestroyModal();
      var vcDocOverlay = document.getElementById('vcDocumentModalOverlay');
      if (vcDocOverlay) vcDocOverlay.classList.remove('is-visible');
      closeVcImportTrashModal();
    }
  });

  if (exportCustomerSelect) {
    exportCustomerSelect.addEventListener('change', function() {
      syncExportPartnerSelects('customer');
    });
  }
  if (exportSupplierSelect) {
    exportSupplierSelect.addEventListener('change', function() {
      syncExportPartnerSelects('supplier');
    });
  }
  if (exportVatChuaSelect) {
    exportVatChuaSelect.addEventListener('change', function() {
      refreshExportStockHint();
      renderExportPaymentSummary();
    });
  }
  if (exportSoLuongInput) {
    exportSoLuongInput.addEventListener('input', renderExportPaymentSummary);
    exportSoLuongInput.addEventListener('change', renderExportPaymentSummary);
  }
  [exportVatChuaCash, exportVatChuaTransfer].forEach(function(el) {
    if (!el) return;
    el.addEventListener('input', function() {
      applyLiveVNFormat(el);
      renderExportPaymentSummary();
    });
    el.addEventListener('blur', renderExportPaymentSummary);
  });
  if (exportVatChuaPayAllCash) {
    exportVatChuaPayAllCash.addEventListener('click', function() {
      var total = getExportEstimatedTotal();
      var transfer = numeric(exportVatChuaTransfer ? exportVatChuaTransfer.value : 0);
      if (exportVatChuaCash) exportVatChuaCash.value = fmt(Math.max(0, total - transfer));
      renderExportPaymentSummary();
    });
  }
  if (exportVatChuaPayAllTransfer) {
    exportVatChuaPayAllTransfer.addEventListener('click', function() {
      var total = getExportEstimatedTotal();
      var cash = numeric(exportVatChuaCash ? exportVatChuaCash.value : 0);
      if (exportVatChuaTransfer) exportVatChuaTransfer.value = fmt(Math.max(0, total - cash));
      renderExportPaymentSummary();
    });
  }

  if (stocktakeBody) stocktakeBody.addEventListener('input', refreshStocktakeSummary);
  if (destroyBody) destroyBody.addEventListener('input', refreshDestroySummary);
  if (stocktakeForm) {
    stocktakeForm.addEventListener('submit', async function(e) {
      e.preventDefault();
      setActionError(stocktakeError, '');
      var items = Array.prototype.slice.call(document.querySelectorAll('[data-vc-stocktake-line]')).map(function(line) {
        var stock = Math.max(0, Number(line.dataset.stock || 0));
        var actual = Math.max(0, Math.floor(Number(line.querySelector('[data-actual]')?.value || 0)));
        return {
          vat_chua_id: line.dataset.id || '',
          so_luong_thuc_te: actual,
          gia_von: Math.max(0, Number(line.dataset.cost || 0)),
          _changed: actual !== stock
        };
      }).filter(function(item) { return item.vat_chua_id && item._changed; });
      if (!items.length) {
        setActionError(stocktakeError, 'Không có chênh lệch cần cân bằng.');
        return;
      }
      try {
        await postVatChuaAction('/vat-chua/kiem-kho', {
          items: items,
          ghi_chu: document.getElementById('vcStocktakeNote')?.value || ''
        }, stocktakeSave, 'Cân bằng kho', 'Đang cân bằng...');
      } catch (error) {
        setActionError(stocktakeError, error.message || 'Không kiểm kho được vật chứa.');
      }
    });
  }
  if (exportForm) {
    exportForm.addEventListener('submit', async function(e) {
      e.preventDefault();
      setActionError(exportError, '');
      var editId = exportEditId ? String(exportEditId.value || '').trim() : '';
      var customerId = exportCustomerSelect ? String(exportCustomerSelect.value || '').trim() : '';
      var supplierId = exportSupplierSelect ? String(exportSupplierSelect.value || '').trim() : '';
      var vatChuaId = exportVatChuaSelect ? String(exportVatChuaSelect.value || '').trim() : '';
      var qty = Math.max(0, Math.floor(Number(exportSoLuongInput && exportSoLuongInput.value || 0)));
      var stock = getExportSelectedStock();

      if (customerId && supplierId) {
        setActionError(exportError, 'Chỉ chọn một đối tượng: khách hàng hoặc nhà cung cấp.');
        return;
      }
      if (!customerId && !supplierId) {
        setActionError(exportError, 'Vui lòng chọn khách hàng hoặc nhà cung cấp.');
        return;
      }
      if (!vatChuaId) {
        setActionError(exportError, 'Vui lòng chọn vật chứa.');
        return;
      }
      if (qty <= 0) {
        setActionError(exportError, 'Vui lòng nhập số lượng xuất hợp lệ.');
        return;
      }
      if (qty > stock) {
        setActionError(exportError, 'Số lượng xuất không được vượt tồn kho (' + fmt(stock) + ').');
        return;
      }

      var payload = {
        khach_hang_id: customerId,
        nha_cung_cap_id: supplierId,
        vat_chua_id: vatChuaId,
        so_luong: qty,
        ghi_chu: exportGhiChuInput ? String(exportGhiChuInput.value || '').trim() : ''
      };

      try {
        if (editId) {
          if (exportSave) {
            exportSave.disabled = true;
            exportSave.textContent = 'Đang lưu...';
          }
          var res = await fetch('/vat-chua/xuat/' + encodeURIComponent(editId) + '/edit', {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'Content-Type': 'application/json', 'Accept': 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
            body: JSON.stringify(payload)
          });
          var json = await res.json();
          if (!res.ok || !json || !json.success) throw new Error((json && json.message) || 'Không cập nhật được phiếu xuất.');
          window.location.href = '/vat-chua?success=export_updated&xuat_vat_chua=' + encodeURIComponent(editId);
        } else {
          if (!validateExportPayment()) return;
          payload.payment_v2 = '1';
          payload.chi_tiet_thanh_toan = {
            tien_mat: numeric(exportVatChuaCash ? exportVatChuaCash.value : 0),
            so_quy_tien_mat_id: exportVatChuaCashBook ? exportVatChuaCashBook.value : '',
            chuyen_khoan: numeric(exportVatChuaTransfer ? exportVatChuaTransfer.value : 0),
            so_quy_chuyen_khoan_id: exportVatChuaBankBook ? exportVatChuaBankBook.value : '',
            tien_tra_khach: 0
          };
          await postVatChuaAction('/vat-chua/xuat', payload, exportSave, 'Xuất', 'Đang xuất...');
        }
      } catch (error) {
        setActionError(exportError, error.message || 'Không xuất được vật chứa.');
        if (exportSave) {
          exportSave.disabled = false;
          exportSave.textContent = editId ? 'Lưu' : 'Xuất';
        }
      }
    });
  }
  if (destroyForm) {
    destroyForm.addEventListener('submit', async function(e) {
      e.preventDefault();
      setActionError(destroyError, '');
      var items = Array.prototype.slice.call(document.querySelectorAll('[data-vc-destroy-line]')).map(function(line) {
        var stock = Math.max(0, Number(line.dataset.stock || 0));
        var qty = Math.max(0, Math.floor(Number(line.querySelector('[data-destroy-qty]')?.value || 0)));
        return {
          vat_chua_id: line.dataset.id || '',
          so_luong: qty,
          gia_von: numeric(line.querySelector('[data-destroy-cost]')?.value || 0),
          _valid: qty > 0 && qty <= stock
        };
      }).filter(function(item) { return item.vat_chua_id && item.so_luong > 0; });
      if (!items.length) {
        setActionError(destroyError, 'Vui lòng nhập ít nhất một số lượng xuất hủy.');
        return;
      }
      var invalid = items.some(function(item) { return !item._valid; });
      if (invalid) {
        setActionError(destroyError, 'Số lượng xuất hủy không được vượt tồn kho.');
        return;
      }
      try {
        await postVatChuaAction('/vat-chua/xuat-huy', {
          items: items,
          ly_do_huy: document.getElementById('vcDestroyReason')?.value || ''
        }, destroySave, 'Xuất hủy', 'Đang xuất hủy...');
      } catch (error) {
        setActionError(destroyError, error.message || 'Không xuất hủy được vật chứa.');
      }
    });
  }

  if (importGiaVonInput) bindVNNumberInput(importGiaVonInput);
  if (importGiaVonInput) importGiaVonInput.addEventListener('input', renderImportPaymentSummary);
  if (importGiaVonInput) importGiaVonInput.addEventListener('blur', renderImportPaymentSummary);
  if (importSoLuongInput) importSoLuongInput.addEventListener('input', renderImportPaymentSummary);
  if (importPaymentCash) importPaymentCash.addEventListener('input', renderImportPaymentSummary);
  if (importPaymentTransfer) importPaymentTransfer.addEventListener('input', renderImportPaymentSummary);
  if (importPayAllCashBtn) {
    importPayAllCashBtn.addEventListener('click', function() {
      var total = getImportGrandTotal();
      if (importPaymentCash) importPaymentCash.value = fmt(total);
      if (importPaymentTransfer) importPaymentTransfer.value = '0';
      renderImportPaymentSummary();
    });
  }
  if (importPayAllTransferBtn) {
    importPayAllTransferBtn.addEventListener('click', function() {
      var total = getImportGrandTotal();
      if (importPaymentTransfer) importPaymentTransfer.value = fmt(total);
      if (importPaymentCash) importPaymentCash.value = '0';
      renderImportPaymentSummary();
    });
  }
  if (importForm) {
    var importSubmitting = false;
    importForm.addEventListener('submit', function(e) {
      if (importSubmitting) { e.preventDefault(); return; }
      renderImportPaymentSummary();
      if (!validateImportPayment()) {
        e.preventDefault();
        return;
      }
      if (importCashBookId && importCashBookId.disabled) importCashBookId.disabled = false;
      if (importBankBookId && importBankBookId.disabled) importBankBookId.disabled = false;
      if (importGiaVonInput) {
        importGiaVonInput.value = String(numeric(importGiaVonInput.value));
      }
      if (importPaymentCash) importPaymentCash.value = String(numeric(importPaymentCash.value));
      if (importPaymentTransfer) importPaymentTransfer.value = String(numeric(importPaymentTransfer.value));
      importSubmitting = true;
      var submitButton = document.querySelector('[type="submit"][form="vatChuaImportForm"]');
      if (submitButton) submitButton.disabled = true;
    });
    window.addEventListener('pageshow', function() {
      importSubmitting = false;
      var submitButton = document.querySelector('[type="submit"][form="vatChuaImportForm"]');
      if (submitButton) submitButton.disabled = false;
    });
  }

  if (importPaymentCash) bindVNNumberInput(importPaymentCash);
  if (importPaymentTransfer) bindVNNumberInput(importPaymentTransfer);

  if (pageMeta.flashError && pageMeta.formMode === 'nhap') {
    showImportPaymentError(pageMeta.flashError);
  }

  async function openEditImportModal(id) {
    if (!editImportOverlay || !id) return;
    showEditImportError('');
    if (editImportSave) editImportSave.disabled = true;
    try {
      var res = await fetch('/vat-chua/nhap/' + encodeURIComponent(id) + '/edit', {
        credentials: 'same-origin',
        headers: { 'Accept': 'application/json', 'X-Requested-With': 'XMLHttpRequest' }
      });
      var json = await res.json();
      if (!res.ok || !json || !json.success) throw new Error((json && json.message) || 'Không tải được phiếu nhập vật chứa.');
      var row = json.data || {};
      editImportSavedRow = row;
      if (editImportId) editImportId.value = id;
      if (editImportSupplier) editImportSupplier.value = row.nha_cung_cap_id || '';
      if (editImportSupplier) editImportSupplier.disabled = row.can_change_supplier === false;
      if (editImportSupplierHint) editImportSupplierHint.style.display = row.can_change_supplier === false ? 'block' : 'none';
      if (editImportVatChua) editImportVatChua.value = row.vat_chua_id || '';
      if (editImportQty) editImportQty.value = row.so_luong || '';
      if (editImportGiaVon) editImportGiaVon.value = row.gia_von ? fmt(row.gia_von) : '';
      if (editImportNote) editImportNote.value = row.ghi_chu || '';
      renderEditImportPaymentSummary();
      editImportOverlay.classList.add('is-visible');
      if (editImportSave) editImportSave.disabled = false;
    } catch (error) {
      alert(error && error.message ? error.message : 'Không tải được phiếu nhập vật chứa.');
    }
  }

  async function submitEditImport() {
    renderEditImportPaymentSummary();
    if (!validateEditImport()) return;
    var id = String(editImportId ? editImportId.value : '').trim();
    if (!id) return;
    if (editImportSave) editImportSave.disabled = true;
    var payload = {
      nha_cung_cap_id: editImportSupplier ? editImportSupplier.value : '',
      vat_chua_id: editImportVatChua ? editImportVatChua.value : '',
      so_luong: editImportQty ? editImportQty.value : '',
      gia_von: String(numeric(editImportGiaVon ? editImportGiaVon.value : 0)),
      ghi_chu: editImportNote ? editImportNote.value : ''
    };
    try {
      var res = await fetch('/vat-chua/nhap/' + encodeURIComponent(id) + '/edit', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', 'Accept': 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
        body: JSON.stringify(payload)
      });
      var json = await res.json();
      if (!res.ok || !json || !json.success) throw new Error((json && json.message) || 'Không cập nhật được phiếu nhập vật chứa.');
      redirectImportResult('import_updated', id);
    } catch (error) {
      showEditImportError(error && error.message ? error.message : 'Không cập nhật được phiếu nhập vật chứa.');
      if (editImportSave) editImportSave.disabled = false;
    }
  }

  function hasUnsavedImportChanges() {
    var row = editImportSavedRow;
    if (!row) return false;
    return String(editImportSupplier ? editImportSupplier.value : '') !== String(row.nha_cung_cap_id || '')
      || String(editImportVatChua ? editImportVatChua.value : '') !== String(row.vat_chua_id || '')
      || Number(editImportQty ? editImportQty.value : 0) !== Number(row.so_luong || 0)
      || numeric(editImportGiaVon ? editImportGiaVon.value : 0) !== Number(row.gia_von || 0)
      || String(editImportNote ? editImportNote.value : '').trim() !== String(row.ghi_chu || '').trim();
  }

  async function openPayImportModal(id, fromEdit) {
    if (!payImportOverlay || !id || payImportSubmitting) return;
    if (fromEdit && hasUnsavedImportChanges()) {
      showEditImportError('Vui lòng lưu thay đổi phiếu nhập trước khi thanh toán.');
      return;
    }
    if (fromEdit && editImportPay) editImportPay.disabled = true;
    try {
      var results = await Promise.all([
        fetch('/vat-chua/nhap/' + encodeURIComponent(id) + '/edit', {
          credentials: 'same-origin',
          headers: { 'Accept': 'application/json', 'X-Requested-With': 'XMLHttpRequest' }
        }),
        ensureEditPaymentCashBooks()
      ]);
      var res = results[0];
      var json = await res.json();
      if (!res.ok || !json || !json.success) throw new Error((json && json.message) || 'Không tải được thông tin thanh toán.');
      payImportSavedRow = json.data || {};
      if (fromEdit) {
        editImportSavedRow.paid_amount = payImportSavedRow.paid_amount;
        editImportSavedRow.returned_amount = payImportSavedRow.returned_amount;
        editImportSavedRow.remaining_amount = payImportSavedRow.remaining_amount;
        renderEditImportPaymentSummary();
      }
      if (payImportId) payImportId.value = id;
      if (payImportCode) payImportCode.textContent = payImportSavedRow.ma_nhap_vat_chua || '';
      if (payImportSupplier) payImportSupplier.textContent = payImportSavedRow.doi_tuong_ten || 'Nhà cung cấp';
      if (payImportCash) payImportCash.value = '0';
      if (payImportTransfer) payImportTransfer.value = '0';
      if (payImportCashBook) payImportCashBook.value = '';
      if (payImportBankBook) payImportBankBook.value = '';
      if (payImportNote) payImportNote.value = '';
      setActionError(payImportError, Number(payImportSavedRow.remaining_amount || 0) > 0 ? '' : 'Phiếu nhập đã được thanh toán đủ.');
      renderPayImportSummary();
      payImportOverlay.classList.add('is-visible');
    } catch (error) {
      var message = error && error.message ? error.message : 'Không tải được thông tin thanh toán.';
      if (fromEdit) showEditImportError(message);
      else alert(message);
    } finally {
      if (fromEdit) renderEditImportPaymentSummary();
    }
  }

  async function submitPayImport() {
    if (payImportSubmitting) return;
    setActionError(payImportError, '');
    var id = String(payImportId ? payImportId.value : '').trim();
    var tienMat = numeric(payImportCash ? payImportCash.value : 0);
    var chuyenKhoan = numeric(payImportTransfer ? payImportTransfer.value : 0);
    var amount = tienMat + chuyenKhoan;
    var outstanding = Number(payImportSavedRow && payImportSavedRow.remaining_amount || 0);
    if (!id || !payImportSavedRow) return;
    if (amount <= 0) {
      setActionError(payImportError, 'Vui lòng nhập số tiền thanh toán lớn hơn 0.');
      return;
    }
    if (amount > outstanding) {
      setActionError(payImportError, 'Số tiền thanh toán không được vượt số tiền cần trả.');
      return;
    }
    if (tienMat > 0 && !String(payImportCashBook ? payImportCashBook.value : '').trim()) {
      setActionError(payImportError, 'Vui lòng chọn sổ tiền mặt.');
      if (payImportCashBook) payImportCashBook.focus();
      return;
    }
    if (chuyenKhoan > 0 && !String(payImportBankBook ? payImportBankBook.value : '').trim()) {
      setActionError(payImportError, 'Vui lòng chọn tài khoản chuyển khoản.');
      if (payImportBankBook) payImportBankBook.focus();
      return;
    }
    payImportSubmitting = true;
    if (payImportSave) payImportSave.textContent = 'Đang thanh toán...';
    if (payImportClose) payImportClose.disabled = true;
    if (payImportCancel) payImportCancel.disabled = true;
    renderPayImportSummary();
    try {
      var res = await fetch('/vat-chua/nhap/' + encodeURIComponent(id) + '/pay', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', 'Accept': 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
        body: JSON.stringify({
          payment_v2: true,
          ghi_chu: payImportNote ? payImportNote.value : '',
          chi_tiet_thanh_toan: {
            tien_mat: tienMat,
            so_quy_tien_mat_id: payImportCashBook ? payImportCashBook.value : '',
            chuyen_khoan: chuyenKhoan,
            so_quy_chuyen_khoan_id: payImportBankBook ? payImportBankBook.value : '',
            tien_tra_khach: 0
          }
        })
      });
      var json = await res.json();
      if (!res.ok || !json || !json.success) throw new Error((json && json.message) || 'Không thanh toán được phiếu nhập vật chứa.');
      redirectImportResult('import_paid', id);
    } catch (error) {
      setActionError(payImportError, error && error.message ? error.message : 'Không thanh toán được phiếu nhập vật chứa.');
      payImportSubmitting = false;
      if (payImportSave) payImportSave.textContent = 'Thanh toán';
      if (payImportClose) payImportClose.disabled = false;
      if (payImportCancel) payImportCancel.disabled = false;
      renderPayImportSummary();
    }
  }

  [payImportCash, payImportTransfer].forEach(bindVNNumberInput);
  [payImportCash, payImportTransfer, payImportCashBook, payImportBankBook].forEach(function(el) {
    function updatePayment() {
      setActionError(payImportError, '');
      renderPayImportSummary();
    }
    if (el) el.addEventListener('input', updatePayment);
    if (el) el.addEventListener('change', updatePayment);
  });
  if (payImportPayAllCash) payImportPayAllCash.addEventListener('click', function() {
    if (payImportCash) payImportCash.value = fmt(payImportSavedRow && payImportSavedRow.remaining_amount || 0);
    if (payImportTransfer) payImportTransfer.value = '0';
    renderPayImportSummary();
  });
  if (payImportPayAllTransfer) payImportPayAllTransfer.addEventListener('click', function() {
    if (payImportTransfer) payImportTransfer.value = fmt(payImportSavedRow && payImportSavedRow.remaining_amount || 0);
    if (payImportCash) payImportCash.value = '0';
    renderPayImportSummary();
  });
  if (editImportPay) editImportPay.addEventListener('click', function() {
    openPayImportModal(editImportId ? editImportId.value : '', true);
  });
  if (payImportForm) payImportForm.addEventListener('submit', function(e) {
    e.preventDefault();
    submitPayImport();
  });
  if (payImportClose) payImportClose.addEventListener('click', closePayImportModal);
  if (payImportCancel) payImportCancel.addEventListener('click', closePayImportModal);

  [editImportGiaVon].forEach(bindVNNumberInput);
  [editImportQty, editImportGiaVon].forEach(function(el) {
    if (el) el.addEventListener('input', renderEditImportPaymentSummary);
    if (el) el.addEventListener('change', renderEditImportPaymentSummary);
  });
  if (editImportForm) {
    editImportForm.addEventListener('submit', function(e) {
      e.preventDefault();
      submitEditImport();
    });
  }
  if (editImportClose) editImportClose.addEventListener('click', closeEditImportModal);
  if (editImportCancel) editImportCancel.addEventListener('click', closeEditImportModal);
  [returnImportPrice, returnImportCash, returnImportTransfer].forEach(bindVNNumberInput);
  [returnImportQty, returnImportPrice, returnImportCash, returnImportTransfer, returnImportCashBook, returnImportBankBook].forEach(function(el) {
    if (el) el.addEventListener('input', renderReturnImportSummary);
    if (el) el.addEventListener('change', renderReturnImportSummary);
  });
  if (returnImportPayAllCash) {
    returnImportPayAllCash.addEventListener('click', function() {
      if (returnImportCash) returnImportCash.value = fmt(getReturnImportTotal());
      if (returnImportTransfer) returnImportTransfer.value = '0';
      renderReturnImportSummary();
    });
  }
  if (returnImportPayAllTransfer) {
    returnImportPayAllTransfer.addEventListener('click', function() {
      if (returnImportTransfer) returnImportTransfer.value = fmt(getReturnImportTotal());
      if (returnImportCash) returnImportCash.value = '0';
      renderReturnImportSummary();
    });
  }
  if (returnImportForm) {
    returnImportForm.addEventListener('submit', function(e) {
      e.preventDefault();
      submitReturnImport();
    });
  }
  if (returnImportClose) returnImportClose.addEventListener('click', closeReturnImportModal);
  if (returnImportCancel) returnImportCancel.addEventListener('click', closeReturnImportModal);

  if (selectAll && checkboxes.length > 0) {
    selectAll.addEventListener('change', function() {
      checkboxes.forEach(function(item) { item.checked = selectAll.checked; });
    });
    checkboxes.forEach(function(item) {
      item.addEventListener('change', function() {
        selectAll.checked = checkboxes.length > 0 && checkboxes.every(function(row) { return row.checked; });
      });
    });
  }

  createdRadios.forEach(function(radio) {
    radio.addEventListener('change', function() {
      if (!customDateRange) return;
      customDateRange.classList.toggle('is-visible', radio.value === 'custom' && radio.checked);
    });
  });

  Array.prototype.slice.call(document.querySelectorAll('.pill-btn[data-target-input]')).forEach(function(btn) {
    btn.addEventListener('click', function() {
      var targetId = btn.getAttribute('data-target-input');
      var value = btn.getAttribute('data-value');
      var input = targetId ? document.getElementById(targetId) : null;
      if (input) input.value = value;
      var row = btn.closest('.pill-row');
      if (row) {
        Array.prototype.slice.call(row.querySelectorAll('.pill-btn')).forEach(function(item) {
          item.classList.toggle('is-active', item === btn);
        });
      }
    });
  });

  var vcDocumentOverlay = document.getElementById('vcDocumentModalOverlay');
  var vcDocumentBody = document.getElementById('vcDocumentModalBody');
  var vcDocumentTitle = document.getElementById('vcDocumentModalTitle');
  var vcDocumentClose = document.getElementById('vcDocumentModalClose');
  var vcImportTrashOverlay = document.getElementById('vcImportTrashModalOverlay');
  var vcImportTrashBody = document.getElementById('vcImportTrashModalBody');
  var vcImportTrashClose = document.getElementById('vcImportTrashModalClose');
  var vcImportTrashCancel = document.getElementById('vcImportTrashModalCancel');
  var vcImportTrashConfirm = document.getElementById('vcImportTrashModalConfirm');
  var vcImportTrashIds = [];
  var vcImportTrashPreview = null;

  function closeVcDocumentModal() {
    if (vcDocumentOverlay) vcDocumentOverlay.classList.remove('is-visible');
  }
  function openVcDocumentModal(kind, id) {
    if (!vcDocumentOverlay || !vcDocumentBody || !kind || !id) return;
    if (vcDocumentTitle) vcDocumentTitle.textContent = 'Chi tiết chứng từ';
    vcDocumentBody.innerHTML = '<p class="vc-doc-modal-loading kv-form-help kv-text-muted">Đang tải chi tiết...</p>';
    vcDocumentOverlay.classList.add('is-visible');
    fetch('/vat-chua/api/document/' + encodeURIComponent(kind) + '/' + encodeURIComponent(id), {
      credentials: 'same-origin',
      headers: { 'X-Requested-With': 'XMLHttpRequest' }
    })
      .then(function(res) {
        if (!res.ok) throw new Error('HTTP ' + res.status);
        return res.text();
      })
      .then(function(html) {
        vcDocumentBody.innerHTML = html;
        var codeEl = vcDocumentBody.querySelector('[data-vc-doc-code]');
        if (codeEl && vcDocumentTitle) {
          var docCode = String(codeEl.getAttribute('data-vc-doc-code') || '').trim();
          vcDocumentTitle.textContent = docCode ? ('Chi tiết ' + docCode) : 'Chi tiết chứng từ';
        }
      })
      .catch(function() {
        vcDocumentBody.innerHTML = '<div class="vc-doc-modal-error kv-form-error"><p>Không tải được chi tiết chứng từ.</p></div>';
      });
  }

  function closeVcImportTrashModal() {
    if (vcImportTrashOverlay) vcImportTrashOverlay.classList.remove('is-visible');
    vcImportTrashIds = [];
    vcImportTrashPreview = null;
    if (vcImportTrashConfirm) vcImportTrashConfirm.disabled = true;
  }
  function renderVcImportTrashPreview(preview) {
    if (!vcImportTrashBody) return;
    var items = Array.isArray(preview && preview.items) ? preview.items : [];
    var groups = Array.isArray(preview && preview.aggregate_groups) ? preview.aggregate_groups : [];
    if (vcImportTrashConfirm) vcImportTrashConfirm.disabled = !(preview && preview.can_proceed);
    var html = '<p class="vc-trash-desc kv-form-help kv-text-secondary">Phiếu nhập vật chứa sẽ được đưa vào thùng rác. Tồn vật chứa được trừ lại và phiếu chi liên quan trong sổ quỹ sẽ bị đưa vào thùng rác cùng phiếu.</p>';
    items.forEach(function(item) {
      if (!item.can_trash && item.block_reason) {
        html += '<div class="vc-trash-alert is-error kv-form-error">' + escapeHtml(item.ma_nhap_vat_chua || item.nhap_vat_chua_id) + ': ' + escapeHtml(item.block_reason) + '</div>';
      }
      (item.warnings || []).forEach(function(warn) {
        html += '<div class="vc-trash-alert is-warn kv-form-help">' + escapeHtml(item.ma_nhap_vat_chua || '') + (item.ma_nhap_vat_chua ? ' - ' : '') + escapeHtml(warn) + '</div>';
      });
    });
    html += '<ul class="vc-trash-list">' + items.map(function(item) {
      var status = item.can_trash ? 'Có thể xóa' : escapeHtml(item.block_reason || 'Không thể xóa');
      var label = [item.ma_nhap_vat_chua, item.doi_tuong_ten].filter(Boolean).join(' - ');
      return '<li class="kv-table-secondary kv-text-secondary"><span><strong class="kv-object-name">' + escapeHtml(label || item.nhap_vat_chua_id) + '</strong><br>Số lượng: ' + fmt(item.tong_so_luong || 0) + ' · Tổng tiền: ' + fmtMoney(item.tong_tien || 0) + '</span><b class="kv-table-text">' + status + '</b></li>';
    }).join('') + '</ul>';
    if (groups.length) {
      html += '<ul class="vc-trash-groups kv-table-secondary kv-text-secondary">' + groups.map(function(group) {
        var samples = Array.isArray(group.samples) && group.samples.length ? ' (' + escapeHtml(group.samples.join(', ')) + ')' : '';
        return '<li>' + escapeHtml(group.label || 'Dữ liệu liên quan') + ': <strong class="kv-table-secondary">' + fmt(group.count || 0) + '</strong>' + samples + '</li>';
      }).join('') + '</ul>';
    } else {
      html += '<p class="vc-trash-desc kv-form-help kv-text-secondary">Không có phiếu chi bị kéo theo.</p>';
    }
    vcImportTrashBody.innerHTML = html;
  }
  async function openVcImportTrashModal(id) {
    if (!vcImportTrashOverlay || !vcImportTrashBody || !id) return;
    vcImportTrashIds = [id];
    vcImportTrashPreview = null;
    if (vcImportTrashConfirm) vcImportTrashConfirm.disabled = true;
    vcImportTrashBody.innerHTML = '<p class="vc-trash-loading kv-form-help kv-text-muted">Đang kiểm tra dữ liệu liên quan...</p>';
    vcImportTrashOverlay.classList.add('is-visible');
    try {
      var checked = await window.KvDeleteConfirm.check(async function() {
        var res = await fetch('/vat-chua/nhap/trash/preview', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', 'Accept': 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
        body: JSON.stringify({ nhap_vat_chua_ids: vcImportTrashIds })
      });
      return { response: res, payload: await res.json() };
      });
      var res = checked.response, json = checked.payload;
      if (!res.ok || !json || !json.success) throw new Error((json && json.message) || 'Không kiểm tra được dữ liệu liên quan.');
      vcImportTrashPreview = json.data;
      renderVcImportTrashPreview(vcImportTrashPreview);
    } catch (error) {
      vcImportTrashBody.innerHTML = '<div class="vc-trash-alert is-error kv-form-error">' + escapeHtml(error && error.message ? error.message : 'Không kiểm tra được dữ liệu liên quan.') + '</div>';
    }
  }
  async function confirmVcImportTrash() {
    if (!vcImportTrashPreview || !vcImportTrashPreview.can_proceed || !vcImportTrashIds.length || !vcImportTrashConfirm) return;
    vcImportTrashConfirm.disabled = true;
    try {
      var res = await fetch('/vat-chua/nhap/trash/move', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', 'Accept': 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
        body: JSON.stringify({ nhap_vat_chua_ids: vcImportTrashIds })
      });
      var json = await res.json();
      if (!res.ok || !json || !json.success) throw new Error((json && json.message) || 'Không đưa được phiếu nhập vật chứa vào thùng rác.');
      redirectImportResult('import_deleted');
    } catch (error) {
      vcImportTrashBody.innerHTML = '<div class="vc-trash-alert is-error kv-form-error">' + escapeHtml(error && error.message ? error.message : 'Không đưa được phiếu nhập vật chứa vào thùng rác.') + '</div>';
      vcImportTrashConfirm.disabled = false;
    }
  }
  function closeVcDocActionMenus(exceptMenu) {
    document.querySelectorAll('.vc-doc-action-menu.is-open').forEach(function(menu) {
      if (exceptMenu && menu === exceptMenu) return;
      menu.classList.remove('is-open');
      var toggle = menu.querySelector('[data-vc-doc-menu-toggle]');
      if (toggle) toggle.setAttribute('aria-expanded', 'false');
    });
  }
  function positionVcDocActionMenu(menu) {
    if (!menu) return;
    var toggle = menu.querySelector('[data-vc-doc-menu-toggle]');
    var dropdown = menu.querySelector('.vc-doc-action-dropdown');
    if (!toggle || !dropdown) return;
    var rect = toggle.getBoundingClientRect();
    var width = dropdown.offsetWidth || 160;
    var height = dropdown.offsetHeight || 120;
    var left = Math.min(window.innerWidth - width - 8, Math.max(8, rect.right - width));
    var top = rect.bottom + 4;
    if (top + height > window.innerHeight - 8) top = Math.max(8, rect.top - height - 4);
    dropdown.style.left = left + 'px';
    dropdown.style.top = top + 'px';
  }
  async function returnVcImport(btn) {
    if (!btn) return;
    var id = btn.getAttribute('data-vc-import-id') || '';
    var vatChuaId = btn.getAttribute('data-vc-id') || '';
    var maxQty = Math.max(0, Number(btn.getAttribute('data-vc-import-qty') || 0));
    var answer = window.prompt('Nhập số lượng vật chứa cần trả', maxQty ? String(maxQty) : '');
    if (answer == null) return;
    var qty = Math.max(0, Math.floor(Number(String(answer).replace(/\./g, '').replace(/,/g, '').replace(/[^\d]/g, '').trim()) || 0));
    if (!id || !vatChuaId || qty <= 0) {
      alert('Vui lòng nhập số lượng trả hợp lệ.');
      return;
    }
    try {
      var res = await fetch('/vat-chua/nhap/' + encodeURIComponent(id) + '/return', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', 'Accept': 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
        body: JSON.stringify({ vat_chua_id: vatChuaId, so_luong: qty })
      });
      var json = await res.json();
      if (!res.ok || !json || !json.success) throw new Error((json && json.message) || 'Không trả được vật chứa.');
      redirectImportResult('returned', id);
    } catch (error) {
      alert(error && error.message ? error.message : 'Không trả được vật chứa.');
    }
  }

  async function openReturnImportModal(btn) {
    if (!returnImportOverlay || !btn) return;
    var id = btn.getAttribute('data-vc-import-id') || '';
    var vatChuaId = btn.getAttribute('data-vc-id') || '';
    if (!id || !vatChuaId) return;
    await ensureReturnCashBooks();
    returnImportMode = 'create';
    returnEditSourceId = id;
    if (vcImportReturnModalTitle) vcImportReturnModalTitle.textContent = 'Trả vật chứa';
    showReturnImportError('');
    if (returnImportId) returnImportId.value = id;
    if (returnVatChuaId) returnVatChuaId.value = vatChuaId;
    if (returnImportCode) returnImportCode.textContent = 'Phiếu nhập ' + (btn.getAttribute('data-vc-import-code') || '');
    if (returnImportQty) returnImportQty.value = Math.max(1, Math.floor(Number(btn.getAttribute('data-vc-import-qty') || 1) || 1));
    if (returnImportPrice) returnImportPrice.value = fmt(Math.max(0, Number(btn.getAttribute('data-vc-import-price') || 0)));
    if (returnImportCash) returnImportCash.value = '0';
    if (returnImportTransfer) returnImportTransfer.value = '0';
    renderReturnImportSummary();
    returnImportOverlay.classList.add('is-visible');
  }
  async function openReturnEditModal(id) {
    if (!returnImportOverlay || !id) return;
    await ensureReturnCashBooks();
    returnImportMode = 'edit';
    returnEditSourceId = '';
    showReturnImportError('');
    if (returnImportSave) returnImportSave.disabled = true;
    if (vcImportReturnModalTitle) vcImportReturnModalTitle.textContent = 'Chỉnh sửa trả vật chứa';
    returnImportOverlay.classList.add('is-visible');
    try {
      var res = await fetch('/vat-chua/xuat/' + encodeURIComponent(id) + '/edit', {
        credentials: 'same-origin',
        headers: { 'Accept': 'application/json', 'X-Requested-With': 'XMLHttpRequest' }
      });
      var json = await res.json();
      if (!res.ok || !json || !json.success) throw new Error((json && json.message) || 'Không tải được phiếu trả vật chứa.');
      var data = json.data || {};
      returnEditSourceId = data.source_id || '';
      if (returnImportId) returnImportId.value = data._id || id;
      if (returnVatChuaId) returnVatChuaId.value = data.vat_chua_id || '';
      if (returnImportCode) returnImportCode.textContent = 'Phiếu trả ' + (data.ma_xuat_vat_chua || '');
      if (returnImportQty) returnImportQty.value = Math.max(1, Math.floor(Number(data.so_luong || 1) || 1));
      if (returnImportPrice) returnImportPrice.value = fmt(Math.max(0, Number(data.gia_tra || 0)));
      var payment = data.payment || {};
      if (returnImportCash) returnImportCash.value = fmt(payment.tien_mat || 0);
      if (returnImportTransfer) returnImportTransfer.value = fmt(payment.chuyen_khoan || 0);
      if (returnImportCashBook) returnImportCashBook.value = payment.so_quy_tien_mat_id || '';
      if (returnImportBankBook) returnImportBankBook.value = payment.so_quy_chuyen_khoan_id || '';
      renderReturnImportSummary();
      if (returnImportSave) returnImportSave.disabled = false;
    } catch (error) {
      showReturnImportError(error && error.message ? error.message : 'Không tải được phiếu trả vật chứa.');
      if (returnImportSave) returnImportSave.disabled = false;
    }
  }
  async function deleteReturnVatChua(btn) {
    if (!btn) return;
    var id = String(btn.getAttribute('data-vc-return-id') || '').trim();
    var code = String(btn.getAttribute('data-vc-return-code') || '').trim();
    if (!id) return;
    if (!(await window.KvDeleteConfirm.ask('Xóa phiếu trả vật chứa ' + (code || '') + '? Tồn kho sẽ được hoàn lại và phiếu thu liên quan sẽ bị hủy.'))) return;
    try {
      var res = await fetch('/vat-chua/xuat/' + encodeURIComponent(id) + '/delete', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', 'Accept': 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
        body: JSON.stringify({})
      });
      var json = await res.json();
      if (!res.ok || !json || !json.success) throw new Error((json && json.message) || 'Không xóa được phiếu trả vật chứa.');
      redirectImportResult('returned');
    } catch (error) {
      alert(error && error.message ? error.message : 'Không xóa được phiếu trả vật chứa.');
    }
  }
  function validateReturnImport() {
    showReturnImportError('');
    var total = getReturnImportTotal();
    var qty = Math.max(0, Math.floor(Number(returnImportQty ? returnImportQty.value : 0) || 0));
    var price = numeric(returnImportPrice ? returnImportPrice.value : 0);
    var tienMat = numeric(returnImportCash ? returnImportCash.value : 0);
    var chuyenKhoan = numeric(returnImportTransfer ? returnImportTransfer.value : 0);
    var received = tienMat + chuyenKhoan;
    if (qty <= 0) {
      showReturnImportError('Vui lòng nhập số lượng trả hợp lệ.');
      if (returnImportQty) returnImportQty.focus();
      return false;
    }
    if (price <= 0 || total <= 0) {
      showReturnImportError('Vui lòng nhập giá trả hợp lệ.');
      if (returnImportPrice) returnImportPrice.focus();
      return false;
    }
    if (received > total) {
      showReturnImportError('Số tiền thu không được vượt tổng giá trị trả.');
      if (returnImportTransfer && chuyenKhoan > 0) returnImportTransfer.focus();
      else if (returnImportCash) returnImportCash.focus();
      return false;
    }
    if (tienMat > 0 && !String(returnImportCashBook ? returnImportCashBook.value : '').trim()) {
      showReturnImportError('Vui lòng chọn sổ tiền mặt.');
      if (returnImportCashBook) returnImportCashBook.focus();
      return false;
    }
    if (chuyenKhoan > 0 && !String(returnImportBankBook ? returnImportBankBook.value : '').trim()) {
      showReturnImportError('Vui lòng chọn tài khoản chuyển khoản.');
      if (returnImportBankBook) returnImportBankBook.focus();
      return false;
    }
    return true;
  }
  async function submitReturnImport() {
    renderReturnImportSummary();
    if (!validateReturnImport()) return;
    var id = String(returnImportId ? returnImportId.value : '').trim();
    var vatChuaId = String(returnVatChuaId ? returnVatChuaId.value : '').trim();
    if (!id || !vatChuaId) return;
    if (returnImportSave) returnImportSave.disabled = true;
    try {
      var endpoint = returnImportMode === 'edit'
        ? '/vat-chua/xuat/' + encodeURIComponent(id) + '/edit'
        : '/vat-chua/nhap/' + encodeURIComponent(id) + '/return';
      var res = await fetch(endpoint, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', 'Accept': 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
        body: JSON.stringify({
          vat_chua_id: vatChuaId,
          so_luong: returnImportQty ? returnImportQty.value : '',
          gia_tra: numeric(returnImportPrice ? returnImportPrice.value : 0),
          payment_v2: '1',
          chi_tiet_thanh_toan: {
            tien_mat: numeric(returnImportCash ? returnImportCash.value : 0),
            so_quy_tien_mat_id: returnImportCashBook ? returnImportCashBook.value : '',
            chuyen_khoan: numeric(returnImportTransfer ? returnImportTransfer.value : 0),
            so_quy_chuyen_khoan_id: returnImportBankBook ? returnImportBankBook.value : '',
            tien_tra_khach: 0
          }
        })
      });
      var json = await res.json();
      if (!res.ok || !json || !json.success) throw new Error((json && json.message) || 'Không trả được vật chứa.');
      var focusId = returnImportMode === 'edit' ? (returnEditSourceId || '') : id;
      redirectImportResult('returned', focusId);
    } catch (error) {
      showReturnImportError(error && error.message ? error.message : 'Không trả được vật chứa.');
      if (returnImportSave) returnImportSave.disabled = false;
    }
  }

  document.addEventListener('click', function(e) {
    var menuToggle = e.target.closest('[data-vc-doc-menu-toggle]');
    if (menuToggle) {
      e.preventDefault();
      var menu = menuToggle.closest('.vc-doc-action-menu');
      var willOpen = menu && !menu.classList.contains('is-open');
      closeVcDocActionMenus(menu);
      if (menu && willOpen) {
        menu.classList.add('is-open');
        menuToggle.setAttribute('aria-expanded', 'true');
        positionVcDocActionMenu(menu);
      }
      return;
    }
    var editBtn = e.target.closest('[data-vc-import-edit]');
    if (editBtn) {
      e.preventDefault();
      closeVcDocActionMenus();
      openEditImportModal(editBtn.getAttribute('data-vc-import-id'));
      return;
    }
    var payBtn = e.target.closest('[data-vc-import-pay]');
    if (payBtn) {
      e.preventDefault();
      closeVcDocActionMenus();
      openPayImportModal(payBtn.getAttribute('data-vc-import-id'), false);
      return;
    }
    var trashBtn = e.target.closest('[data-vc-import-trash]');
    if (trashBtn) {
      e.preventDefault();
      closeVcDocActionMenus();
      openVcImportTrashModal(trashBtn.getAttribute('data-vc-import-id'));
      return;
    }
    var returnBtn = e.target.closest('[data-vc-import-return]');
    if (returnBtn) {
      e.preventDefault();
      closeVcDocActionMenus();
      openReturnImportModal(returnBtn);
      return;
    }
    var exportEditBtn = e.target.closest('[data-vc-export-edit]');
    if (exportEditBtn) {
      e.preventDefault();
      closeVcDocActionMenus();
      openExportEditModal(exportEditBtn.getAttribute('data-vc-export-id'));
      return;
    }
    var exportDeleteBtn = e.target.closest('[data-vc-export-delete]');
    if (exportDeleteBtn) {
      e.preventDefault();
      closeVcDocActionMenus();
      deleteManualExport(exportDeleteBtn);
      return;
    }
    var returnEditBtn = e.target.closest('[data-vc-return-edit]');
    if (returnEditBtn) {
      e.preventDefault();
      closeVcDocActionMenus();
      openReturnEditModal(returnEditBtn.getAttribute('data-vc-return-id'));
      return;
    }
    var returnDeleteBtn = e.target.closest('[data-vc-return-delete]');
    if (returnDeleteBtn) {
      e.preventDefault();
      closeVcDocActionMenus();
      deleteReturnVatChua(returnDeleteBtn);
      return;
    }
    var openBtn = e.target.closest('[data-vc-doc-open]');
    if (openBtn) {
      e.preventDefault();
      closeVcDocActionMenus();
      openVcDocumentModal(openBtn.getAttribute('data-vc-doc-kind'), openBtn.getAttribute('data-vc-doc-id'));
      return;
    }
    closeVcDocActionMenus();
    if (vcDocumentOverlay && e.target === vcDocumentOverlay) closeVcDocumentModal();
    if (returnImportOverlay && e.target === returnImportOverlay) closeReturnImportModal();
    if (vcImportTrashOverlay && e.target === vcImportTrashOverlay) closeVcImportTrashModal();
  });
  if (vcDocumentClose) vcDocumentClose.addEventListener('click', closeVcDocumentModal);
  if (vcImportTrashClose) vcImportTrashClose.addEventListener('click', closeVcImportTrashModal);
  if (vcImportTrashCancel) vcImportTrashCancel.addEventListener('click', closeVcImportTrashModal);
  if (vcImportTrashConfirm) vcImportTrashConfirm.addEventListener('click', confirmVcImportTrash);
  window.addEventListener('resize', function() { closeVcDocActionMenus(); });
  window.addEventListener('scroll', function() { closeVcDocActionMenus(); }, true);
  if (pageMeta.importListPage) {
    var timeSelect = document.getElementById('importCreatedFilter');
    var dateRange = document.getElementById('importCustomDateRange');
    if (timeSelect && dateRange) timeSelect.addEventListener('change', function() {
      dateRange.classList.toggle('is-visible', timeSelect.value === 'custom');
    });
    var selectAllImports = document.getElementById('selectAllImports');
    var importCheckboxes = Array.prototype.slice.call(document.querySelectorAll('.import-checkbox'));
    if (selectAllImports) {
      selectAllImports.addEventListener('change', function() {
        importCheckboxes.forEach(function(cb) { cb.checked = selectAllImports.checked; });
        selectAllImports.indeterminate = false;
      });
      importCheckboxes.forEach(function(cb) { cb.addEventListener('change', function() {
        var count = importCheckboxes.filter(function(item) { return item.checked; }).length;
        selectAllImports.checked = count > 0 && count === importCheckboxes.length;
        selectAllImports.indeterminate = count > 0 && count < importCheckboxes.length;
      }); });
    }
    if (pageMeta.openImportDocumentId) openVcDocumentModal('nhap', pageMeta.openImportDocumentId);
  }
});
