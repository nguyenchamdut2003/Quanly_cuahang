'use strict';
const {before,after,test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),net=require('node:net');
const {spawn}=require('node:child_process');
const mongoose=require('mongoose'),bcrypt=require('bcrypt');
const core=require('../../public/javascripts/permission-core');
let mongod,server,models,url,dir,seed,users,cookies={};
const root=path.resolve(__dirname,'../..');
async function freePort(){const s=net.createServer();await new Promise(resolve=>s.listen(0,'127.0.0.1',resolve));const port=s.address().port;await new Promise(resolve=>s.close(resolve));return port;}
async function request(who,route,body,method='GET',headers={}){
  const response=await fetch(url+route,{method,redirect:'manual',headers:{Accept:'application/json',...(cookies[who]?{Cookie:cookies[who]}:{}),...(body===undefined?{}:{'Content-Type':'application/json'}),...headers},body:body===undefined?undefined:JSON.stringify(body)});
  const text=await response.text();let data;try{data=JSON.parse(text);}catch(_){data=text;}
  return {status:response.status,data,text,response};
}
before(async()=>{
  const binary=process.env.MONGOD_BINARY||'C:/Program Files/MongoDB/Server/8.2/bin/mongod.exe';
  assert.ok(fs.existsSync(binary),'Set MONGOD_BINARY to a local MongoDB binary');
  const port=await freePort();dir=fs.mkdtempSync(path.join(root,'.tmp','permission-mongo-'));
  mongod=spawn(binary,['--dbpath',dir,'--port',String(port),'--bind_ip','127.0.0.1','--replSet','permission_tests','--logpath',path.join(dir,'mongod.log')],{windowsHide:true,stdio:'ignore'});
  let client;const deadline=Date.now()+30000;
  while(Date.now()<deadline){try{client=await mongoose.mongo.MongoClient.connect('mongodb://127.0.0.1:'+port+'/?directConnection=true',{serverSelectionTimeoutMS:500});break;}catch(_){await new Promise(resolve=>setTimeout(resolve,200));}}
  assert.ok(client,'Temporary mongod did not start');
  await client.db('admin').command({replSetInitiate:{_id:'permission_tests',members:[{_id:0,host:'127.0.0.1:'+port}]}});await client.close();
  await mongoose.connect('mongodb://127.0.0.1:'+port+'/permission_tests?replicaSet=permission_tests',{serverSelectionTimeoutMS:30000});
  // Use only this disposable DB: never load the application's .env or MONGO_URI.
  require.cache[require.resolve('dotenv')]={id:require.resolve('dotenv'),filename:require.resolve('dotenv'),loaded:true,exports:{config:()=>({parsed:{}})}};
  mongoose.set('strictQuery',true);
  mongoose.plugin(require('../../utils/permissionStorePlugin').plugin);
  mongoose.plugin(require('../../utils/permissionDocumentScope').plugin);
  const dbPath=require.resolve('../../models/db.model');require.cache[dbPath]={id:dbPath,filename:dbPath,loaded:true,exports:{mongoose,connectDB:async()=>mongoose}};
  process.env.GOOGLE_CLIENT_ID='test-client';process.env.GOOGLE_CLIENT_SECRET='test-secret';process.env.GOOGLE_CALLBACK_URL='http://localhost/auth/google/callback';process.env.SESSION_SECRET='isolated-permission-test';
  const app=require('../../app');models=require('../../models/kiot.model');
  const {CuaHang,Kho,NhaCungCap,HangHoa,DonViTinh,NguoiDung,PhieuNhap,CTPhieuNhap}=models;
  const [store,otherStore]=await CuaHang.create([{ma_cua_hang:'TEST01',ten_cua_hang:'Test store',trang_thai:'active'},{ma_cua_hang:'TEST02',ten_cua_hang:'Other store',trang_thai:'active'}]);
  const [warehouse,otherWarehouse]=await Kho.create([{cua_hang_id:store._id,ma_kho:'TESTK01',ten_kho:'Test warehouse'},{cua_hang_id:otherStore._id,ma_kho:'TESTK02',ten_kho:'Other warehouse'}]);
  const [supplier,otherSupplier]=await NhaCungCap.create([{cua_hang_id:store._id,ma_ncc:'TESTN01',ten_ncc:'Test supplier',trang_thai:'active'},{cua_hang_id:otherStore._id,ma_ncc:'TESTN02',ten_ncc:'Other supplier',trang_thai:'active'}]);
  const unit=await DonViTinh.create({cua_hang_id:store._id,ten_don_vi:'kg',trang_thai:'active'});
  const [product,foreignProduct,lotProduct]=await HangHoa.create([{cua_hang_id:store._id,ma_hang:'TESTP01',ten_hang:'Test product',nha_cung_cap_id:supplier._id,don_vi_tinh_id:unit._id,gia_nhap_cuoi:12500,gia_von:8700,trang_thai:'active',quan_ly_theo_lo:false},{cua_hang_id:otherStore._id,ma_hang:'TESTP02',ten_hang:'Foreign product',nha_cung_cap_id:otherSupplier._id,gia_nhap_cuoi:998877,gia_von:887766,trang_thai:'active'},{cua_hang_id:store._id,ma_hang:'TESTP03',ten_hang:'Lot product',nha_cung_cap_id:supplier._id,don_vi_tinh_id:unit._id,gia_nhap_cuoi:21000,gia_von:17000,trang_thai:'active',quan_ly_theo_lo:true}]);
  const lot=await models.LoHang.create({cua_hang_id:store._id,kho_id:warehouse._id,hang_hoa_id:lotProduct._id,ma_lo:'TESTLOT01',ten_lo:'Test lot',don_gia_nhap:21000,gia_von:17000,trang_thai:'active'});
  const password_hash=await bcrypt.hash('12345678',4);
  async function user(name,rights,prices=[],ownStore=store){return NguoiDung.create({email:name+'@test.local',ho_ten:name,password_hash,vai_tro:'ban_hang',trang_thai:'active',cua_hang_id:ownStore._id,phan_quyen:{ma_vai_tro:'ban_hang',quyen_hieu_luc:rights,quyen_gia:prices,cua_hang_ids:[ownStore._id],tat_ca_cua_hang:false,nhom_hoat_dong:true}});}
  users={owner:await NguoiDung.create({email:'owner@test.local',ho_ten:'Owner',password_hash,vai_tro:'super_admin',trang_thai:'active',cua_hang_id:store._id}),creator:await user('creator',['phieu_nhap.view','phieu_nhap.create','phieu_nhap.update'],['gia_nhap.view']),viewer:await user('viewer',['phieu_nhap.view'],['gia_nhap.view']),restricted:await user('restricted',['phieu_nhap.view_own','phieu_nhap.create','phieu_nhap.update']),other:await user('other',['phieu_nhap.view','phieu_nhap.create']),foreign:await user('foreign',['phieu_nhap.view'],['gia_nhap.view'],otherStore)};
  const otherPurchase=await PhieuNhap.create({cua_hang_id:store._id,kho_id:warehouse._id,nha_cung_cap_id:supplier._id,ma_phieu_nhap:'PN000001',trang_thai:'draft',nguoi_tao_id:users.other._id,tong_tien:12500,can_tra_ncc:12500});
  await CTPhieuNhap.create({phieu_nhap_id:otherPurchase._id,hang_hoa_id:product._id,so_luong:1,don_gia_nhap:12500,thanh_tien:12500});
  seed={store,otherStore,warehouse,otherWarehouse,supplier,otherSupplier,product,foreignProduct,lotProduct,lot,otherPurchase};
  server=app.listen(0,'127.0.0.1');await new Promise(resolve=>server.once('listening',resolve));url='http://127.0.0.1:'+server.address().port;
  for(const [key,account] of Object.entries(users)){
    const login=await request(null,'/login',{email:account.email,password:'12345678'},'POST');
    assert.equal(login.status,302,'login '+key+': '+login.text);
    cookies[key]=login.response.headers.getSetCookie().map(value=>value.split(';')[0]).join('; ');
    assert.ok(cookies[key]);
  }
}, {timeout:60000});
after(async()=>{
  if(server)await new Promise(resolve=>server.close(resolve));await mongoose.disconnect();
  if(mongod){mongod.kill();await new Promise(resolve=>{if(mongod.exitCode!==null)return resolve();mongod.once('exit',resolve);});}
  if(dir&&path.resolve(dir).startsWith(path.join(root,'.tmp')+path.sep))fs.rmSync(dir,{recursive:true,force:true});
});
test('purchase creator can use dependencies without opening Products or managing products',async()=>{
  assert.equal((await request('creator','/nhap-hang/create')).status,200);
  assert.equal((await request('creator','/hang-hoa')).status,403);
  const products=await request('creator','/api/hang-hoa');assert.equal(products.status,200);assert.ok(products.data.items.some(row=>row.ma_hang==='TESTP01'));
  assert.ok(!products.data.items.some(row=>row.ma_hang==='TESTP02'));assert.equal(products.data.items[0].gia_von,undefined);
  assert.equal((await request('creator','/api/hang-hoa/quick-create',{ten_hang:'Forbidden'},'POST')).status,403);
  const lots=await request('creator','/api/hang-hoa/'+seed.lotProduct._id+'/lo-hang?kho_id='+seed.warehouse._id);assert.equal(lots.status,200);assert.equal(lots.data.items.length,1);assert.equal(lots.data.items[0].gia_von,undefined);
});
test('view-only, direct URL/API, and store boundaries are enforced',async()=>{
  assert.equal((await request('viewer','/nhap-hang/create')).status,403);
  assert.equal((await request('viewer','/nhap-hang/create',{},'POST')).status,403);
  assert.equal((await request('restricted','/api/hang-hoa?cua_hang_id='+seed.otherStore._id)).status,403);
  assert.equal((await request('creator','/api/hang-hoa/'+seed.foreignProduct._id+'/lo-hang')).status,404);
  assert.equal((await request('creator','/api/hang-hoa/'+seed.lotProduct._id+'/lo-hang?kho_id='+seed.otherWarehouse._id)).status,404);
  assert.equal((await request('creator','/nhap-hang/api/nha-cung-cap/'+seed.otherSupplier._id+'/dia-chi')).status,404);
  assert.equal((await request('foreign','/nhap-hang/'+seed.otherPurchase._id+'/detail')).status,404);
});
test('hidden purchase prices are absent and malicious nested prices are rejected',async()=>{
  const products=await request('restricted','/api/hang-hoa');assert.equal(products.status,200);
  for(const item of products.data.items){assert.equal(item.gia_nhap_cuoi,undefined);assert.equal(item.gia_von,undefined);}
  const base={kho_id:String(seed.warehouse._id),nha_cung_cap_id:String(seed.supplier._id),submitMode:'draft'};
  const bad=await request('restricted','/nhap-hang/create',{...base,items_json:JSON.stringify([{hang_hoa_id:seed.product._id,so_luong:1,don_gia:0}])},'POST');assert.equal(bad.status,403);
  const created=await request('restricted','/nhap-hang/create',{...base,items_json:JSON.stringify([{hang_hoa_id:seed.product._id,so_luong:2}])},'POST');assert.equal(created.status,200,created.text);seed.ownPurchase=created.data.purchase_id;
  const line=await models.CTPhieuNhap.findOne({phieu_nhap_id:seed.ownPurchase}).lean();assert.equal(line.don_gia_nhap,12500);
  const detail=await request('restricted','/nhap-hang/'+seed.ownPurchase+'/detail');assert.equal(detail.status,200);assert.equal(detail.data.data.items[0].don_gia_nhap,undefined);assert.equal(detail.data.data.ticket.tong_tien,undefined);
  const saved=await request('restricted','/nhap-hang/'+seed.ownPurchase+'/save',{ghi_chu:'Quantity-only edit',items:[{_id:String(line._id),so_luong:3,ghi_chu:'Keep stored price'}]},'POST');assert.equal(saved.status,200,saved.text);
  const after=await models.CTPhieuNhap.findById(line._id).lean();assert.equal(after.don_gia_nhap,12500);assert.equal(after.so_luong,3);
  assert.equal((await request('restricted','/nhap-hang/'+seed.ownPurchase+'/export.xlsx')).status,403);
});
test('own scope filters list/details and rejects other users vouchers before mutation',async()=>{
  assert.ok(seed.ownPurchase);
  const own=await request('restricted','/nhap-hang');assert.equal(own.status,200);assert.ok(!own.text.includes('PN000001'));
  const other=await request('restricted','/nhap-hang/'+seed.otherPurchase._id+'/detail');assert.equal(other.status,403);
  const mutation=await request('restricted','/nhap-hang/'+seed.otherPurchase._id+'/cancel',{},'POST');assert.equal(mutation.status,403);
  assert.equal((await models.PhieuNhap.findById(seed.otherPurchase._id).lean()).trang_thai,'draft');
});
test('accounts save custom functional/price grants, inherit role presets and reject conflicts',async()=>{
  const page=await request('owner','/phan-quyen-tai-khoan');assert.equal(page.status,200,page.text);
  const state=JSON.parse(page.text.match(/id="permissionBootstrap">([\s\S]*?)<\/script>/)[1]);
  const headers={'X-CSRF-Token':state.csrf};
  const body={ho_ten:'New account',email:'new-account@test.local',sdt:'',password:'12345678',confirm_password:'12345678',ma_vai_tro:'ban_hang',trang_thai:'active',current_store_id:String(seed.store._id),quyen:['phieu_nhap.view_own','phieu_nhap.create'],quyen_gia:['gia_nhap.view']};
  const created=await request('owner','/phan-quyen-tai-khoan/accounts',body,'POST',headers);assert.equal(created.status,201,created.text);assert.deepEqual(created.data.data.quyen,body.quyen);assert.deepEqual(created.data.data.quyen_gia,body.quyen_gia);
  const bad=await request('owner','/phan-quyen-tai-khoan/accounts',{...body,email:'invalid@test.local',quyen:['phieu_nhap.view_own','phieu_nhap.view']},'POST',headers);assert.equal(bad.status,400);
  const missingView=await request('owner','/phan-quyen-tai-khoan/accounts',{...body,email:'invalid2@test.local',quyen:['phieu_nhap.create']},'POST',headers);assert.equal(missingView.status,400);
  const role=state.roles.find(row=>row.ma_nhom_quyen==='ban_hang');
  const changed=await request('owner','/phan-quyen-tai-khoan/roles/ban_hang',{ten_nhom_quyen:role.ten_nhom_quyen,trang_thai:'active',phien_ban:role.phien_ban,quyen:['phieu_nhap.view'],quyen_gia:[]},'PUT',headers);assert.equal(changed.status,200,changed.text);
  const account=await models.NguoiDung.findById(created.data.data._id).select('+phan_quyen').lean();assert.deepEqual(account.phan_quyen.quyen_hieu_luc,body.quyen);assert.deepEqual(account.phan_quyen.quyen_gia,body.quyen_gia);
  const updated=await request('owner','/phan-quyen-tai-khoan/accounts/'+account._id,{...body,ho_ten:'Edited account',quyen_gia:[]},'PUT',headers);assert.equal(updated.status,200,updated.text);assert.deepEqual(updated.data.data.quyen_gia,[]);
});
test('existing purchase create, detail, complete and export remain functional',async()=>{
  const created=await request('creator','/nhap-hang/create',{kho_id:String(seed.warehouse._id),nha_cung_cap_id:String(seed.supplier._id),submitMode:'draft',items_json:JSON.stringify([{hang_hoa_id:seed.product._id,so_luong:1,don_gia:15000}])},'POST');assert.equal(created.status,200,created.text);
  const purchaseId=created.data.purchase_id;assert.equal((await request('creator','/nhap-hang/'+purchaseId+'/detail')).status,200);
  const complete=await request('creator','/nhap-hang/'+purchaseId+'/complete',{},'POST');assert.equal(complete.status,200,complete.text);
  assert.equal((await models.PhieuNhap.findById(purchaseId).lean()).trang_thai,'completed');
  const csv=await request('creator','/nhap-hang/'+purchaseId+'/export.csv');assert.equal(csv.status,200,csv.text);assert.ok(csv.text.includes('15000'));
});
