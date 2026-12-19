/* Shared asynchronous confirmation. Does not override native confirm(). */
(function () {
  'use strict';
  if (window.KvDeleteConfirm) return;
  var dialog, title, message, yes, no, resolvePending, opener;
  var loadingDialog, loadingMessage, checking = false;
  function build() {
    if (dialog) return;
    dialog = document.createElement('dialog');
    dialog.className = 'kv-delete-confirm-dialog';
    dialog.setAttribute('aria-labelledby', 'kvDeleteConfirmTitle');
    dialog.setAttribute('aria-describedby', 'kvDeleteConfirmMessage');
    dialog.innerHTML = '<div class="kv-delete-confirm-head"><h3 id="kvDeleteConfirmTitle">Xác nhận xóa</h3><button type="button" class="kv-delete-confirm-close" aria-label="Đóng">×</button></div><div class="kv-delete-confirm-body"><p id="kvDeleteConfirmMessage"></p></div><div class="kv-delete-confirm-foot"><button type="button" class="kv-delete-confirm-no" autofocus>Bỏ qua</button><button type="button" class="kv-delete-confirm-yes">Xóa</button></div>';
    document.body.appendChild(dialog);
    title = dialog.querySelector('h3'); message = dialog.querySelector('p');
    yes = dialog.querySelector('.kv-delete-confirm-yes'); no = dialog.querySelector('.kv-delete-confirm-no');
    yes.addEventListener('click', function () { finish(true); });
    no.addEventListener('click', function () { finish(false); });
    dialog.querySelector('.kv-delete-confirm-close').addEventListener('click', function () { finish(false); });
    dialog.addEventListener('cancel', function (event) { event.preventDefault(); finish(false); });
    dialog.addEventListener('close', function () { if (!dialog.open && resolvePending) finish(false); });
  }
  function finish(ok) {
    if (!resolvePending) return;
    var done = resolvePending, focus = opener;
    resolvePending = null; opener = null;
    if (dialog.open) dialog.close();
    if (focus && focus.isConnected && typeof focus.focus === 'function') focus.focus();
    done(ok);
  }
  function ask(text, options) {
    if (resolvePending || checking) return Promise.resolve(false);
    options = options || {};
    build();
    title.textContent = options.title || 'Xác nhận xóa';
    message.textContent = String(text || 'Bạn có chắc chắn muốn xóa dữ liệu này không?');
    yes.textContent = options.confirmLabel || 'Xóa';
    dialog.classList.toggle('kv-confirm-normal', options.tone === 'normal');
    opener = document.activeElement;
    return new Promise(function (resolve) {
      resolvePending = resolve;
      try { dialog.showModal(); no.focus(); }
      catch (_) { finish(false); }
    });
  }
  // Use the same modal for non-destructive actions, with a blue primary button.
  function askAction(text, options) {
    return ask(text, Object.assign({ title: 'Xác nhận', confirmLabel: 'Xác nhận', tone: 'normal' }, options || {}));
  }
  // A native modal dialog locks every other element, including existing custom
  // overlays outside appRoot. The visual treatment matches global-loading.css.
  async function check(task, text) {
    if (checking || resolvePending || (window.isGlobalLoading && window.isGlobalLoading())) {
      throw new Error('Đang có thao tác xử lý. Vui lòng thử lại sau.');
    }
    if (!loadingDialog) {
      loadingDialog = document.createElement('dialog');
      loadingDialog.className = 'kv-check-loading-dialog';
      loadingDialog.setAttribute('aria-labelledby', 'kvCheckLoadingMessage');
      loadingDialog.innerHTML = '<div id="kvCheckLoadingMessage" role="status" aria-live="polite" tabindex="0" autofocus></div>';
      loadingMessage = loadingDialog.firstElementChild;
      loadingDialog.addEventListener('cancel', function(event) { event.preventDefault(); });
      ['keydown', 'keyup', 'keypress'].forEach(function(type) {
        loadingDialog.addEventListener(type, function(event) {
          event.preventDefault(); event.stopImmediatePropagation();
          if (event.key === 'Tab') loadingMessage.focus();
        });
      });
      ['click', 'pointerdown', 'pointerup', 'mousedown', 'mouseup'].forEach(function(type) {
        loadingDialog.addEventListener(type, function(event) { event.preventDefault(); event.stopPropagation(); });
      });
      document.body.appendChild(loadingDialog);
    }
    var focus = document.activeElement;
    var hadClass = document.body.classList.contains('kv-check-processing');
    checking = true;
    try {
      loadingMessage.textContent = text || 'Đang kiểm tra tồn kho, công nợ và chứng từ liên quan...';
      loadingDialog.showModal();
      document.body.classList.add('kv-check-processing');
      loadingMessage.focus();
      return await task();
    } finally {
      if (loadingDialog.open) loadingDialog.close();
      if (!hadClass) document.body.classList.remove('kv-check-processing');
      checking = false;
      if (focus && focus.isConnected && typeof focus.focus === 'function') focus.focus();
    }
  }
  window.KvDeleteConfirm = { ask: ask, check: check, isChecking: function() { return checking; } };
  window.KvConfirm = { ask: askAction };

  // Opt-in only: replay the original click after consent (preserves form/action/handlers).
  var replay = new WeakSet();
  document.addEventListener('click', async function (event) {
    var el = event.target.closest && event.target.closest('[data-confirm-delete], [data-confirm-action]');
    if (!el || replay.has(el) || el.disabled) return;
    event.preventDefault(); event.stopImmediatePropagation();
    var isDelete = el.hasAttribute('data-confirm-delete');
    var accepted = isDelete
      ? await ask(el.getAttribute('data-confirm-delete'), { confirmLabel: el.getAttribute('data-confirm-delete-label') || 'Xóa' })
      : await askAction(el.getAttribute('data-confirm-action'), { title: el.getAttribute('data-confirm-title') || 'Xác nhận', confirmLabel: el.getAttribute('data-confirm-label') || 'Xác nhận' });
    if (!accepted || !el.isConnected || el.disabled) return;
    replay.add(el);
    try { el.click(); } finally { replay.delete(el); }
  }, true);
  var approvedForms = new WeakSet();
  document.addEventListener('submit', async function(event) {
    var form = event.target;
    if (!form.matches || !form.matches('form[data-confirm-form]') || approvedForms.has(form)) return;
    event.preventDefault(); event.stopImmediatePropagation();
    var submitter = event.submitter;
    if (!await askAction(form.getAttribute('data-confirm-form'), { title: form.getAttribute('data-confirm-title') || 'Xác nhận', confirmLabel: form.getAttribute('data-confirm-label') || 'Xác nhận' }) || !form.isConnected) return;
    approvedForms.add(form);
    try { if (!submitter) form.requestSubmit(); else if (submitter.isConnected && !submitter.disabled) form.requestSubmit(submitter); }
    finally { approvedForms.delete(form); }
  }, true);
})();
