const orderRecipient = (() => {
  const detail = document.getElementById('recipientAddress');
  const province = document.getElementById('recipientArea');
  const ward = document.getElementById('recipientWard');
  const id = document.getElementById('recipientAddressId');
  const error = document.getElementById('recipientError');
  let revision = 0;
  const cache = new Map();

  function items(path) {
    if (!cache.has(path)) cache.set(path, fetch('/api/address/' + path)
      .then(r => r.json()).then(data => {
        if (!data.success || !Array.isArray(data.items)) throw Error('Thiếu danh mục địa chỉ');
        return data.items;
      }).catch(e => { cache.delete(path); throw e; }));
    return cache.get(path);
  }

  function showError(message, field) {
    error.textContent = message;
    error.hidden = !message;
    if (field) field.focus();
    return false;
  }

  function render(el, rows, savedCode, savedName) {
    const isProvince = el === province;
    const code = isProvince ? 'province_id' : 'ward_code';
    const name = isProvince ? 'province_name' : 'ward_name';
    const match = rows.find(r => savedCode && (isProvince
      ? Number(r[code]) === Number(savedCode) : String(r[code]) === String(savedCode)))
      || rows.find(r => r[name] === savedName);
    el.replaceChildren(new Option(isProvince ? 'Chọn tỉnh/thành phố' : 'Chọn phường/xã', ''));
    for (const row of rows) el.add(new Option(row[name], row[code]));
    if (match) el.value = match[code];
    else if (savedName) el.add(new Option(savedName, '', false, true));
    el.disabled = !rows.length;
  }

  async function loadWards(token, saved = {}) {
    render(ward, [], '', saved.phuong_xa);
    if (!province.value) return;
    const rows = await items('wards-by-province?province_id=' + encodeURIComponent(province.value));
    if (token === revision) render(ward, rows, saved.phuong_xa_code, saved.phuong_xa);
  }

  async function set(saved = {}) {
    const token = ++revision;
    showError('');
    id.value = saved._id || '';
    detail.value = saved.dia_chi_chi_tiet || saved.dia_chi_day_du || saved.dia_chi || '';
    render(province, [], '', saved.tinh_thanh);
    render(ward, [], '', saved.phuong_xa);
    try {
      const rows = await items('provinces');
      if (token !== revision) return;
      render(province, rows, saved.tinh_thanh_id, saved.tinh_thanh);
      await loadWards(token, saved);
    } catch {
      if (token === revision) showError('Không tải được danh mục địa chỉ. Vui lòng chọn lại khách hàng.');
    }
  }

  function changed() {
    id.value = '';
    showError('');
  }
  detail.addEventListener('input', changed);
  ward.addEventListener('change', changed);
  province.addEventListener('change', () => {
    changed();
    const token = ++revision;
    loadWards(token).catch(() => {
      if (token === revision) showError('Không tải được phường/xã. Vui lòng chọn lại tỉnh/thành phố.');
    });
  });
  function validate() {
    if (!detail.value.trim()) return showError('Bắt buộc nhập địa chỉ nhận hàng.', detail);
    if (id.value) return true;
    if (!province.value) return showError('Vui lòng chọn tỉnh/thành phố.', province);
    if (!ward.value) return showError('Vui lòng chọn phường/xã.', ward);
    return true;
  }
  function full() {
    return [detail.value.trim(), ward.value && ward.selectedOptions[0].text,
      province.value && province.selectedOptions[0].text].filter(Boolean).join(', ');
  }
  return { set, validate, full };
})();
