(function () {
  'use strict';
  if (window.KvToast) return;
  const paths = {
    success: '<circle cx="12" cy="12" r="9"/><path d="m8 12 2.5 2.5L16 9"/>',
    warning: '<path d="M10.3 4.2 2.5 18a1.9 1.9 0 0 0 1.7 2.8h15.6a1.9 1.9 0 0 0 1.7-2.8L13.7 4.2a2 2 0 0 0-3.4 0Z"/><path d="M12 9v4m0 3.5h.01"/>',
    error: '<circle cx="12" cy="12" r="9"/><path d="m9 9 6 6m0-6-6 6"/>',
    info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5m0-8h.01"/>'
  };
  let host, toast, iconEl, textEl, timer;
  function hide() {
    window.clearTimeout(timer);
    if (toast) toast.hidden = true;
  }
  function init() {
    if (host) return;
    host = document.createElement('div');
    host.className = 'kv-toast-host';
    toast = document.createElement('div');
    toast.className = 'kv-toast';
    toast.hidden = true;
    iconEl = document.createElement('span');
    iconEl.className = 'kv-toast-icon';
    iconEl.setAttribute('aria-hidden', 'true');
    textEl = document.createElement('span');
    textEl.className = 'kv-toast-text';
    textEl.setAttribute('role', 'status');
    textEl.setAttribute('aria-live', 'polite');
    textEl.setAttribute('aria-atomic', 'true');
    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'kv-toast-close';
    close.setAttribute('aria-label', 'Đóng thông báo');
    close.textContent = '×';
    close.addEventListener('click', hide);
    toast.append(iconEl, textEl, close);
    host.append(toast);
    document.body.append(host);
  }
  function show({icon = 'info', text = ''} = {}) {
    if (!String(text).trim()) return;
    init();
    hide();
    const kind = Object.prototype.hasOwnProperty.call(paths, icon) ? icon : 'info';
    toast.dataset.icon = kind;
    iconEl.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" focusable="false">'+paths[kind]+'</svg>';
    textEl.textContent = '';
    toast.hidden = false;
    textEl.textContent = String(text);
    timer = window.setTimeout(hide, 5000);
  }
  window.KvToast = Object.freeze({show, hide});
})();
