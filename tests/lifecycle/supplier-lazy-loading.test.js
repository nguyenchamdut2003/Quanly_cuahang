const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const mongoose = require('mongoose');
const ejs = require('ejs');
const root = path.resolve(__dirname, '../..');
const supplierId = '000000000000000000000011', storeId = '000000000000000000000001';
const user = { vai_tro: 'admin', trang_thai: 'active', cua_hang_id: storeId };
const req = { query: {}, params: { id: supplierId }, user, session: { cua_hang_id: storeId }, isAuthenticated: () => true };
function load(relative, deps) {
  const module = { exports: {} };
  vm.runInNewContext(fs.readFileSync(path.join(root, relative), 'utf8'), { module, exports: module.exports, console, require(name) {
    assert.ok(Object.hasOwn(deps, name), 'Unexpected dependency ' + name); return deps[name];
  } }, { filename: relative });
  return module.exports;
}
function response() { return { code: 200, set() {return this;}, status(code) {this.code=code;return this;}, type() {return this;}, send(value) {this.body=value;return this;}, json(value) {this.body=value;return this;}, render(view, locals) {this.view=view;this.locals=locals;return this;} }; }
const next = err => { throw err; };
test('list reads catalog without lifecycle counts or advance aggregation', async () => {
  let catalogCalls=0, finds=0;
  const model={ countDocuments: async()=>1, find:()=>{finds++;return {select(){return this;},sort(){return this;},skip(){return this;},limit(n){assert.equal(n,10);return this;},lean:async()=>[{_id:supplierId,tong_no:5}]};} };
  const controller=load('controllers/nhacungcapcontroller/list.controller.js',{
    './helpers/common.helper':{ NhaCungCap:model, resolveStoreId:async()=>storeId, buildSupplierStoreAccessQuery:()=>({}), loadSupplierGroups:async()=>[], loadAddressTypes:async opts=>{catalogCalls++;assert.equal(opts.withUsage,undefined);return [{trang_thai:'active'}];},measureAsync:(_label,fn)=>fn()},
    './helpers/filter.helper':{normalizeFilterQuery:()=>({}),buildSupplierQueryFromFilter:()=>({}),buildFilterQueryString:()=>'',hasFilterQueryValue:()=>false},
    './helpers/metrics.helper':{aggregateSupplierAdvanceBalances:()=>{throw Error('advance queried on page load');}}, './helpers/detail.helper':{}
  });
  const res=response(); await controller.index(req,res,next); assert.equal(catalogCalls,1);assert.equal(finds,1);assert.equal(res.locals.suppliers[0].metrics_pending,true);
});
test('detail and tabs do not inspect usage; preview is explicit and permission scoped', async()=>{
  let checks=0, tabs=[];
  const controller=load('controllers/nhacungcapcontroller/detail.controller.js',{
    './helpers/detail.helper':{loadSupplierDetailShellRenderLocals:async()=>({selectedSupplier:{_id:supplierId}}),loadSupplierDetailTabRenderLocals:async(_req,_id,tab)=>{tabs.push(tab);return {}; }},
    mongoose,'../../utils/storeScope':{resolveStoreId:async()=>storeId},'../../services/purchaseGroupQuery.service':{},'../../services/vatChuaDetail.service':{},'../../utils/purchaseDetailView':{},
    '../../utils/supplierPermission':require('../../utils/supplierPermission'),
    '../../services/supplierLifecycle.service':{inspectSupplierUsage:async args=>{checks++;assert.equal(args.storeId,storeId);assert.equal(args.supplierId,supplierId);return {action:'delete',canDelete:true,canDeactivate:true,supplier:{ten_ncc:'NCC',trang_thai:'active',private:'not sent'},message:'Chưa sử dụng'};}}
  });
  let res=response();await controller.apiSupplierDetail(req,res,next);assert.equal(res.locals.selectedSupplier.lifecycle,undefined);assert.equal(checks,0);
  await controller.apiSupplierDetailTab({...req,params:{...req.params,tab:'address'}},response(),next);assert.deepEqual(tabs,['address']);assert.equal(checks,0);
  res=response();await controller.apiSupplierDeleteCheck(req,res,next);assert.equal(checks,1);assert.equal(res.body.action,'delete');assert.equal(res.body.supplier,undefined);
  for(const denied of [{...req,storeHistory:true},{...req,user:{...user,vai_tro:'nhan_vien'}},{...req,params:{id:'bad'}}]){res=response();await controller.apiSupplierDeleteCheck(denied,res,next);assert.ok(res.code>=400);}
  assert.equal(checks,1);
});
test('info partial renders delete only for authorized users and does not require inspection',()=>{
  const filename=path.join(root,'views/nha-cung-cap/partials/_tab-info.ejs');
  const locals={selectedSupplier:{_id:supplierId,ten_ncc:'NCC',trang_thai:'active'},refLink:()=>'',formatDate:()=>'',canManageSupplierLifecycle:true};
  const html=ejs.render(fs.readFileSync(filename,'utf8'),locals,{filename});assert.match(html,/data-supplier-lifecycle-action="check"/);assert.match(html,/>Xóa<\/button>/);assert.doesNotMatch(html,/Chưa kiểm tra được điều kiện/);
  const denied=ejs.render(fs.readFileSync(filename,'utf8'),{...locals,canManageSupplierLifecycle:false},{filename});assert.match(denied,/data-supplier-lifecycle-action="check"[^>]*disabled aria-disabled=true/s);
});
