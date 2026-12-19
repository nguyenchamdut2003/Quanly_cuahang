(function(root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.KVPermissions = factory();
})(typeof window !== 'undefined' ? window : this, function() {
  'use strict';
  var modules = [
    ['tong_quan','Tổng quan','/'], ['cua_hang','Cửa hàng','/cua-hang'], ['kho','Kho','/cua-hang'],
    ['hang_hoa','Hàng hóa','/hang-hoa'], ['vat_chua','Vật chứa','/vat-chua'],
    ['nha_cung_cap','Nhà cung cấp','/nha-cung-cap'], ['phieu_nhap','Phiếu nhập hàng','/nhap-hang'],
    ['tra_hang_nhap','Trả hàng nhập','/tra-hang-nhap'], ['kiem_kho','Kiểm kho','/kiem-kho'],
    ['xuat_noi_bo','Xuất dùng nội bộ','/xuat-dung-noi-bo'], ['xuat_huy','Xuất hủy','/xuat-huy'],
    ['don_hang','Đặt hàng','/don-hang'], ['hoa_don','Hóa đơn / Bán hàng','/don-hang/hoa-don'],
    ['tra_hang','Trả hàng bán','/don-hang/tra-hang'], ['giao_hang','Giao hàng / Nhà xe','/doi-tac-giao-hang'],
    ['khach_hang','Khách hàng','/khach-hang'], ['so_quy','Sổ quỹ','/so-quy'],
    ['cham_cong','Chấm công / Nhân sự','/cham-cong'], ['bao_cao','Báo cáo','/bao-cao'], ['bao_cao_58','Báo cáo 58','/bao-cao/58']
  ].map(function(row){return {code:row[0],label:row[1],url:row[2],actions:['tong_quan','bao_cao','bao_cao_58'].indexOf(row[0])!==-1?['view']:['view','create','update','delete'],viewOwn:['cua_hang','kho','hang_hoa','nha_cung_cap','khach_hang'].indexOf(row[0])===-1};});
  var actions = ['view','create','update','delete'];
  var prices = {super_admin:['sale','purchase','cost'],quan_ly:['sale','purchase','cost'],ban_hang:['sale'],kho:[],ke_toan:['sale','purchase','cost'],user:[]};
  var roles = [
    {code:'super_admin',name:'Chủ hệ thống',locked:true}, {code:'quan_ly',name:'Quản lý'},
    {code:'ban_hang',name:'Nhân viên bán hàng'}, {code:'kho',name:'Nhân viên kho'}, {code:'ke_toan',name:'Kế toán'}
  ];
  var all = modules.reduce(function(list,m){return list.concat(m.actions.map(function(a){return m.code+'.'+a;}));},[]);
  // Existing .view grants mean "view all"; retain them without rewriting old accounts.
  var configurable = modules.reduce(function(list,m){return list.concat(m.viewOwn?[m.code+'.view_own']:[],m.actions.map(function(a){return m.code+'.'+a;}));},[]);
  function role(user) { return user && user.vai_tro==='super_admin'?'super_admin': user && user.phan_quyen && user.phan_quyen.ma_vai_tro || (user && user.vai_tro==='admin'?'quan_ly':'user'); }
  function normalize(input, options) {
    if (!Array.isArray(input) || input.some(function(code){return typeof code!=='string'||configurable.indexOf(code)===-1;})) throw new Error('Danh sách quyền không hợp lệ.');
    var selected = new Set(input);
    modules.forEach(function(m){if(selected.has(m.code+'.view')&&selected.has(m.code+'.view_own'))throw new Error('Chỉ được chọn một phạm vi xem cho chức năng '+m.label+'.');});
    if(options&&options.strict)modules.forEach(function(m){if(!selected.has(m.code+'.view')&&!selected.has(m.code+'.view_own')&&m.actions.some(function(a){return a!=='view'&&selected.has(m.code+'.'+a);}))throw new Error('Cần cấp quyền Xem trước khi cấp Thêm/Sửa/Xóa cho '+m.label+'.');});
    return configurable.filter(function(code){var m=code.split('.')[0];return (selected.has(m+'.view')||selected.has(m+'.view_own'))&&selected.has(code);});
  }
  function defaults(code) {
    if(code==='super_admin'||code==='quan_ly')return all.slice();
    var scopes=code==='ban_hang'?['hang_hoa','don_hang','hoa_don','tra_hang','giao_hang','khach_hang']:code==='kho'?['hang_hoa','vat_chua','phieu_nhap','tra_hang_nhap','kiem_kho','xuat_noi_bo','xuat_huy']:code==='ke_toan'?['hang_hoa','phieu_nhap','tra_hang_nhap','don_hang','hoa_don','tra_hang','khach_hang','nha_cung_cap','so_quy','bao_cao','bao_cao_58']:[];
    return all.filter(function(key){var parts=key.split('.');return scopes.indexOf(parts[0])!==-1&&(parts[1]==='view'||code!=='kho'&&code!=='ban_hang'&&parts[1]!=='delete'||code==='ban_hang'&&['don_hang','hoa_don','tra_hang','khach_hang'].indexOf(parts[0])!==-1&&['create','update'].indexOf(parts[1])!==-1||code==='kho'&&['kiem_kho','vat_chua'].indexOf(parts[0])!==-1&&parts[1]==='update');});
  }
  function permissions(user) {
    if(!user||user.trang_thai!=='active')return [];
    if(user.vai_tro==='super_admin')return all.slice();
    if(!user.phan_quyen)return user.vai_tro==='admin'?defaults('quan_ly'):[];
    if(user.phan_quyen.nhom_hoat_dong===false)return [];
    try{return normalize(user.phan_quyen.quyen_hieu_luc||[]).reduce(function(list,code){return list.concat(code,code.endsWith('.view_own')?[code.replace(/\.view_own$/,'.view')]:[]);},[]);}catch(_){return [];}
  }
  function viewScope(user,moduleCode) {
    if(!user||user.trang_thai!=='active')return null;
    if(user.vai_tro==='super_admin'||!user.phan_quyen&&user.vai_tro==='admin')return 'all';
    if(!user.phan_quyen||user.phan_quyen.nhom_hoat_dong===false)return null;
    try{var selected=normalize(user.phan_quyen.quyen_hieu_luc||[]);return selected.indexOf(moduleCode+'.view_own')!==-1?'own':selected.indexOf(moduleCode+'.view')!==-1?'all':null;}catch(_){return null;}
  }
  var priceCodes={'gia_ban.view':'sale','gia_nhap.view':'purchase','gia_von.view':'cost'};
  function normalizePrices(input) {
    if(!Array.isArray(input)||input.some(function(code){return !Object.prototype.hasOwnProperty.call(priceCodes,code);}))throw new Error('Quyền xem giá không hợp lệ.');
    return Object.keys(priceCodes).filter(function(code){return input.indexOf(code)!==-1;});
  }
  function defaultPricePermissions(code) {return Object.keys(priceCodes).filter(function(key){return (prices[code]||[]).indexOf(priceCodes[key])!==-1;});}
  function configuredPrices(user) {
    if(user&&user.vai_tro==='super_admin')return Object.keys(priceCodes);
    if(user&&user.phan_quyen&&user.phan_quyen.quyen_gia!==undefined){try{return normalizePrices(user.phan_quyen.quyen_gia);}catch(_){return [];}}
    return defaultPricePermissions(role(user));
  }
  function effectivePrices(user) {return !user||user.trang_thai!=='active'||!permissions(user).length?[]:configuredPrices(user).map(function(code){return priceCodes[code];});}
  function can(user,code) { return priceCodes[code]?canPrice(user,priceCodes[code]):permissions(user).indexOf(code)!==-1; }
  function canPrice(user,type) { return effectivePrices(user).indexOf(type)!==-1; }
  function storeAllowed(user,id) {
    if(!user||user.trang_thai!=='active'||!id)return false;
    if(user.vai_tro==='super_admin'||!user.phan_quyen&&user.vai_tro==='admin')return true;
    var p=user.phan_quyen;
    return !!p&&(p.tat_ca_cua_hang===true||(p.cua_hang_ids||[]).some(function(x){return String(x&&x._id||x)===String(id&&id._id||id);}));
  }
  function landing(user) {var list=permissions(user);var first=modules.find(function(m){return m.code!=='kho'&&list.indexOf(m.code+'.view')!==-1;});return first?first.url:list.length?'/profile':'/cho-phan-quyen';}
  return {priceCodes:priceCodes,modules:modules,actions:actions,roles:roles,pricePolicy:prices,all:all,normalize:normalize,normalizePrices:normalizePrices,defaultPricePermissions:defaultPricePermissions,configuredPrices:configuredPrices,effectivePrices:effectivePrices,defaults:defaults,role:role,permissions:permissions,viewScope:viewScope,can:can,canPrice:canPrice,storeAllowed:storeAllowed,landing:landing};
});
