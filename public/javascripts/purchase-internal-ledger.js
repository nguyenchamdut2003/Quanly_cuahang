(function () {
  'use strict';
  const esc = value => String(value ?? '').replace(/[&<>"']/g,ch=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
  const money = value => Number(value||0).toLocaleString('vi-VN')+' VNĐ';
  const states = new WeakMap();
  const tabData = new WeakMap();
  const notify = (icon, text) => window.KvToast.show({icon, text});
  const url = root => '/nhap-hang/api/'+encodeURIComponent(root.dataset.purchaseInternalLedger)+'/internal-ledger';
  const box = root => root.querySelector('[data-pil-content]');
  async function request(root, options={}) {
    const response=await fetch(url(root),{credentials:'same-origin',cache:'no-store',...options,headers:{Accept:'application/json','X-Requested-With':'XMLHttpRequest',...(options.headers||{})}});
    const json=await response.json(); if(!response.ok||!json.success) throw new Error(json.message||'Không xử lý được giao dịch nội bộ.'); return json.data;
  }
  const qtyText = value => value == null ? '—' : Number(value).toLocaleString('vi-VN');
  const moneyText = value => value == null ? '—' : money(value);
  function renderItems(r) {
    const items = Array.isArray(r.items) ? r.items : [];
    if (!items.length) return '<p style="color:#64748b;margin:8px 0 0">Không tìm thấy chi tiết vật chứa của chứng từ nguồn.</p>';
    const totalQty = items.every(i=>i.so_luong!=null) ? items.reduce((n,i)=>n+Number(i.so_luong),0) : null;
    return '<div style="overflow-x:auto;margin-top:12px"><table class="mini-table" style="width:100%"><thead><tr><th>STT</th><th>Tên vật chứa</th><th class="num">Số lượng</th><th class="num">Đơn giá</th><th class="num">Thành tiền</th></tr></thead><tbody>'+
      items.map((i,index)=>'<tr><td>'+(index+1)+'</td><td>'+esc(i.ten_vat_chua||i.ma_vat_chua||'Vật chứa '+(i.vat_chua_id||'không rõ'))+'</td><td class="num">'+esc(qtyText(i.so_luong))+'</td><td class="num">'+esc(moneyText(i.don_gia_giao_dich))+'</td><td class="num">'+esc(moneyText(i.thanh_tien_giao_dich))+'</td></tr>').join('')+
      '</tbody><tfoot><tr><td colspan="2"><b>Tổng cộng</b></td><td class="num"><b>'+esc(qtyText(totalQty))+'</b></td><td></td><td class="num"><b>'+esc(moneyText(r.items_total))+'</b></td></tr></tfoot></table></div>'+
      (r.items_match===false?'<p style="color:#b54708;margin:8px 0 0">Giá trị chi tiết chứng từ nguồn khác giá trị đã ghi sổ. Cần đối chiếu.</p>':r.items_match==null?'<p style="color:#b54708;margin:8px 0 0">Chi tiết chứng từ nguồn chưa đủ dữ liệu đơn giá hoặc số lượng để đối chiếu.</p>':'');
  }
  function renderHistory(data) {
    const rows=data.history||[];
    const totals=rows.reduce((a,r)=>{if(r.trang_thai==='active') a[r.loai_giao_dich==='tang'?'tang':'giam']+=Number(r.gia_tri||0);return a;},{tang:0,giam:0});
    return '<strong>Lịch sử thu chi nội bộ</strong>'+(rows.length?rows.map(r=>{
      const cancelled=r.trang_thai==='cancelled', increase=r.loai_giao_dich==='tang', color=cancelled?'#64748b':increase?'#0070f4':'#d92d20';
      return '<section style="margin-top:10px;padding:12px;border:1px solid #dbe4ee;border-radius:7px;background:#fff">'+
        '<div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap"><div><strong style="color:#0070f4">'+esc(r.ma_phieu||'Chưa cấp mã')+'</strong> <span style="color:#475467">· '+(increase?'Tăng (chi phí)':'Giảm')+' · '+(cancelled?'Đã hủy':'Đã ghi nhận')+'</span></div><strong style="color:'+color+'">'+(increase?'+':'−')+esc(money(r.gia_tri))+'</strong></div>'+
        '<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:8px;margin-top:10px">'+
        [['Chứng từ liên quan',r.source_code||'—'],['Sổ nội bộ',r.so_quy_noi_bo_id?.ten_so_quy||'—'],['Thời gian',r.ngay_giao_dich?new Date(r.ngay_giao_dich).toLocaleString('vi-VN'):'—'],['Người tạo',r.nguoi_tao_id?.ho_ten||r.nguoi_tao_id?.username||'—']].map(([label,value])=>'<div><div style="color:#64748b;font-size:12px">'+esc(label)+'</div><div>'+esc(value)+'</div></div>').join('')+'</div>'+renderItems(r)+'</section>';
    }).join('')+'<div style="text-align:right;margin-top:8px">Tổng tăng: <b>'+money(totals.tang)+'</b> · Tổng giảm: <b>'+money(totals.giam)+'</b> · Giá trị ròng: <b>'+money(totals.tang-totals.giam)+'</b></div>':'<p style="color:#64748b">Chưa có giao dịch nội bộ.</p>');
  }
  function render(root,data,mode) {
    const content=box(root); const create=root.querySelector('[data-pil-action="create"]');
    if(create) {create.disabled=false;create.title=data.reason||'';}
    content.innerHTML=renderHistory(data);
    if(mode==='create') {
      content.insertAdjacentHTML('afterbegin', '<div style="padding:12px;border:1px solid #dbe4ee;border-radius:6px;margin-bottom:12px"><strong>Tạo phiếu chi nội bộ (TNB)</strong><p>Chứng từ: '+esc(data.sourceCode)+' · Giá trị ghi tăng: <b>'+esc(money(data.total))+'</b></p>'+(data.allowed?'<label>Sổ nội bộ <select data-pil-book style="max-width:100%;padding:8px;border:1px solid #cfd8e3;border-radius:6px"><option value="">Chọn sổ nội bộ</option>'+(data.books||[]).map(b=>'<option value="'+esc(b._id)+'">'+esc(b.ten_so_quy)+'</option>').join('')+'</select></label> <button type="button" class="btn btn-primary" data-pil-action="submit">Xác nhận ghi sổ</button><p style="color:#64748b">Không nhập lại tồn, không phát sinh tiền thực chi.</p>':'<p>'+esc(data.reason)+'</p>')+'<div data-pil-message role="status"></div></div>');
    }
  }
  // Explicit tab activation: no observer or eager request when opening purchase details.
  function remember(root, data) {
    if (root.hasAttribute('data-pil-lazy-tab')) tabData.set(root, data);
    return data;
  }
  async function load(root) {
    if (!root || !root.hasAttribute('data-pil-lazy-tab') || states.get(root) || tabData.has(root)) return;
    states.set(root,true);
    const content=box(root);
    content.hidden=false;content.dataset.mode='history';content.textContent='Đang tải lịch sử thu chi nội bộ…';
    try { render(root,remember(root,await request(root)),'history'); }
    catch(error) {
      tabData.delete(root);
      content.textContent=error.message;
      const retry=document.createElement('button');retry.type='button';retry.className='btn btn-light';retry.textContent='Thử lại';
      retry.addEventListener('click',()=>load(root));content.appendChild(document.createElement('br'));content.appendChild(retry);
    } finally {states.delete(root);}
  }
  window.KVPurchaseInternalLedger = { load, renderHistory };
  document.addEventListener('click',async e=>{
    const btn=e.target.closest('[data-pil-action]'); if(!btn)return;
    const root=btn.closest('[data-purchase-internal-ledger]');if(!root)return;
    e.preventDefault();e.stopPropagation();
    if(states.get(root))return;
    const content=box(root), action=btn.dataset.pilAction;
    if(action==='history'&&!content.hidden&&content.dataset.mode==='history'){content.hidden=true;return;}
    if(action==='submit'){
      const bookId=root.querySelector('[data-pil-book]')?.value;
      if(!bookId){notify('warning','Vui lòng chọn sổ nội bộ.');return;}
      states.set(root,true);btn.disabled=true;
      try{
        const row=await request(root,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({so_quy_noi_bo_id:bookId})});
        notify('success','Đã ghi nhận '+(row.ma_phieu||'phiếu nội bộ')+'.');
        tabData.delete(root);
        try {render(root,remember(root,await request(root)),'history');content.dataset.mode='history';}
        catch(error){content.textContent='Đã ghi sổ '+(row.ma_phieu||'')+'. Chọn lại tab hoặc bấm lịch sử để tải lại.';content.dataset.mode='';}
      }catch(error){tabData.delete(root);notify('error',error.message);btn.disabled=false;}finally{states.delete(root);}
      return;
    }
    if(action==='create'){
      states.set(root,true);
      try{
        const data=tabData.get(root)||remember(root,await request(root));
        if(!data.allowed){notify('warning',data.reason||'Chứng từ không đủ điều kiện ghi sổ nội bộ.');return;}
        content.hidden=false;content.dataset.mode=action;render(root,data,action);
      }catch(error){notify('error',error.message);}finally{states.delete(root);}
      return;
    }
    if(action!=='history')return;
    states.set(root,true);content.hidden=false;content.dataset.mode=action;content.textContent='Đang tải dữ liệu nội bộ…';
    try{render(root,await request(root),action);}catch(error){content.textContent=error.message;notify('error',error.message);}finally{states.delete(root);}
  });
})();
