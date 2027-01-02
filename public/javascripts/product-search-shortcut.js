(() => {
  const search = document.getElementById('productSearch');
  if (!search) return;

  search.setAttribute('aria-keyshortcuts', 'F3');
  document.addEventListener('keydown', event => {
    if (event.key !== 'F3' || event.defaultPrevented || event.isComposing ||
        event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (search.disabled || search.readOnly || !search.getClientRects().length ||
        window.isGlobalLoading?.() ||
        document.querySelector('dialog[open], .quick-modal.open, .lot-modal.open, .modal-overlay.is-visible')) return;

    event.preventDefault();
    search.focus();
    search.select();
  });
})();
