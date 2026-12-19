(function () {
  'use strict';
  const pending = new Map();
  function load(kind) {
    if (pending.has(kind)) return pending.get(kind);
    const request = (async () => {
      const response = await fetch('/don-hang/list-options?kind=' + encodeURIComponent(kind), {
        headers: { Accept: 'application/json' }, cache: 'no-store'
      });
      const json = await response.json();
      if (!response.ok || !json.success || !json.data) throw new Error(json.message || 'Không tải được danh mục. Vui lòng thử lại.');
      return json.data;
    })().finally(() => pending.delete(kind));
    pending.set(kind, request);
    return request;
  }
  function populate(id, rows, placeholder, label, averageCost) {
    const select = document.getElementById(id);
    if (!select) return;
    const empty = new Option(placeholder, '');
    const options = (rows || []).map(row => {
      const option = new Option(row[label] || '---', String(row._id));
      if (averageCost) option.dataset.vcAverageCost = String(Number(row.gia_von_binh_quan) || 0);
      return option;
    });
    select.replaceChildren(empty, ...options);
  }
  window.KVSalesListOptions = { load, populate };
})();
