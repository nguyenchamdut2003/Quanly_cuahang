'use strict';
window.CustomerAdvance = (() => {
  const el = name => document.getElementById(name);
  const modal = el('advancePicker');
  const money = x => x.toLocaleString('vi-VN') + ' đ';
  const number = input => Number(input.value.replace(/\D/g, ''));
  const sum = items => items.reduce((n,x) => n + x.so_tien,0);
  const escape = value => String(value ?? '').replace(/[&<>"']/g, ch => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
  const date = value => value ? new Date(value).toLocaleDateString('vi-VN') : '—';
  const key = () => window.crypto?.randomUUID?.() || Date.now() + '-' + Math.random().toString(36).slice(2);
  let config, data, sources, targets, previous, requestKey, showHistory;
  const table = (heads, rows) => '<table class="kv-table-text"><thead><tr>' +
    heads.map(h=>'<th>'+h+'</th>').join('') + '</tr></thead><tbody>' +
    (rows.join('') || '<tr><td colspan="'+heads.length+'">Chưa có dữ liệu phù hợp.</td></tr>') + '</tbody></table>';
  const input = (code, amount) => '<input class="kv-form-control kv-form-control--compact ap-money" aria-label="Cấn '+escape(code)+'" inputmode="numeric" maxlength="21" placeholder="0" value="'+(amount ? amount.toLocaleString('vi-VN') : '')+'">';
  function close() {
    modal.classList.remove('is-visible');
    modal.setAttribute('aria-hidden','true');
    previous?.focus();
  }
  function lines(container, items, field) {
    return Array.from(el(container).querySelectorAll('input'), (box,i) => ({
      [field]:items[i].id || items[i]._id, so_tien:number(box)
    })).filter(p=>p.so_tien);
  }
  function fill(container, items, left) {
    el(container).querySelectorAll('input').forEach((box,i)=>{
      const value=Math.min(items[i].con_lai ?? items[i].con_no, left);
      box.value=value ? value.toLocaleString('vi-VN') : '';
      left-=value;
    });
  }
  function renderTargets() {
    const orders=el('apType').value==='orders';
    targets=data[el('apType').value].filter(r=>!config.doc || r._id===config.doc);
    el('apDocuments').innerHTML=table(['Chứng từ','Ngày',orders?'Nợ hóa đơn / Chưa giao':'Phải trả','Còn phải trả','Tiền cấn'],
      targets.map(t=>'<tr><td>'+escape(t.ma_chung_tu)+'</td><td>'+date(t.ngay_chung_tu)+'</td><td>'+
        (orders ? money(t.no_hoa_don)+' / '+money(t.chua_giao) : money(t.gia_tri_phai_tra))+
        '</td><td>'+money(t.con_no)+'</td><td>'+input(t.ma_chung_tu,0)+'</td></tr>'));
    el('apTip').textContent=orders ? 'Cấn hóa đơn còn nợ từ cũ đến mới. Phần dư dùng trả trước cho hàng chưa giao. Quỹ giữ nguyên.' :
      'Chỉ cấn số tiền còn nợ của hóa đơn. Quỹ giữ nguyên.';
    recalc(true);
  }
  function recalc(auto=false) {
    const selected=lines('apSources',sources,'id');
    const amount=sum(selected);
    const available=sources.reduce((n,s)=>n+s.con_lai,0);
    el('apAvailable').textContent=money(available);
    el('apUsed').textContent=money(amount);
    el('apLeft').textContent=money(available-amount);
    let error=selected.some(s=>s.so_tien > sources.find(x=>x.id===s.id).con_lai) ? 'Vượt số dư của phiếu tạm ứng.' : '';
    let allocations=[];
    if (config.stage) {
      if(amount > config.max) error='Vượt số tiền cần thanh toán.';
    } else {
      if (auto) fill('apDocuments',targets,amount);
      const field = el('apType').value==='orders' ? 'don_hang_id' : 'hoa_don_id';
      allocations=lines('apDocuments',targets,field);
      const allocated=sum(allocations);
      el('apSplit').textContent='Đã phân bổ '+money(allocated);
      if (allocations.some(a=>a.so_tien>targets.find(t=>t._id===a[field]).con_no)) error='Vượt số còn phải trả của chứng từ.';
      else if (allocated!==amount) error='Tổng phân bổ cần bằng tổng tiền cấn.';
    }
    el('apError').textContent=error;
    el('apSave').disabled=!!error || (!amount&&!config.stage);
    return {sources:selected,allocations};
  }
  function history() {
    const labels={thu:'Nhận tiền',hoan:'Hoàn tiền',hoa_don:'Cấn hóa đơn',dat_hang:'Trả trước',chuyen:'Chuyển sang hóa đơn',nhan:'Nhận từ đơn',huy:'Hoàn tác',tra_hang:'Trả hàng',huy_tra:'Hủy trả hàng'};
    el('apHistory').innerHTML=table(['Ngày','Mã giao dịch','Phiếu','Thao tác','Chứng từ','Số tiền','Trước','Sau','Người tạo','Ghi chú'],
      data.history.map(h=>'<tr>'+[date(h.ngay_lap),h.ma_phieu,data.rows.find(r=>r.id===h.phieu_tam_ung_id)?.ma_phieu,
        labels[h.loai],h.ma_chung_tu,money(Math.abs(h.so_tien)),money(h.truoc),money(h.sau),
        h.nguoi_tao_id?.ho_ten||h.nguoi_tao_id?.ten_nguoi_dung||h.nguoi_tao_id?.email,h.ghi_chu].map(t=>'<td>'+escape(t||'—')+'</td>').join('')+'</tr>'));
  }
  async function request(path,options) {
    const r=await fetch(path,options);
    const json=await r.json();
    if (!r.ok || !json.success) throw Error(json.message||'Không xử lý được tạm ứng.');
    return json;
  }
  async function open(options) {
    if(!options.customer) return KvToast.show({icon:'warning',text:'Vui lòng chọn khách hàng.'});
    if(window.showGlobalLoading('Đang tải tạm ứng…')===false) return;
    previous=document.activeElement;
    try {
      config=options;
      requestKey=key();
      showHistory=!!config.history;
      const query=showHistory?'?history=1':config.stage?'?sources=1':config.type==='orders'&&config.doc?'?order='+config.doc:'';
      data=await request('/khach-hang/api/'+encodeURIComponent(config.customer)+'/tam-ung/phan-bo'+query);
      el('apTitle').textContent=showHistory?'Lịch sử tạm ứng':config.stage?'Dùng tạm ứng':'Cấn trừ tạm ứng';
      el('apHistory').hidden=!showHistory;
      el('apEditor').hidden=el('apSave').hidden=showHistory;
      if(showHistory) history();
      else {
        sources=data.rows.filter(r=>r.trang_thai==='active'&&r.con_lai>0);
        if(config.source) sources.sort((a,b)=>Number(b.id===config.source)-Number(a.id===config.source));
        el('apSources').innerHTML=table(['Mã phiếu','Ngày nhận','Còn lại','Tiền cấn'],
          sources.map(s=>'<tr><td>'+escape(s.ma_phieu)+'</td><td>'+date(s.ngay_lap)+'</td><td>'+money(s.con_lai)+
            '</td><td>'+input(s.ma_phieu,config.selected?.find(item=>item.id===s.id)?.so_tien)+'</td></tr>'));
        el('apType').value=config.type || (data.orders?.length?'orders':'invoices');
        el('apType').disabled=!!config.doc;
        el('apNote').value='';
        el('apTargets').hidden=!!config.stage;
        el('apSave').textContent=config.stage?'Áp dụng':'Lưu cấn trừ';
        if(config.stage){
          el('apTip').textContent='Tối đa '+money(config.max)+'. Chỉ ghi nhận khi lưu chứng từ. Quỹ giữ nguyên.';
          recalc();
        } else renderTargets();
      }
      modal.classList.add('is-visible');
      modal.setAttribute('aria-hidden','false');
    } catch(e) { KvToast.show({icon:'error',text:e.message}); }
    finally { window.hideGlobalLoading(); }
    if(modal.classList.contains('is-visible')) (modal.querySelector('input:not([hidden])') && !showHistory ? modal.querySelector('input') : modal.querySelector('button')).focus();
  }
  el('apType').onchange=renderTargets;
  el('apFill').onclick=()=>{
    fill('apSources',sources,config.stage?config.max:targets.reduce((n,t)=>n+t.con_no,0));
    recalc(true);
  };
  el('apAuto').onclick=()=>recalc(true);
  modal.addEventListener('input',e=>{
    if(e.target.matches('.ap-money')) {
      e.target.value=number(e.target)?.toLocaleString('vi-VN') || '';
      recalc(el('apSources').contains(e.target));
    }
  });
  modal.querySelectorAll('[data-ap-close]').forEach(btn=>btn.onclick=close);
  document.addEventListener('keydown',e=>{
    if(e.key==='Escape'&&modal.classList.contains('is-visible')&&!window.isGlobalLoading()) { e.stopImmediatePropagation(); close(); }
  },true);
  el('apSave').onclick=async()=>{
    const body=recalc();
    if(el('apSave').disabled) return;
    if(config.stage){ config.stage(body.sources); close(); return; }
    if(window.showGlobalLoading('Đang cấn trừ…')===false) return;
    try {
      const result=await request('/khach-hang/'+encodeURIComponent(config.customer)+'/tam-ung/can-tru',{
        method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({...body,request_key:requestKey,ghi_chu:el('apNote').value})
      });
      close();
      KvToast.show({icon:'success',text:result.message});
      if(config.refresh) await config.refresh();
      else window.location.reload();
    } catch(e){ KvToast.show({icon:'error',text:e.message}); }
    finally { window.hideGlobalLoading(); }
  };
  document.addEventListener('click',e=>{
    const b=e.target.closest('[data-advance-doc]');
    if(!b)return;
    e.preventDefault();
    open({customer:b.dataset.customer,type:b.dataset.advanceType,doc:b.dataset.advanceDoc});
  });
  let chosen=[], owner='';
  function set(customer,rows) {
    owner=customer;
    chosen=rows;
    const out=el('apSelection');
    if(out) out.textContent=rows.length ? money(sum(rows)) : '';
  }
  function selected(customer){
    if(owner!==customer) set(customer,[]);
    return chosen;
  }
  function pick(customer,max,callback) {
    open({customer, max:Math.max(0,max), selected:selected(customer),
      stage:rows=>{set(customer,rows);callback();}});
  }
  return {open,pick,selected,reset:()=>set('',[]),amount:customer=>sum(selected(customer)),key};
})();
