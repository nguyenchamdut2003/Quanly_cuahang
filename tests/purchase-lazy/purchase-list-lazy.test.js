'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ejs = require('ejs');
const root = path.resolve(__dirname, '../..');
const helpers = require('../../utils/purchaseDetailView').createPurchaseDetailViewHelpers();
const id = '000000000000000000000001';
const store = '000000000000000000000002';
const groupId = '000000000000000000000003';
const lineId = '000000000000000000000004';
const source = { _id:id,cua_hang_id:store,ma_phieu_nhap:'PN001',trang_thai:'completed',ngay_nhap:new Date('2026-12-01'),tong_tien:1000,tong_tien_hang:1000,can_tra_ncc:1000,da_tra_ncc:100,con_no_ncc:900,nha_cung_cap_id:{_id:id,ma_ncc:'NCC01',ten_ncc:'NCC'} };
const line = { _id:lineId,phieu_nhap_id:id,hang_hoa_id:{_id:lineId,ma_hang:'HH001',ten_hang:'Hàng thử'},so_luong:2,don_gia_nhap:500,thanh_tien:1000 };
function read(p) { return fs.readFileSync(path.join(root,p),'utf8'); }
function render(name, locals) { const filename=path.join(root,'views/nhap-hang',name); return ejs.render(fs.readFileSync(filename,'utf8'), {...helpers,...locals}, {filename}); }
function mockService() {
  const calls=[];
  const receipt={_id:'000000000000000000000005',cua_hang_id:store,loai_phieu:'chi',phieu_nhap_id:id,gia_tri:200,ma_phieu:'PC01',trang_thai:'paid'};
  const returned={_id:'000000000000000000000006',phieu_nhap_id:id,cua_hang_id:store,trang_thai:'completed',gia_tri_can_tru_cong_no:50,tong_tien_tra:50};
  function model(name, data) {return {find(q){calls.push([name,q]);return {populate(){calls.push([name,'populate']);return this},sort(){return this},setOptions(){return this},lean(){return Promise.resolve(data)},session(){return this}}}};}
  const models={PhieuNhap:model('source',[source]),CTPhieuNhap:model('lines',[line]),PhieuNhapTongHop:model('group',[{_id:groupId,cua_hang_id:store,trang_thai:'active',phieu_nguon_ids:[id]}]),PhieuTraHangNhap:model('returns',[returned]),PhieuTraHangTongHop:model('returnGroup',[]),PhieuThuChi:model('payment',[receipt])};
  const module={exports:{}};
  vm.runInNewContext(read('services/purchaseGroupQuery.service.js'), {module,require(name){if(name==='mongoose')return {Types:{ObjectId:{isValid:v=>/^[a-f0-9]{24}$/i.test(v)}}};if(name==='../models/kiot.model')return models;if(name==='./purchaseReturnGroupList.service')return {buildReturnManagementList:()=>({items:[]})};throw Error(name);}});
  return {service:module.exports,calls};
}
test('list metrics reuse source rows, skip populated payment history, preserve current balances',async()=>{
  const {service,calls}=mockService();
  const rows=await service.loadPurchaseSourceBalances([id],store,{sourceRows:[source],summaryOnly:true});
  assert.equal(rows[0].da_tra_ncc,200);assert.equal(rows[0].con_no_ncc,750);
  assert.equal(calls.some(([name])=>name==='source'||name==='lines'),false);
  assert.equal(calls.some(([name,op])=>name==='payment'&&op==='populate'),false);
  const groups=await service.loadPurchaseGroupSummaries([groupId],store,rows);
  assert.equal(groups[0].totals.con_no_ncc,750);assert.equal(groups[0].source_count,1);
  assert.equal(calls.filter(([name])=>name==='payment').length,1);
  assert.equal(calls.some(([name])=>name==='lines'||name==='returnGroup'),false);
});
test('normal detail reads goods without rendering payment history, payment tab never reads goods',async()=>{
  const {service,calls}=mockService();
  const detail=await service.getPurchaseSourceDetail(id,store,{includePaymentRows:false});
  assert.equal(detail.detail_rows.length,1);assert.equal(detail.payment_rows.length,0);assert.equal(detail.con_no_ncc,750);
  calls.length=0;
  const payment=await service.getPurchaseSourcePaymentDetail(id,store);
  assert.equal(payment.payment_rows[0].tien_chi,200);assert.equal(calls.some(([name])=>name==='lines'),false);
});
test('initial page renders placeholders for both group and source, no expanded detail HTML, valid scripts',()=>{
  const group={...source,_id:groupId,record_type:'group',ma_phieu_nhap:'GPN01',source_count:1,sources:[source]};
  const html=render('index.ejs',{importSlips:[source,group],filter:{statuses:['completed']},debtWarnDefaultDays:10,activeMenu:'mua-hang',user:null,flash:{},suppliers:[],warehouses:[],cashBooks:[],vatChuaList:[],buildPurchasePageUrl:()=>'/nhap-hang'});
  assert.ok(html.includes('data-purchase-lazy-detail="'+id+'"'));
  assert.ok(html.includes('data-purchase-lazy-detail="'+groupId+'"'));
  assert.doesNotMatch(html,/data-vc-return-panel/);
  for(const match of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)){if(/\bsrc\s*=|application\/json/.test(match[1]))continue;assert.doesNotThrow(()=>new vm.Script(match[2]));}
});
test('detail card and payment tabs render correctly; preserve classification action without background check',()=>{
  const t={...source,detail_rows:[line],detail_summary:{tong_mat_hang:1},vat_chua_lines:[],payment_rows:[]};
  const html=render('_purchase-detail.ejs',{t,lazyPurchasePayment:true,deferPurchaseClassification:true});
  assert.match(html,/class="purchase-container-card"/);assert.match(html,/data-has-linked-containers="0"/);
  assert.match(html,/data-purchase-lazy-payment/);assert.match(html,/data-classify-open/);assert.doesNotMatch(html,/data-classify-check/);
  const history=render('_purchase-payment.ejs',{t:{...t,payment_rows:[{ma_phieu:'PC01',tien_chi:200}]}});
  assert.match(history,/PC01/);assert.match(history,/200 VNĐ/);
  const normal=render('_purchase-detail.ejs',{t});assert.match(normal,/Chưa có lịch sử thanh toán/);
  const withContainers=render('_purchase-detail.ejs',{t:{...t,vat_chua_lines:[{ma_chung_tu:'NVC01',ten_vat_chua:'Két',so_luong:3}]}});
  assert.match(withContainers,/data-has-linked-containers="1"/);assert.match(withContainers,/NVC01/);
  for (const heading of ['Đã nhận','Đã trả','Còn lại']) assert.ok(withContainers.includes('>'+heading+'</th>'));
  for (const heading of ['Loại','Mã vật chứa','Chứng từ liên kết']) assert.ok(!withContainers.includes('>'+heading+'</th>'));
});
test('group detail retains sources and renders nested purchase cards',async()=>{
  const {service}=mockService();
  const group=await service.getPurchaseGroupDetail(groupId,store);
  const html=render('_group-detail.ejs',{group,deferPurchaseClassification:true});
  assert.match(html,/data-purchase-source-toggle/);assert.match(html,/data-purchase-container-panel/);
  assert.match(html,/PC01/);assert.doesNotMatch(html,/data-classify-check/);
});
test('container UI merges balances by movement and container, keeps actions and toggles return history',async()=>{
  async function simulate(result, fail=false, hasLinked='0') {
    let observerCallback, click;
    const fields=Object.fromEntries(['received','returned','remaining','warning'].map(key=>['[data-container-'+key+']',{textContent:'',hidden:true}]));
    const item={dataset:{movementId:lineId,containerId:store},querySelector:key=>fields[key]};
    const panel={dataset:{direction:'supplier',partyId:id,sourceType:'phieu_nhap',sourceId:id,hasLinkedContainers:hasLinked},innerHTML:'',textContent:'',nodeType:1,matches:()=>true,querySelectorAll:()=>[],closest:()=>({querySelectorAll:()=>[item]}),hasAttribute:name=>name==='data-purchase-container-panel',appendChild() {}};
    const body={nodeType:1,matches:()=>false,querySelectorAll:()=>[panel]};
    const content={hidden:true}, button={getAttribute:()=> 'history',setAttribute(key,value){this[key]=value;}};
    const context={window:{},document:{body,addEventListener(name,fn){if(name==='click')click=fn;},getElementById:()=>content,createElement(){return {addEventListener(){}}}},IntersectionObserver:class{constructor(cb){observerCallback=cb;}observe(){}unobserve(){}},MutationObserver:class{observe(){}},URLSearchParams,fetch:async()=>{if(fail)throw Error('Lỗi mạng');return {ok:true,json:async()=>({success:true,data:result})}}};
    vm.runInNewContext(read('public/javascripts/vat-chua-independent-return.js'),context);
    observerCallback([{isIntersecting:true,target:panel}]);await new Promise(resolve=>setImmediate(resolve));
    panel.fields=fields;panel.content=content;panel.button=button;panel.toggle=()=>click({preventDefault(){},target:{closest:selector=>selector==='[data-vc-return-history]'?button:null}});return panel;
  }
  let panel=await simulate({rows:[],history:[]});assert.match(panel.innerHTML,/Không có vật chứa nào ở phiếu nhập này/);assert.match(panel.innerHTML,/class="purchase-container-empty"/);assert.match(read('public/stylesheets/vat-chua-independent-return.css'),/\.purchase-container-card \.purchase-container-empty\s*\{[^}]*text-align:\s*center/);assert.doesNotMatch(panel.innerHTML,/data-vc-independent-return/);
  const row={source_id:id,source_code:'PN001',movement_id:lineId,vat_chua_id:store,ten_vat_chua:'Két',original:3,returned:1,remaining:2,reconciled:true,history:[{id:'return1',kind:'xuat',code:'XVC01',quantity:1,date:'2026-12-03'}]};
  panel=await simulate({rows:[{...row,vat_chua_id:id,returned:50,remaining:0},row,{...row,source_id:store,returned:99}],history:[]});
  assert.equal(panel.fields['[data-container-received]'].textContent,'3');assert.equal(panel.fields['[data-container-returned]'].textContent,'1');assert.equal(panel.fields['[data-container-remaining]'].textContent,'2');
  assert.doesNotMatch(panel.innerHTML,/Theo dõi trả vật chứa/);assert.match(panel.innerHTML,/data-vc-independent-return/);assert.match(panel.innerHTML,/Xem lịch sử trả/);assert.match(panel.innerHTML,/vc-return-history-table/);assert.match(panel.innerHTML,/XVC01/);assert.match(panel.innerHTML,/data-vc-return-history-content hidden/);
  panel.toggle();assert.equal(panel.content.hidden,false);assert.equal(panel.button['aria-expanded'],'true');panel.toggle();assert.equal(panel.content.hidden,true);
  panel=await simulate({rows:[{...row,returned:3,remaining:0,reconciled:false,warning:'Cần đối chiếu'}],history:[]});assert.match(panel.innerHTML,/data-vc-independent-return[^>]*disabled/);assert.equal(panel.fields['[data-container-warning]'].textContent,'Cần đối chiếu');assert.equal(panel.fields['[data-container-warning]'].hidden,false);
  panel=await simulate({rows:[],history:[]},false,'1');assert.equal(panel.fields['[data-container-returned]'].textContent,'—');assert.match(panel.innerHTML,/Chưa có lịch sử trả vật chứa/);
  panel=await simulate({rows:[],history:[]},true);assert.equal(panel.textContent,'Lỗi mạng');assert.doesNotMatch(panel.innerHTML,/Không có vật chứa/);
});
