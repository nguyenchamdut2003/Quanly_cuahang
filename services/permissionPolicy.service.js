'use strict';
const pathToRegexp = require('path-to-regexp');
const core = require('../public/javascripts/permission-core');
const entries = require('./permissionRoutes.json').map(rule => ({
  ...rule, regexp: pathToRegexp(rule.path, [], {sensitive:false, end:true})
}));

function route(method, path) {
  const verb = method === 'HEAD' ? 'GET' : method;
  return entries.find(entry => {
    if (entry.method !== verb) return false;
    const match = entry.regexp.exec(path);
    // All dynamic segments in this registry are document IDs. A future
    // literal route must not inherit access from /nhap-hang/:id.
    return !!match && match.slice(1).every(value => /^[a-f\d]{24}$/i.test(value));
  });
}

// Only purchase operations participate in the configurable permission matrix.
function policy(method, path) {
  const rule = route(String(method).toUpperCase(), path);
  if (!rule) return null;
  return {module:'phieu_nhap', action:rule.action, key:'phieu_nhap.' + rule.action,
    price:'purchase', lookup:rule.lookup, requiresPrice:!!rule.requiresPrice, requiresWrite:!!rule.requiresWrite};
}

function priceAllowed(user) {
  return core.canPrice(user, 'purchase');
}

function allowed(user, rule) {
  if (!core.hasAppAccess(user)) return false;
  if (user.vai_tro === 'super_admin') return true;
  if (!rule || rule.module !== 'phieu_nhap') return false;
  if (rule.requiresWrite && !core.can(user,'phieu_nhap.create') && !core.can(user,'phieu_nhap.update')) return false;
  return core.can(user, 'phieu_nhap.view') && core.can(user, rule.key) &&
    (!rule.requiresPrice || priceAllowed(user));
}
module.exports = {entries, route, policy, allowed, priceAllowed};
