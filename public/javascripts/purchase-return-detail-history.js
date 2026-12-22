(function(){
  'use strict';
  const state=new WeakMap();
  const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const number=v=>v==null?'—':Number(v).toLocaleString('vi-VN');
  const money=v=>v==null?'—':number(v)+' VNĐ';
  const date=v=>v?new Date(v).toLocaleString('vi-VN'):'—';
  function docLink(d){
    const code=esc(d.ma_phieu||'—');
    return /^[0-9a-f]{24}$/i.test(String(d.doc_id||''))?'<a class="ref-link" href="/vat-chua?xuat_vat_chua='+encodeURIComponent(d.doc_id)+'">'+code+'</a>':code;
  }
  function updateSummary(panel,data){
    const content=Array.from(panel.querySelectorAll('[data-return-history-summary-content]')).find(p=>p.closest('[data-return-detail-panel]')===panel);
    if(!content)return;
    const rows=(data.documents||[]).filter(d=>d.trang_thai==='active').flatMap(d=>d.items.map(i=>({d,i})));
    if(!rows.length){content.textContent='Chưa có vật chứa đã xuất còn hiệu lực.';return;}
    content.innerHTML='<div style="overflow-x:auto"><table class="return-vat-chua-table"><thead><tr><th>Mã chứng từ</th><th>Tên vật chứa</th><th class="num">Số lượng</th><th>Phiếu trả</th><th>Thời gian</th></tr></thead><tbody>'+rows.map(({d,i})=>'<tr><td>'+docLink(d)+'</td><td>'+esc(i.ten_vat_chua||i.ma_vat_chua||'—')+'</td><td class="num">'+esc(number(i.so_luong))+'</td><td>'+esc(d.source_code||'—')+'</td><td>'+esc(date(d.created_at))+'</td></tr>').join('')+'</tbody></table></div>';
  }
  function renderContainers(data){
    const docs=data.documents||[];
    return '<strong>Lịch sử trả vật chứa</strong>'+(docs.length?docs.map(d=>{
      const cancelled=d.trang_thai==='cancelled';
      const qty=d.items.length&&d.items.every(i=>i.so_luong!=null)?d.items.reduce((s,i)=>s+i.so_luong,0):null;
      return '<section style="margin-top:10px;padding:12px;border:1px solid #dbe4ee;border-radius:7px;background:#fff">'+
        '<div style="display:flex;justify-content:space-between;gap:8px;flex-wrap:wrap"><div><strong style="color:#0070f4">'+docLink(d)+'</strong> · '+(cancelled?'Đã hủy':'Đã xuất')+'</div><strong>'+esc(money(d.items_total))+'</strong></div>'+
        '<div style="display:flex;gap:24px;flex-wrap:wrap;margin:10px 0"><div><span style="color:#64748b">Phiếu trả hàng nhập: </span>'+esc(d.source_code||'—')+'</div><div><span style="color:#64748b">Thời gian: </span>'+esc(date(d.created_at))+'</div></div>'+
        '<div style="overflow-x:auto"><table class="return-vat-chua-table"><thead><tr><th>STT</th><th>Mã vật chứa</th><th>Tên vật chứa</th><th class="num">Số lượng</th><th class="num">Đơn giá</th><th class="num">Thành tiền</th></tr></thead><tbody>'+
        d.items.map((i,n)=>'<tr><td>'+(n+1)+'</td><td>'+esc(i.ma_vat_chua||'—')+'</td><td>'+esc(i.ten_vat_chua||i.vat_chua_id||'—')+
          (!cancelled && i.da_phan_bo!=null ? '<div class="kv-table-secondary">Đã phân bổ: '+esc(number(i.da_phan_bo))+' · Chưa phân bổ: '+esc(number(i.chua_phan_bo))+'</div>' : '')+
          '</td><td class="num">'+esc(number(i.so_luong))+'</td><td class="num">'+esc(money(i.don_gia_giao_dich))+'</td><td class="num">'+esc(money(i.thanh_tien_giao_dich))+'</td></tr>').join('')+
        '<tr><td colspan="3"><b>Tổng cộng</b></td><td class="num"><b>'+esc(number(qty))+'</b></td><td></td><td class="num"><b>'+esc(money(d.items_total))+'</b></td></tr></tbody></table></div>'+
        (d.items_total==null?'<p style="color:#b54708">Chứng từ chưa đủ dữ liệu đơn giá hoặc số lượng để đối chiếu.</p>':'')+'</section>';
    }).join(''):'<div class="return-history-empty">Chưa có lịch sử trả vật chứa.</div>');
  }
  async function load(panel,kind){
    if(!panel||!['containers','internal'].includes(kind))return;
    const pane=Array.from(panel.querySelectorAll('[data-return-pane]')).find(p=>p.dataset.returnPane===kind&&p.closest('[data-return-detail-panel]')===panel);
    const content=pane?.querySelector('[data-return-history-content]');
    if(!content||state.has(content))return;
    state.set(content,'loading');content.textContent='Đang tải lịch sử…';
    try{
      const response=await fetch('/tra-hang-nhap/api/'+encodeURIComponent(panel.dataset.returnDetailPanel)+'/history/'+kind+'?group='+encodeURIComponent(panel.dataset.returnHistoryGroup||'0'),{credentials:'same-origin',cache:'no-store',headers:{Accept:'application/json','X-Requested-With':'XMLHttpRequest'}});
      const json=await response.json();
      if(!response.ok||!json.success)throw Error(json.message||'Không tải được lịch sử.');
      content.innerHTML=kind==='internal'?window.KVPurchaseInternalLedger.renderHistory(json.data):renderContainers(json.data);
      if(kind==='containers')updateSummary(panel,json.data);
      state.set(content,'loaded');
    }catch(error){
      state.delete(content);content.textContent=error.message||'Không tải được lịch sử.';
      const retry=document.createElement('button');retry.type='button';retry.className='btn btn-light';retry.textContent='Thử lại';retry.addEventListener('click',()=>load(panel,kind));content.appendChild(document.createElement('br'));content.appendChild(retry);
    }
  }
  window.KVReturnDetailHistory={load,renderContainers};
})();
