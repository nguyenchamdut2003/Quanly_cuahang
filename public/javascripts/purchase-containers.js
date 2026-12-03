(function () {
  'use strict';
  const instances = new WeakMap();
  const fmt = n => Number(n || 0).toLocaleString('vi-VN');
  const ref = value => String(value && value._id || value || '');
  function int(value, optional) {
    const text = String(value == null ? '' : value).trim().replace(/[.,\s]/g, '');
    if (optional && !text) return 0;
    const number = /^\d+$/.test(text) ? Number(text) : NaN;
    return Number.isSafeInteger(number) ? number : NaN;
  }
  // Shared purchase numeric controls. A dot groups thousands; a comma
  // is the decimal separator only for stock quantities (not container counts).
  const boundNumbers = new WeakSet();
  function formatInput(el, decimal = false) {
    const before = el.value;
    // Do not turn a pasted negative/invalid value into a positive amount.
    if (!/^[\d.,\s]*$/.test(before)) return;
    const caret = el.selectionStart == null ? before.length : el.selectionStart;
    const significant = decimal ? /[\d,]/g : /\d/g;
    const tokenCount = (before.slice(0, caret).match(significant) || []).length;
    const raw = before.replace(/[^\d,]/g, '');
    const comma = decimal ? raw.indexOf(',') : -1;
    const whole = (comma >= 0 ? raw.slice(0, comma) : raw).replace(/\D/g, '');
    const fraction = comma >= 0 ? raw.slice(comma + 1).replace(/\D/g, '').slice(0, 6) : '';
    const integer = whole.replace(/^0+(?=\d)/, '') || (comma >= 0 ? '0' : '');
    const next = integer.replace(/\B(?=(\d{3})+(?!\d))/g, '.') + (comma >= 0 ? ',' + fraction : '');
    if (next === before) return;
    el.value = next;
    // Preserve the logical caret position as grouping separators appear.
    const trailing = (before.slice(caret).match(significant) || []).length;
    const total = (next.match(significant) || []).length;
    let remaining = Math.max(0, total - trailing), pos = 0;
    if (tokenCount || caret === before.length) {
      if (remaining >= total) pos = next.length;
      else while (pos < next.length && remaining > 0) {
        if (/\d/.test(next[pos]) || (decimal && next[pos] === ',')) remaining--;
        pos++;
      }
    }
    try { el.setSelectionRange(pos, pos); } catch (_) {}
  }
  function bindNumber(el, decimal = false) {
    if (!el || el.disabled || el.readOnly || boundNumbers.has(el)) return;
    boundNumbers.add(el);
    if (!el.hasAttribute('placeholder')) el.placeholder = '0';
    // Keep the real initial value until the user edits; first click/tab selects it.
    let selectOnMouseUp = false;
    el.addEventListener('mousedown', () => { selectOnMouseUp = document.activeElement !== el; });
    el.addEventListener('focus', () => { el.select(); });
    el.addEventListener('mouseup', event => {
      if (selectOnMouseUp) { event.preventDefault(); el.select(); }
      selectOnMouseUp = false;
    });
    el.addEventListener('blur', () => { selectOnMouseUp = false; });
    // Capture runs before inline oninput and existing total-calculation handlers.
    el.addEventListener('input', () => formatInput(el, decimal), true);
  }
  function node(tag, text, attrs = {}) {
    const el = document.createElement(tag);
    if (text != null) el.textContent = text;
    for (const [key, value] of Object.entries(attrs)) el.setAttribute(key, value);
    return el;
  }
  function mount(host, data = {}) {
    if (!host) return null;
    if (instances.has(host)) return instances.get(host);
    const seed = host.querySelector('[data-vc-options]');
    const options = Array.from(seed ? seed.options : []).filter(o => o.value).map(o => ({ id:o.value, label:o.textContent, price:Number(o.dataset.vcAverageCost || 0) }));
    const rows = Array.isArray(data.vat_chua_items) ? data.vat_chua_items : data.vat_chua_id ? [{vat_chua_id:data.vat_chua_id, so_luong:data.so_luong || data.vat_chua_so_luong, don_gia_giao_dich:data.don_gia_giao_dich || data.vat_chua_don_gia_giao_dich || 0}] : [];
    const locked = data.locked === true || data.has_cash_transactions === true;
    const payment = data.vat_chua_thanh_toan || {};
    const key = window.crypto && window.crypto.randomUUID ? window.crypto.randomUUID() : 'vc-' + Date.now() + '-' + Math.random().toString(36).slice(2);
    host.innerHTML = '<div class="pc-head"><strong>Danh sách vật chứa</strong><button type="button" class="pc-add">+ Thêm vật chứa</button></div><div class="pc-table-scroll"><table class="pc-table" aria-label="Danh sách vật chứa"><colgroup><col class="pc-col-type"><col class="pc-col-qty"><col class="pc-col-price"><col class="pc-col-action"></colgroup><thead><tr><th scope="col">Vật chứa</th><th scope="col">SL</th><th scope="col">Đơn giá</th><th scope="col"><span class="pc-sr-only">Thao tác</span></th></tr></thead><tbody class="pc-lines"></tbody></table><p class="pc-empty" data-pc-empty hidden>Chưa có vật chứa. Bấm + Thêm vật chứa để thêm dòng.</p></div><div class="pc-quantity"><span>Tổng số lượng vật chứa</span><strong data-pc-quantity>0</strong></div><div class="pc-total"><div class="pc-breakdown" data-pc-breakdown aria-label="Các khoản thành tiền vật chứa" hidden></div><strong>Tổng tiền vật chứa</strong><strong data-pc-total>0 VNĐ</strong></div><label class="pc-toggle"><input type="checkbox" data-pc-flag> Ghi vào Thu chi</label><div class="pc-money" hidden><label>Thực chi tiền mặt<input data-pc-cash inputmode="numeric" value="0"></label><label>Sổ tiền mặt<select data-pc-cash-book><option value="">Chọn sổ tiền mặt</option></select></label><label>Thực chi chuyển khoản<input data-pc-bank inputmode="numeric" value="0"></label><label>Tài khoản<select data-pc-bank-book><option value="">Chọn tài khoản</option></select></label></div><p class="pc-help">Thanh toán vật chứa tách riêng tiền hàng. Đơn giá giao dịch không thay đổi giá vốn kho.</p><p class="pc-error" role="alert" hidden></p>';
    const q = name => host.querySelector('[data-pc-' + name + ']');
    const list = host.querySelector('.pc-lines'), add = host.querySelector('.pc-add'), errorEl = host.querySelector('.pc-error');
    const hidden = {};
    for (const name of ['vat_chua_items','vat_chua_request_key','vat_chua_ghi_nhan_thu_chi','vat_chua_thanh_toan']) {
      hidden[name] = node('input', null, {type:'hidden', name}); host.appendChild(hidden[name]);
      if (locked) hidden[name].disabled = true;
    }
    q('flag').checked = data.ghi_nhan_thu_chi === true || data.vat_chua_ghi_nhan_thu_chi === true;
    q('cash').value = fmt(payment.tien_mat); q('bank').value = fmt(payment.chuyen_khoan);
    [q('cash'),q('bank')].forEach(el => bindNumber(el));
    let booksState = 'idle';
    const bookKeys = ['so_quy_tien_mat_id','so_quy_chuyen_khoan_id'];
    const savedBooks = bookKeys.map(k => ref(payment[k]));
    ['cash-book','bank-book'].forEach((name,i) => { if (savedBooks[i]) { q(name).appendChild(node('option','Sổ đã lưu',{value:savedBooks[i]})); q(name).value = savedBooks[i]; } });
    function error(message) { errorEl.textContent = message || ''; errorEl.hidden = !message; }
    function getRows() {
      return Array.from(list.querySelectorAll('.pc-row')).map(row => ({
        vat_chua_id: row.querySelector('select').value,
        so_luong: int(row.querySelector('[data-qty]').value, false),
        don_gia_giao_dich: int(row.querySelector('[data-price]').value, true)
      }));
    }
    function getTotal(rows) { return rows.reduce((sum,line) => sum + (line.vat_chua_id && Number.isFinite(line.so_luong * line.don_gia_giao_dich) ? line.so_luong * line.don_gia_giao_dich : 0),0); }
    function addRow(line = {}) {
      const row = node('tr', null, {class:'pc-row'});
      const select = node('select',null,{'aria-label':'Vật chứa'});
      select.appendChild(node('option','Chọn vật chứa',{value:''}));
      for (const opt of options) select.appendChild(node('option',opt.label,{value:opt.id}));
      const id = ref(line.vat_chua_id);
      if (id && !options.some(o => o.id === id)) select.appendChild(node('option', (line.ten_vat_chua || id) + ' (không còn trong danh mục hoạt động)',{value:id}));
      select.value = id;
      const qty = node('input',null,{'data-qty':'',inputmode:'numeric',placeholder:'SL','aria-label':'Số lượng'}); qty.value = line.so_luong ? fmt(line.so_luong) : '';
      const price = node('input',null,{'data-price':'',inputmode:'numeric',placeholder:'Đơn giá','aria-label':'Đơn giá giao dịch'}); price.value = fmt(line.don_gia_giao_dich);
      const del = node('button',null,{type:'button',class:'pc-remove',title:'Bỏ dòng vật chứa','aria-label':'Bỏ dòng vật chứa'});
      del.innerHTML = '<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14M10 10v6M14 10v6"/></svg>';
      const cell = (control, className) => { const td=node('td',null,className ? {class:className} : {}); td.appendChild(control); return td; };
      row.append(cell(select),cell(qty),cell(price),cell(del,'pc-action'));
      [qty,price].forEach(el => bindNumber(el));
      list.appendChild(row);
      select.addEventListener('change',()=>{ const option=options.find(o=>o.id===select.value); price.value=fmt(option && Number.isFinite(option.price) ? Math.max(0,Math.round(option.price)) : 0); refresh(); });
      del.addEventListener('click',()=>{row.remove();refresh();});
      [qty,price].forEach(el => el.addEventListener('blur',()=>{const n=int(el.value,true); if(Number.isFinite(n)&&el.value.trim())el.value=fmt(n);refresh();}));
    }
    async function loadBooks() {
      if (booksState === 'loading' || booksState === 'ready' || locked) return;
      booksState='loading';
      const fields=['cash-book','bank-book'];
      fields.forEach(name=>q(name).disabled=true);
      try {
        const all=await Promise.all(['tien_mat','chuyen_khoan'].map(async type=>{
          const res=await fetch('/api/so-quy/active?loai_so_quy='+encodeURIComponent(type),{credentials:'same-origin'});
          const json=await res.json(); if(!res.ok||!json.success)throw new Error(json.message||'Không tải được sổ quỹ vật chứa.');return json.items||[];
        }));
        if (!host.isConnected) return;
        all.forEach((books,i)=>{const select=q(fields[i]), keep=select.value||savedBooks[i];select.replaceChildren(node('option',i?'Chọn tài khoản':'Chọn sổ tiền mặt',{value:''}));for(const book of books){const bank=book.thong_tin_ngan_hang||{};select.appendChild(node('option',i?[bank.ten_ngan_hang,bank.so_tai_khoan,book.ten_so_quy].filter(Boolean).join(' - '):book.ten_so_quy,{value:ref(book._id)}));}if(books.some(b=>ref(b._id)===keep))select.value=keep;});
        booksState='ready';error('');
      } catch(e){booksState='error';error(e.message+' Tắt/bật Ghi vào Thu chi để thử lại.');}
      finally{fields.forEach(name=>q(name).disabled=locked||!q('flag').checked||booksState!=='ready');}
    }
    function payload() {
      if(locked)return {};
      const enabled=q('flag').checked;
      return {vat_chua_items:getRows(),vat_chua_request_key:key,vat_chua_ghi_nhan_thu_chi:enabled,
        vat_chua_thanh_toan:{tien_mat:enabled?int(q('cash').value,true):0,chuyen_khoan:enabled?int(q('bank').value,true):0,
          so_quy_tien_mat_id:enabled?q('cash-book').value:'',so_quy_chuyen_khoan_id:enabled?q('bank-book').value:'',tien_tra_khach:0}};
    }
    function refresh() {
      const lines=getRows();
      const amounts = lines.filter(line => line.vat_chua_id && Number.isSafeInteger(line.so_luong) && line.so_luong > 0 && Number.isSafeInteger(line.don_gia_giao_dich)).map(line => fmt(line.so_luong * line.don_gia_giao_dich));
      q('breakdown').textContent = amounts.join(' + ');
      q('breakdown').hidden = amounts.length === 0;
      q('quantity').textContent=fmt(lines.reduce((sum,line)=>sum+(line.vat_chua_id && Number.isSafeInteger(line.so_luong) && line.so_luong>0 ? line.so_luong : 0),0));
      q('empty').hidden=lines.length>0;
      q('total').textContent=fmt(getTotal(lines))+' VNĐ';
      if(!lines.length)q('flag').checked=false;
      host.querySelector('.pc-money').hidden=!q('flag').checked;
      add.disabled=locked||lines.length>=50; q('flag').disabled=locked||!lines.length;
      ['cash-book','bank-book'].forEach(name=>q(name).disabled=locked||!q('flag').checked||booksState!=='ready');
      const p=payload(); if(!locked){hidden.vat_chua_items.value=JSON.stringify(p.vat_chua_items);hidden.vat_chua_request_key.value=key;hidden.vat_chua_ghi_nhan_thu_chi.value=String(p.vat_chua_ghi_nhan_thu_chi);hidden.vat_chua_thanh_toan.value=JSON.stringify(p.vat_chua_thanh_toan);}
    }
    function validate(draft=false) {
      if(locked)return '';
      const p=payload(), lines=p.vat_chua_items, ids=new Set();let message='';
      for(const line of lines){if(!line.vat_chua_id){message='Vui lòng chọn vật chứa hoặc bỏ dòng trống.';break;}if(ids.has(line.vat_chua_id)){message='Mỗi loại vật chứa chỉ được chọn một lần.';break;}ids.add(line.vat_chua_id);if(!Number.isSafeInteger(line.so_luong)||line.so_luong<=0||!Number.isSafeInteger(line.don_gia_giao_dich)||line.don_gia_giao_dich<0){message='Số lượng phải là số nguyên dương, đơn giá không âm.';break;}}
      const total=getTotal(lines), pay=p.vat_chua_thanh_toan, paid=pay.tien_mat+pay.chuyen_khoan;
      if(!message&&(!Number.isSafeInteger(total)))message='Tổng tiền vật chứa vượt giới hạn.';
      if(!message&&p.vat_chua_ghi_nhan_thu_chi){if(total<=0||!Number.isSafeInteger(paid)||paid>total)message='Tiền chi vật chứa phải hợp lệ và không vượt tổng tiền vật chứa.';else if(!draft&&paid>0&&booksState!=='ready')message='Chưa tải được sổ quỹ vật chứa.';else if(!draft&&((pay.tien_mat>0&&!pay.so_quy_tien_mat_id)||(pay.chuyen_khoan>0&&!pay.so_quy_chuyen_khoan_id)))message='Vui lòng chọn sổ quỹ cho tiền vật chứa.';}
      error(message);refresh();return message;
    }
    rows.forEach(addRow);
    add.addEventListener('click',()=>{if(!locked&&getRows().length<50){addRow();refresh();list.lastElementChild.querySelector('select').focus();}});
    host.addEventListener('input',refresh);host.addEventListener('change',refresh);
    q('flag').addEventListener('change',()=>{if(q('flag').checked)loadBooks();});
    if(locked){host.querySelectorAll('input,select,button').forEach(el=>el.disabled=true);host.querySelector('.pc-help').textContent=data.lock_reason||'Vật chứa đã phát sinh Thu chi. Giữ nguyên các dòng và thanh toán; xử lý chứng từ tiền trước khi chỉnh sửa.';}
    refresh();if(q('flag').checked&&!locked)loadBooks();
    const api={payload,validate,locked};instances.set(host,api);return api;
  }
  window.KVPurchaseContainers={mount,get:host=>instances.get(host),bindNumber,formatInput};
}());
