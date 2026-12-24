(function(root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.KVPermissions = factory();
})(typeof window !== 'undefined' ? window : this, function() {
  'use strict';
  const actions = ['view', 'create', 'update', 'delete'];
  const modules = [{code:'phieu_nhap', label:'Phiếu nhập hàng', url:'/nhap-hang', actions, viewOwn:true}];
  const roles = [
    {code:'super_admin',name:'Chủ hệ thống',locked:true}, {code:'quan_ly',name:'Quản lý'},
    {code:'ban_hang',name:'Nhân viên bán hàng'}, {code:'kho',name:'Nhân viên kho'}, {code:'ke_toan',name:'Kế toán'}
  ];
  const all = actions.map(action => 'phieu_nhap.' + action);
  const configurable = ['phieu_nhap.view_own', ...all];
  const priceCodes = {'gia_nhap.view':'purchase'};
  const pricePolicy = {super_admin:['purchase'], quan_ly:['purchase'], ke_toan:['purchase'], ban_hang:[], kho:[], user:[]};

  function role(user) {
    if (user?.vai_tro === 'super_admin') return 'super_admin';
    return user?.phan_quyen?.ma_vai_tro || (user?.vai_tro === 'admin' ? 'quan_ly' : 'user');
  }
  // A role provides defaults when an account is saved. Access uses the saved grants.
  function hasAppAccess(user) {
    if (user?.trang_thai !== 'active') return false;
    if (user.vai_tro === 'super_admin') return true;
    if (!user.phan_quyen) return false;
    return user.phan_quyen.nhom_hoat_dong !== false &&
      roles.some(item => !item.locked && item.code === role(user)) && configuredPermissions(user).length > 0;
  }
  function normalize(input, options = {}) {
    if (!Array.isArray(input) || input.some(code => !configurable.includes(code)))
      throw new Error('Danh sách quyền phiếu nhập không hợp lệ.');
    const selected = new Set(input);
    if (selected.has('phieu_nhap.view') && selected.has('phieu_nhap.view_own'))
      throw new Error('Chỉ được chọn một phạm vi xem phiếu nhập.');
    if (!selected.has('phieu_nhap.view') && !selected.has('phieu_nhap.view_own')) {
      if (options.strict && selected.size) throw new Error('Cần cấp quyền xem phiếu nhập trước khi cấp quyền thêm, sửa hoặc xóa.');
      return [];
    }
    return configurable.filter(code => selected.has(code));
  }
  // Old role and account snapshots may still include other modules.
  function storedPermissions(input) {
    if (!Array.isArray(input)) return [];
    try { return normalize(input.filter(code => configurable.includes(code))); }
    catch (_) { return []; }
  }
  function normalizePrices(input) {
    if (!Array.isArray(input) || input.some(key => key !== 'gia_nhap.view'))
      throw new Error('Chỉ có thể cấp quyền xem giá nhập trên phiếu nhập.');
    return input.length ? ['gia_nhap.view'] : [];
  }
  function storedPrices(input) {
    return Array.isArray(input) && input.includes('gia_nhap.view') ? ['gia_nhap.view'] : [];
  }
  function defaults(code) {
    if (code === 'super_admin' || code === 'quan_ly') return all.slice();
    if (code === 'ke_toan') return all.filter(key => key !== 'phieu_nhap.delete');
    return code === 'kho' ? ['phieu_nhap.view'] : [];
  }
  function defaultPricePermissions(code) {
    return pricePolicy[code]?.includes('purchase') ? ['gia_nhap.view'] : [];
  }
  function configuredPermissions(user) {
    if (user?.vai_tro === 'super_admin') return all.slice();
    return storedPermissions(user?.phan_quyen?.quyen_hieu_luc);
  }
  function configuredPrices(user) {
    if (!configuredPermissions(user).length) return [];
    if (user.vai_tro === 'super_admin') return ['gia_nhap.view'];
    const prices = user.phan_quyen?.quyen_gia;
    return storedPrices(prices);
  }
  function permissions(user) {
    if (!hasAppAccess(user)) return [];
    const keys = configuredPermissions(user);
    if (keys.includes('phieu_nhap.view_own')) keys.push('phieu_nhap.view');
    return keys;
  }
  function viewScope(user, moduleCode) {
    if (moduleCode !== 'phieu_nhap') return null;
    const keys = permissions(user);
    return keys.includes('phieu_nhap.view_own') ? 'own' : keys.includes('phieu_nhap.view') ? 'all' : null;
  }
  function effectivePrices(user) {
    return hasAppAccess(user) && configuredPrices(user).length ? ['purchase'] : [];
  }
  function canPrice(user, type) { return effectivePrices(user).includes(type); }
  function can(user, code) {
    return code === 'gia_nhap.view' ? canPrice(user, 'purchase') : permissions(user).includes(code);
  }
  function storeAllowed(user, id) {
    if (!user || user.trang_thai !== 'active' || !id) return false;
    if (user.vai_tro === 'super_admin') return true;
    const p = user.phan_quyen;
    return !!p && (p.tat_ca_cua_hang === true ||
      (p.cua_hang_ids || []).some(x => String(x?._id || x) === String(id?._id || id)));
  }
  function landing(user) {
    if (!hasAppAccess(user)) return '/cho-phan-quyen';
    return user.vai_tro === 'super_admin' ? '/' : '/nhap-hang';
  }
  return {priceCodes, modules, actions, roles, pricePolicy, all, normalize, normalizePrices,
    storedPermissions, storedPrices, defaultPricePermissions, configuredPermissions, configuredPrices,
    effectivePrices, defaults, role, hasAppAccess, permissions, viewScope, can, canPrice, storeAllowed, landing};
});
