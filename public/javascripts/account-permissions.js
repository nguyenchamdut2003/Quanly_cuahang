(function(){
  'use strict';
  const bootstrap=document.getElementById('permissionBootstrap');if(!bootstrap)return;
  const state=JSON.parse(bootstrap.textContent),byId=id=>document.getElementById(id);
  let busy=false,editingUser=null,editingRole=null,activeModal=null,previousFocus=null,previousOverflow='';
  const priceEntries=[['gia_ban.view','sale','Giá bán'],['gia_nhap.view','purchase','Giá nhập'],['gia_von.view','cost','Giá vốn']];
  function presetPrices(code){const role=state.roles.find(role=>role.ma_nhom_quyen===code);return role?.quyen_gia===undefined?priceEntries.filter(([,type])=>(state.pricePolicy[code]||[]).includes(type)).map(([key])=>key):role.quyen_gia;}
  function renderPrices(host,permissions,locked=false){
    host.replaceChildren();for(const [code,,name] of priceEntries){
      const label=document.createElement('label'),text=document.createElement('span'),toggle=document.createElement('span'),input=document.createElement('input'),track=document.createElement('span');
      label.className='permission-price-option';text.textContent=name;toggle.className='kv-toggle';input.type='checkbox';input.value=code;input.checked=permissions.includes(code);input.disabled=locked;input.setAttribute('aria-label','Xem '+name.toLocaleLowerCase('vi'));track.className='kv-toggle-track';track.setAttribute('aria-hidden','true');toggle.append(input,track);label.append(text,toggle);host.appendChild(label);
    }
  }
  function filterMatrix(matrix){const select=document.querySelector('[data-permission-filter="'+matrix.id+'"]');for(const row of matrix.children)row.hidden=!!select&&select.value!=='all'&&row.dataset.module!==select.value;}
  function updateSummary(){
    const matrix=byId('permissionMatrix'),views=[...matrix.querySelectorAll('[data-view-scope]:checked')],purchase=matrix.querySelector('[data-module="phieu_nhap"]');
    const names={view_own:'Xem của mình',view:'Xem tất cả',create:'Thêm',update:'Sửa',delete:'Xóa'};
    const pn=purchase?[...purchase.querySelectorAll('input:checked')].map(input=>names[input.dataset.action]).join(', '):'';
    const prices=[...byId('permissionAccountPrices').querySelectorAll('input:checked')].map(input=>priceEntries.find(([code])=>code===input.value)?.[2]).join(', ');
    byId('permissionAccountSummary').textContent='Đang cấp '+views.length+' chức năng · Phiếu nhập: '+(pn||'Không cấp quyền')+' · Xem giá: '+(prices||'Không cấp quyền')+'.';
  }
  function notify(icon,text){window.KvToast.show({icon,text});}
  function cell(row,value){const td=document.createElement('td');td.textContent=value==null?'—':String(value);row.appendChild(td);return td;}
  function editButton(td,text,callback){const b=document.createElement('button');b.type='button';b.className='btn btn-light';b.textContent=text;b.onclick=callback;td.appendChild(b);}
  function roleName(code){return state.roles.find(r=>r.ma_nhom_quyen===code)?.ten_nhom_quyen||state.rolesCatalog.find(r=>r.code===code)?.name||'Chờ cấp quyền';}
  function storeName(storeId){const store=state.stores.find(s=>String(s._id)===String(storeId));return store?[(store.ma_cua_hang||''),store.ten_cua_hang].filter(Boolean).join(' · '):storeId?'Cửa hàng không còn hoạt động':'Chưa chọn cửa hàng';}
  function renderAccounts(){
    const host=byId('permissionAccountRows'),term=byId('permissionSearch').value.trim().toLocaleLowerCase('vi');host.replaceChildren();
    for(const user of state.users.filter(u=>[u.email,u.ho_ten,u.sdt].join(' ').toLocaleLowerCase('vi').includes(term))){
      const row=document.createElement('tr');cell(row,user.email);cell(row,user.ho_ten);cell(row,user.sdt||'—');cell(row,roleName(user.role_code));cell(row,storeName(user.default_store_id));
      cell(row,({active:'Đang hoạt động',inactive:'Ngừng hoạt động',blocked:'Bị khóa'})[user.trang_thai]||user.trang_thai);editButton(cell(row,''),'Chỉnh sửa',()=>openAccount(user));host.appendChild(row);
    }
    if(!host.children.length){const tr=document.createElement('tr'),td=cell(tr,'Chưa có tài khoản phù hợp.');td.colSpan=7;td.className='empty-cell';host.appendChild(tr);}
  }
  function rolePermissions(preset){return preset.locked?state.modules.flatMap(module=>(module.actions||['view','create','update','delete']).map(action=>module.code+'.'+action)):state.roles.find(role=>role.ma_nhom_quyen===preset.code)?.quyen||[];}
  function priceSummary(code){const prices=state.pricePolicy[code]||[];return [['sale','Giá bán'],['purchase','Giá nhập'],['cost','Giá vốn']].map(([key,label])=>label+': '+(prices.includes(key)?'Được xem':'Không được xem')).join(' · ')+'. Áp dụng tại các chức năng được phép xem.';}
  function renderRoles(){
    const host=byId('permissionRoleRows');host.replaceChildren();
    for(const preset of state.rolesCatalog){
      const role=state.roles.find(role=>role.ma_nhom_quyen===preset.code),row=document.createElement('tr'),permissions=new Set(rolePermissions(preset));
      cell(row,role?.ten_nhom_quyen||preset.name);cell(row,state.modules.filter(module=>permissions.has(module.code+'.view')||permissions.has(module.code+'.view_own')).length+' / '+state.modules.length);
      for(const [code] of priceEntries)cell(row,presetPrices(preset.code).includes(code)?'Được xem':'Không được xem');
      cell(row,preset.locked?'Luôn toàn quyền':role?.trang_thai==='active'?'Đang hoạt động':'Ngừng hoạt động');
      editButton(cell(row,''),preset.locked?'Xem quyền':'Chỉnh quyền',()=>openRole(preset));host.appendChild(row);
    }
  }
  function openRole(preset){
    const role=state.roles.find(role=>role.ma_nhom_quyen===preset.code);editingRole=preset.locked?null:role||null;
    errorAt('permissionRoleError','');byId('permissionRoleSave').hidden=!editingRole;
    byId('permissionRoleTitle').textContent=(preset.locked?'Xem quyền · ':'Chỉnh quyền mặc định · ')+(role?.ten_nhom_quyen||preset.name);
    byId('permissionRoleDescription').textContent=preset.locked?'Chủ hệ thống luôn toàn quyền và được bảo vệ, không thể chỉnh sửa. Để sửa quyền mặc định, chọn Chỉnh quyền tại chức vụ Quản lý, Nhân viên bán hàng, Nhân viên kho hoặc Kế toán.':role?.mo_ta||'Bật hoặc tắt quyền, sau đó bấm Lưu quyền mặc định. Các tài khoản đã có giữ nguyên quyền riêng.';
    byId('permissionRoleEditHelp').hidden=!editingRole;
    buildMatrix(byId('permissionRoleMatrix'),rolePermissions(preset));
    renderPrices(byId('permissionRolePrices'),presetPrices(preset.code),!editingRole);openModal('permissionRoleModal');
  }
  function selectTab(button){
    for(const tab of document.querySelectorAll('[data-permission-tab]')){
      const selected=tab===button;tab.setAttribute('aria-selected',String(selected));tab.tabIndex=selected?0:-1;byId(tab.getAttribute('aria-controls')).hidden=!selected;
    }
    byId('permissionCreate').hidden=button.dataset.permissionTab!=='accounts';
  }
  function errorAt(id,text){const node=byId(id);node.textContent=text||'';node.hidden=!text;}
  function openModal(id='permissionAccountModal'){previousFocus=document.activeElement;previousOverflow=document.body.style.overflow;activeModal=byId(id);activeModal.classList.add('is-visible');activeModal.setAttribute('aria-hidden','false');document.body.style.overflow='hidden';activeModal.querySelector('button:not(:disabled),input:not(:disabled),select:not(:disabled)')?.focus();}
  function close(){if(busy||window.isGlobalLoading())return;if(activeModal){activeModal.classList.remove('is-visible');activeModal.setAttribute('aria-hidden','true');}activeModal=null;document.body.style.overflow=previousOverflow;(previousFocus?.isConnected?previousFocus:byId('permissionCreate'))?.focus();}
  function syncRow(row,changed){
    const roleMatrix=row.closest('tbody').id==='permissionRoleMatrix',locked=roleMatrix&&!editingRole;
    const pending=!roleMatrix&&byId('permissionAccountRole').value==='user',views=[...row.querySelectorAll('[data-view-scope]')];
    if(changed?.dataset.viewScope&&changed.checked)for(const view of views)if(view!==changed)view.checked=false;
    for(const view of views){view.disabled=pending||locked;if(pending)view.checked=false;}
    const canView=views.some(view=>view.checked);
    for(const check of row.querySelectorAll('input:not([data-view-scope])')){
      const unavailable=pending||!canView;check.disabled=locked||unavailable;if(unavailable)check.checked=false;
    }
  }
  function buildMatrix(matrix,permissions){
    matrix.replaceChildren();const granted=new Set(permissions||[]);
    for(const module of state.modules){
      const row=document.createElement('tr');row.dataset.module=module.code;cell(row,module.label);
      for(const action of ['view_own','view','create','update','delete']){
        const td=cell(row,'');
        if(action==='view_own'?!module.viewOwn:module.actions&&!module.actions.includes(action)){td.setAttribute('aria-label','Không áp dụng');continue;}
        const toggle=document.createElement('label'),check=document.createElement('input'),track=document.createElement('span');
        toggle.className='kv-toggle permission-toggle';track.className='kv-toggle-track';track.setAttribute('aria-hidden','true');
        check.type='checkbox';check.value=module.code+'.'+action;check.checked=granted.has(check.value);check.dataset.action=action;
        if(action==='view'||action==='view_own')check.dataset.viewScope=action==='view'?'all':'own';
        check.setAttribute('aria-label',module.label+' · '+({view_own:'Xem của mình',view:'Xem tất cả',create:'Thêm',update:'Sửa',delete:'Xóa'})[action]);toggle.append(check,track);td.appendChild(toggle);
      }
      matrix.appendChild(row);syncRow(row);
    }
    filterMatrix(matrix);
  }
  function renderMatrix(permissions){
    buildMatrix(byId('permissionMatrix'),permissions);
  }
  function loadPreset(){const code=byId('permissionAccountRole').value,role=state.roles.find(r=>r.ma_nhom_quyen===code);renderMatrix(role?.quyen||[]);renderPrices(byId('permissionAccountPrices'),code==='user'?[]:presetPrices(code),code==='user');updateSummary();}
  function openAccount(user){
    editingUser=user||null;const form=byId('permissionAccountForm');form.reset();errorAt('permissionAccountError','');
    byId('permissionAccountTitle').textContent=user?'Chỉnh tài khoản':'Tạo tài khoản';
    for(const name of ['ho_ten','email','sdt'])form.elements[name].value=user?.[name]||'';form.elements.email.readOnly=!!user;form.elements.trang_thai.value=user?.trang_thai||'active';
    for(const node of form.querySelectorAll('[data-account-password]')){
      node.hidden=!!user;const input=node.querySelector('input');input.required=!user;input.disabled=!!user;input.type='password';input.value=user?'':'12345678';
      const toggle=node.querySelector('[data-permission-password-toggle]');toggle.setAttribute('aria-pressed','false');toggle.setAttribute('aria-label','Hiện '+toggle.dataset.passwordLabel);
    }
    const select=byId('permissionAccountRole');select.replaceChildren(new Option('Chờ cấp quyền','user'));
    for(const role of state.roles){if(role.trang_thai==='active'||role.ma_nhom_quyen===user?.role_code)select.add(new Option(role.ten_nhom_quyen+(role.trang_thai==='inactive'?' (mẫu ngừng hoạt động)':''),role.ma_nhom_quyen));}
    select.value=user?user.role_code:state.roles.some(role=>role.ma_nhom_quyen==='ban_hang'&&role.trang_thai==='active')?'ban_hang':'user';
    if(user){renderMatrix(user.quyen||[]);renderPrices(byId('permissionAccountPrices'),user.quyen_gia||[],user.role_code==='user');updateSummary();}else loadPreset();openModal();
  }
  async function save(url,method,body,options={}){
    const errorId=options.errorId||'permissionAccountError';
    if(busy||window.showGlobalLoading(options.loading||'Đang lưu tài khoản...')===false)return;busy=true;let saved=false;errorAt(errorId,'');
    try{
      const response=await fetch(url,{method,credentials:'same-origin',headers:{'Content-Type':'application/json',Accept:'application/json','X-Requested-With':'XMLHttpRequest','X-CSRF-Token':state.csrf},body:JSON.stringify(body)});
      let result;try{result=await response.json();}catch(_){throw Error('Phiên đăng nhập đã hết hạn hoặc phản hồi không hợp lệ. Vui lòng tải lại trang.');}
      if(!response.ok||!result.success)throw Error(result.message||'Không lưu được thay đổi.');
      if(options.onSuccess)options.onSuccess(result.data);
      else{const index=state.users.findIndex(u=>u._id===result.data._id);if(index<0)state.users.unshift(result.data);else state.users[index]=result.data;renderAccounts();}
      notify('success',result.message||options.successMessage||'Đã lưu tài khoản.');saved=true;
    }catch(error){errorAt(errorId,error.message);notify('error',error.message);}
    finally{busy=false;window.hideGlobalLoading();if(saved)close();else if(activeModal)activeModal.querySelector('button[type="submit"]')?.focus();}
  }
  byId('permissionCreate').onclick=()=>openAccount();byId('permissionSearch').oninput=renderAccounts;
  const tabs=[...document.querySelectorAll('[data-permission-tab]')];
  tabs.forEach((tab,index)=>{
    tab.onclick=()=>selectTab(tab);
    tab.onkeydown=event=>{
      let next;if(event.key==='ArrowRight')next=tabs[(index+1)%tabs.length];else if(event.key==='ArrowLeft')next=tabs[(index+tabs.length-1)%tabs.length];else if(event.key==='Home')next=tabs[0];else if(event.key==='End')next=tabs.at(-1);else return;
      event.preventDefault();selectTab(next);next.focus();
    };
  });
  byId('permissionAccountRole').onchange=loadPreset;
  document.querySelectorAll('[data-permission-password-toggle]').forEach(button=>button.onclick=()=>{
    const input=byId(button.dataset.permissionPasswordToggle),visible=input.type==='password';input.type=visible?'text':'password';
    button.setAttribute('aria-pressed',String(visible));button.setAttribute('aria-label',(visible?'Ẩn ':'Hiện ')+button.dataset.passwordLabel);
  });
  document.querySelectorAll('[data-permission-filter]').forEach(select=>select.onchange=()=>filterMatrix(byId(select.dataset.permissionFilter)));
  byId('permissionAccountPrices').addEventListener('change',updateSummary);
  byId('permissionMatrix').addEventListener('change',e=>{if(e.target.matches('input')){syncRow(e.target.closest('tr'),e.target);updateSummary();}});
  byId('permissionRoleMatrix').addEventListener('change',e=>{if(e.target.matches('input'))syncRow(e.target.closest('tr'),e.target);});
  document.querySelectorAll('[data-permission-close]').forEach(b=>b.onclick=close);
  document.querySelectorAll('#permissionAccountModal,#permissionRoleModal').forEach(modal=>modal.addEventListener('click',e=>{if(e.target===modal)close();}));
  document.addEventListener('keydown',e=>{if(!activeModal)return;if(e.key==='Escape'){e.preventDefault();close();}if(e.key==='Tab'){const nodes=[...activeModal.querySelectorAll('button,input,select,textarea')].filter(n=>!n.disabled&&n.getClientRects().length);const first=nodes[0],last=nodes.at(-1);if(e.shiftKey&&document.activeElement===first){e.preventDefault();last?.focus();}else if(!e.shiftKey&&document.activeElement===last){e.preventDefault();first?.focus();}}});
  byId('permissionAccountForm').addEventListener('submit',e=>{
    e.preventDefault();const form=e.currentTarget;if(!form.reportValidity())return;const body=Object.fromEntries(new FormData(form));
    body.quyen=[...byId('permissionMatrix').querySelectorAll('input:checked')].filter(n=>!n.disabled).map(n=>n.value);
    body.quyen_gia=[...byId('permissionAccountPrices').querySelectorAll('input:checked')].filter(n=>!n.disabled).map(n=>n.value);
    body.current_store_id=state.defaultStore?._id||null;
    if(!editingUser){if(body.ma_vai_tro!=='user'&&!body.current_store_id){errorAt('permissionAccountError','Chọn cửa hàng làm việc tại góc phải phía trên trước khi cấp quyền.');notify('warning','Chưa chọn cửa hàng làm việc.');return;}}
    if(!editingUser&&body.password!==body.confirm_password){errorAt('permissionAccountError','Nhập lại mật khẩu không khớp.');return;}
    save('/phan-quyen-tai-khoan/accounts'+(editingUser?'/'+encodeURIComponent(editingUser._id):''),editingUser?'PUT':'POST',body);
  });
  byId('permissionRoleForm').addEventListener('submit',e=>{
    e.preventDefault();if(!editingRole)return;
    const body={ten_nhom_quyen:editingRole.ten_nhom_quyen,mo_ta:editingRole.mo_ta||'',trang_thai:editingRole.trang_thai,phien_ban:editingRole.phien_ban,
      quyen:[...byId('permissionRoleMatrix').querySelectorAll('input:checked')].filter(input=>!input.disabled).map(input=>input.value),quyen_gia:[...byId('permissionRolePrices').querySelectorAll('input:checked')].filter(input=>!input.disabled).map(input=>input.value)};
    save('/phan-quyen-tai-khoan/roles/'+encodeURIComponent(editingRole.ma_nhom_quyen),'PUT',body,{
      errorId:'permissionRoleError',loading:'Đang lưu quyền mặc định...',successMessage:'Đã lưu quyền mặc định của chức vụ.',
      onSuccess:role=>{const index=state.roles.findIndex(item=>item.ma_nhom_quyen===role.ma_nhom_quyen);if(index>=0)state.roles[index]=role;renderRoles();}
    });
  });
  renderAccounts();renderRoles();
})();
