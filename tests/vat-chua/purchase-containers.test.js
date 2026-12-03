'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '../..');
const a='000000000000000000000001', b='000000000000000000000002', store='000000000000000000000003', source='000000000000000000000004', supplier='000000000000000000000005';
const line = (id, qty, price=0)=>({vat_chua_id:id,so_luong:qty,don_gia_giao_dich:price});
const plain = value=>JSON.parse(JSON.stringify(value));
function load(file, deps) {
  const module = {exports:{}};
  vm.runInNewContext(fs.readFileSync(path.join(root,'services',file),'utf8'), {module,require(name){if(Object.hasOwn(deps,name))return deps[name];throw Error('Unexpected dependency '+name);}}, {filename:file});
  return module.exports;
}
function fixture() {
  const stock = new Map([[a,10],[b,20]]), docs=[], calls=[];
  let cashLocked=false, returned=false, cashRows=[];
  const query=value=>({session(){return this},lean:async()=>value,select(){return this},then(resolve,reject){return Promise.resolve(value).then(resolve,reject);}});
  const purchase={_id:source,cua_hang_id:store,nha_cung_cap_id:supplier,ma_phieu_nhap:'PN1',trang_thai:'completed'};
  const models={
    VatChua:{find(filter){assert.equal(filter.cua_hang_id,store);assert.equal(filter.trang_thai,'active');return query(filter._id.$in.filter(id=>stock.has(id)).map(id=>({_id:id,ten_vat_chua:'VC '+id})));},
      async updateOne(filter,update,opt){assert.equal(filter.cua_hang_id,store);assert.ok(opt.session);const n=stock.get(filter._id);const delta=update.$inc.so_luong_ton;calls.push(['stock',filter._id,delta]);if(n==null||n+delta<0)return {modifiedCount:0};stock.set(filter._id,n+delta);return {modifiedCount:1};}},
    NhapVatChua:{find(filter){assert.equal(filter.source_id,source);return query(docs.filter(d=>d.trang_thai==='active'));},async create([values],opt){assert.ok(opt.session);const doc={...plain(values),_id:'NVC1',async save(options){assert.ok(options.session);}};docs.push(doc);return [doc];}},
    NhaCungCap:{findById(){return query({ten_ncc:'NCC'});}}
  };
  // Use the production payment parser, not a permissive mock of input validation.
  const linkedParser=load('vatChuaLinkedMoney.service.js',{'mongoose':{Types:{ObjectId:{isValid:()=>true}}},'../models/kiot.model':models,'./paymentCashBook.service':{},'./soQuy.service':{}});
  const linked={...linkedParser,
    async lockLinkedSource(options,session){assert.equal(options.sourceId,source);assert.ok(session);calls.push(['lock']);},
    async assertLinkedCashCanChange(){calls.push(['guard']);if(cashLocked||returned)throw Error('locked source');},
    async loadLinkedCash(){return cashRows;},async validateLinkedPayment(payment,storeId,direction,total){assert.equal(storeId,store);assert.equal(direction,'chi');assert.ok(payment.tien_mat+payment.chuyen_khoan<=total);},
    async createLinkedContainerReceipt(doc,kind,options){if(!options.recognizeCash||!options.linkedPayment.tien_mat)return;const amount=options.linkedPayment.tien_mat;if(cashRows.length){assert.equal(amount,cashRows[0].gia_tri);return;}cashRows.push({gia_tri:amount});calls.push(['cash',amount]);}};
  const imports={makeNhapVatChuaCode:async()=> 'NVC000001',parseVatChuaImportInput:data=>({vatChuaId:data.vat_chua_id,qty:Number(data.vat_chua_so_luong||0)}),assertVatChuaImportInput:parsed=>{if(parsed.vatChuaId&&parsed.qty<=0)throw Error('bad legacy qty');},vatChuaConfigFromParsed:p=>p.vatChuaId?{vat_chua_id:p.vatChuaId,vat_chua_so_luong:p.qty}:undefined,
    async cancelNhapVatChuaBySource(){for(const d of docs.filter(d=>d.trang_thai==='active')){await linked.assertLinkedCashCanChange(d);for(const row of d.items){const n=stock.get(row.vat_chua_id);if(n<row.so_luong)throw Error('insufficient stock');stock.set(row.vat_chua_id,n-row.so_luong);}d.trang_thai='cancelled';}}};
  const service=load('purchaseContainers.service.js',{'../models/kiot.model':models,'./vatChuaLinkedMoney.service':linked,'./vatChuaImport.service':imports});
  // This fake transaction verifies writes and models rollback; real transaction semantics require MongoDB integration.
  async function sync(data){const savedStock=new Map(stock),savedDocs=docs.map(d=>({...plain(d),save:d.save})),savedCash=[...cashRows];try{return await service.syncPurchaseContainers(purchase,data,{fake:true});}catch(e){stock.clear();savedStock.forEach((v,k)=>stock.set(k,v));docs.splice(0,docs.length,...savedDocs);cashRows=savedCash;throw e;}}
  return {service,sync,stock,docs,calls,lock(){cashLocked=true;},returned(){returned=true;},cash:()=>cashRows};
}
const body=(items,other={})=>({vat_chua_items:items,...other});
test('array and JSON payload; line total and payment checked across all lines',()=>{
  const {service}=fixture();const data=body(JSON.stringify([line(a,100,50),line(b,50,30)]),{vat_chua_ghi_nhan_thu_chi:true,vat_chua_thanh_toan:{tien_mat:6000}});const p=service.parsePurchaseContainers(data);
  assert.equal(p.total,6500);assert.equal(p.quantity,150);assert.equal(p.config.vat_chua_items.length,2);assert.equal(p.payment.tien_mat,6000);
  assert.throws(()=>service.parsePurchaseContainers({...data,vat_chua_thanh_toan:{tien_mat:6501}}));
});
test('reject duplicate, invalid id, fractional, zero, negative, overflow, ambiguous scalar+array',()=>{
  const {service}=fixture();for(const invalid of [[line(a,1),line(a,2)],[line('abc',1)],[line(a,1.5)],[line(a,0)],[line(a,-1)],[line(a,Number.MAX_SAFE_INTEGER,2)],[line(a,1,-2)],'bad'])assert.throws(()=>service.parsePurchaseContainers(body(invalid)));
  assert.throws(()=>service.parsePurchaseContainers(body([line(a,1)],{vat_chua_id:a})));assert.throws(()=>service.parsePurchaseContainers(body([line(a,1)],{vat_chua_thanh_toan:{tien_mat:10}})));
});
test('legacy single-line payload and empty arrays remain distinct',()=>{const {service}=fixture();assert.deepEqual(plain(service.parsePurchaseContainers({vat_chua_id:a,vat_chua_so_luong:'5'}).config),{vat_chua_id:a,vat_chua_so_luong:5});assert.equal(service.parsePurchaseContainers(body([])).config,undefined);});
test('create two lines in one document; retry and reorder do not increase stock again',async()=>{const f=fixture();await f.sync(body([line(a,3),line(b,4)]));assert.equal(f.docs.length,1);assert.equal(f.docs[0].items.length,2);assert.equal(f.docs[0].tong_so_luong,7);assert.equal(f.docs[0].tong_tien,0);assert.equal(f.stock.get(a),13);assert.equal(f.stock.get(b),24);const n=f.calls.filter(c=>c[0]==='stock').length;await f.sync(body([line(b,4),line(a,3)]));assert.equal(f.calls.filter(c=>c[0]==='stock').length,n);});
test('edit one quantity and remove other line, then remove all',async()=>{const f=fixture();await f.sync(body([line(a,3),line(b,4)]));await f.sync(body([line(a,5)]));assert.equal(f.stock.get(a),15);assert.equal(f.stock.get(b),20);assert.equal(f.docs[0].items.length,1);await f.sync(body([]));assert.equal(f.stock.get(a),10);assert.equal(f.docs[0].trang_thai,'cancelled');});
test('missing/inactive/foreign line prevents any inventory write',async()=>{const f=fixture();await assert.rejects(f.sync(body([line(a,3),line('000000000000000000000009',1)])));assert.equal(f.stock.get(a),10);assert.equal(f.docs.length,0);assert.equal(f.calls.some(c=>c[0]==='stock'),false);});
test('paid or returned source blocks edits, and failed stock reduction rolls back',async()=>{for(const mode of ['lock','returned']){const f=fixture();await f.sync(body([line(a,3),line(b,4)]));f[mode]();await assert.rejects(f.sync(body([line(a,1)])));assert.equal(f.stock.get(a),13);assert.equal(f.docs[0].items.length,2);}
  const f=fixture();await f.sync(body([line(a,3),line(b,4)]));f.stock.set(b,0);await assert.rejects(f.sync(body([line(a,2)])));assert.equal(f.stock.get(a),13);assert.equal(f.docs[0].items.length,2);});
test('one aggregate cash receipt and retry without duplicate',async()=>{const f=fixture(),data=body([line(a,3,100),line(b,4,200)],{vat_chua_ghi_nhan_thu_chi:true,vat_chua_thanh_toan:{tien_mat:1000}});await f.sync(data);await f.sync(data);assert.equal(f.cash().length,1);assert.equal(f.cash()[0].gia_tri,1000);assert.equal(f.stock.get(a),13);assert.equal(f.stock.get(b),24);});
