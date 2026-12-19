(function(){
  'use strict';
  if(window.KVPermissionUI)return;window.KVPermissionUI=true;
  function start(){
    const node=document.getElementById('kvPermissionContext');if(!node||!window.KVPermissionView)return;
    const state=JSON.parse(node.textContent);if(state.owner)return;
    const keys=new Set(state.permissions),view=window.KVPermissionView,prices=state.prices;
    function hide(node,price){if(price){if(node.matches('input,select,textarea'))node.disabled=true;node.querySelectorAll('input,select,textarea').forEach(field=>field.disabled=true);}node.hidden=true;node.setAttribute('data-permission-hidden','1');node.style.setProperty('display','none','important');}
    function actionAllowed(a){return a==='save'?keys.has(state.module+'.create')||keys.has(state.module+'.update'):a==='import'?keys.has(state.module+'.create')&&view.priceAllowed(prices,state.price):a==='export'?keys.has(state.module+'.view')&&view.priceAllowed(prices,state.price):keys.has(state.module+'.view')&&keys.has(state.module+'.'+a);}
    function scan(){
      document.querySelectorAll('[data-permission]').forEach(n=>{if(!keys.has(n.dataset.permission)&&!view.priceAllowed(prices,({'gia_ban.view':'sale','gia_nhap.view':'purchase','gia_von.view':'cost'})[n.dataset.permission]||'unknown'))hide(n);});
      document.querySelectorAll('[data-price-permission]').forEach(n=>{if(!view.priceAllowed(prices,n.dataset.pricePermission))hide(n,true);});
      document.querySelectorAll('button,a,input[type="submit"]').forEach(n=>{
        const text=n.textContent.trim()||n.value||n.title||n.getAttribute('aria-label')||'',type=view.priceType(text,state.price);if(type&&!view.priceAllowed(prices,type))hide(n);
        const action=n.dataset.permissionAction||(n.dataset.permission?null:view.action(text));
        // Submit controls in a create/edit form follow that form's explicit permission.
        if(action==='save'&&n.form?.dataset.permission)return;
        if(action&&!actionAllowed(action))hide(n);
      });
      document.querySelectorAll('label,.summary-line,.summary-card,.classification-stats,.classification-summary,.kv-form-group,.stat-card,.metric-card,.total-line').forEach(n=>{const type=view.priceType(n.textContent,state.price);if(type&&!view.priceAllowed(prices,type))hide(n,true);});
      document.querySelectorAll('table').forEach(table=>{
        const rows=[...table.querySelectorAll('tr')].filter(r=>r.closest('table')===table),blocked=new Set();
        const layout=view.tableLayout(rows.map(row=>[...row.cells]));
        rows.forEach((row,r)=>[...row.cells].forEach((cell,c)=>{const {column,span}=layout[r][c];if(cell.tagName==='TH'){const type=cell.dataset.pricePermission||view.priceType(cell.textContent,state.price);if(type&&!view.priceAllowed(prices,type))for(let i=0;i<span;i++)blocked.add(column+i);}}));
        rows.forEach((row,r)=>[...row.cells].forEach((cell,c)=>{const {column,span}=layout[r][c];if(Array.from({length:span},(_,i)=>column+i).every(index=>blocked.has(index)))hide(cell,true);}));
      });
    }
    scan();let pending=false;
    new MutationObserver(()=>{if(pending)return;pending=true;queueMicrotask(()=>{pending=false;scan();});}).observe(document.body,{childList:true,subtree:true});
  }
  if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',start);else start();
})();
