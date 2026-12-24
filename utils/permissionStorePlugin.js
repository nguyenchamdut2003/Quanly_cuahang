const context=require('./permissionRequestContext');
const core=require('../public/javascripts/permission-core');
const shared=new Set(['HangHoa','NhaCungCap','KhachHang','NhomHangHoa','DonViTinh','ThuocTinh','GiaTriThuocTinh','BangGia']);
function fail(){return Object.assign(new Error('Dữ liệu nằm ngoài cửa hàng được cấp quyền.'),{status:403,statusCode:403,code:'STORE_SCOPE_FORBIDDEN'});}
function access(model){
 const req=context.current(),user=req?.user;
 if(!user||user.vai_tro==='super_admin'||!user.phan_quyen||['NguoiDung','NhomQuyen'].includes(model.modelName))return null;
 const store=String(req.session?.cua_hang_id||user.cua_hang_id||'');
 const all=user.phan_quyen.tat_ca_cua_hang===true;
 const stores=(user.phan_quyen.cua_hang_ids||[]).map(String);
 if(model.modelName==='CuaHang')return {filter:all?{}:{_id:{$in:stores}},user,store,storeModel:true};
 if(!model.schema.path('cua_hang_id'))return null;
 const valid=store&&core.storeAllowed(user,store);
 return {filter:valid?(shared.has(model.modelName)?{$or:[{cua_hang_id:store},{cua_hang_id:null}]}:{cua_hang_id:store}):{_id:{$in:[]}},user,store:valid?store:null};
}
// MongoDB derives insert fields from equality predicates on an upsert.
// Validate an existing store constraint and emit it only once, even inside $and.
function scopedFilter(filter, scope, upsert) {
  if (!upsert || scope.storeModel) return { $and: [filter, scope.filter] };
  if (!scope.store) throw fail();
  // Shared catalog queries use a store-or-global condition, not a fixed store.
  if (!scope.filter.cua_hang_id) return { $and: [filter, scope.filter] };

  function withoutStore(condition) {
    const remaining = { ...condition };
    if (Object.hasOwn(remaining, 'cua_hang_id')) {
      const field = remaining.cua_hang_id;
      const value = field && Object.hasOwn(field, '$eq') && Object.keys(field).length === 1
        ? field.$eq : field;
      if (typeof value !== 'string' && value?._bsontype !== 'ObjectId') throw fail();
      if (String(value).toLowerCase() !== scope.store.toLowerCase()) throw fail();
      delete remaining.cua_hang_id;
    }
    if (Array.isArray(remaining.$and)) remaining.$and = remaining.$and.map(withoutStore);
    return remaining;
  }

  return { ...withoutStore(filter), cua_hang_id: scope.store };
}
function plugin(schema){
 schema.pre(/^(find|count|distinct|update|delete|replace)/,function(){
  const a=access(this.model);if(!a)return;
  this.setQuery(scopedFilter(this.getFilter(), a, this.getOptions().upsert));
  const update=this.getUpdate?.();
  if(update){
   if(['replaceOne','findOneAndReplace'].includes(this.op)&&!a.storeModel){if(!a.store)throw fail();update.cua_hang_id=a.store;}
   if(Array.isArray(update))throw fail();
   for(const entry of [update,update.$set,update.$setOnInsert])if(entry&&Object.prototype.hasOwnProperty.call(entry,'cua_hang_id')&&String(entry.cua_hang_id||'')!==a.store)throw fail();
   if(update.$unset&&Object.prototype.hasOwnProperty.call(update.$unset,'cua_hang_id'))throw fail();
   if(update.$rename&&(Object.keys(update.$rename).includes('cua_hang_id')||Object.values(update.$rename).includes('cua_hang_id')))throw fail();
  }
 });
 schema.pre('bulkWrite',function(operations){
  const a=access(this);if(!a)return;
  for(const operation of operations){
   const name=Object.keys(operation)[0],entry=operation[name];
   if(name==='insertOne'){
    if(!a.storeModel){if(!a.store)throw fail();if(!entry.document.cua_hang_id)entry.document.cua_hang_id=a.store;if(String(entry.document.cua_hang_id)!==a.store)throw fail();}
    continue;
   }
   entry.filter = scopedFilter(entry.filter || {}, a, entry.upsert);
   const update=entry.update||entry.replacement;
   if(Array.isArray(update))throw fail();
   for(const item of [update,update&&update.$set,update&&update.$setOnInsert])if(item&&Object.prototype.hasOwnProperty.call(item,'cua_hang_id')&&String(item.cua_hang_id||'')!==a.store)throw fail();
   if(update&&update.$unset&&'cua_hang_id'in update.$unset)throw fail();
   if(update&&update.$rename&&('cua_hang_id'in update.$rename||Object.values(update.$rename).includes('cua_hang_id')))throw fail();
   if(entry.replacement&&!a.storeModel){if(!a.store)throw fail();entry.replacement.cua_hang_id=a.store;}
  }
 });
 schema.pre('aggregate',function(){
  const a=access(this._model);if(!a)return;
  const ObjectId=this._model.db.base.Types.ObjectId;
  const cast=value=>Array.isArray(value)?value.map(cast):value&&typeof value==='object'?Object.fromEntries(Object.entries(value).map(([k,v])=>[k,cast(v)])):typeof value==='string'&&/^[a-f\d]{24}$/i.test(value)?new ObjectId(value):value;
  const pipeline=this.pipeline(),index=pipeline[0]&&('$geoNear'in pipeline[0]||'$search'in pipeline[0])?1:0;
  pipeline.splice(index,0,{$match:cast(a.filter)});
 });
 schema.pre('validate',function(){
  const a=access(this.constructor);if(!a||a.storeModel)return;
  if(!a.store)throw fail();
  if(this.isNew&&!this.cua_hang_id)this.cua_hang_id=a.store;
  if(String(this.cua_hang_id||'')!==a.store)throw fail();
 });
 schema.pre('insertMany',function(docs){
  const a=access(this);if(a&&!a.storeModel)for(const doc of docs){if(!a.store)throw fail();if(!doc.cua_hang_id)doc.cua_hang_id=a.store;if(String(doc.cua_hang_id)!==a.store)throw fail();}
 });
}
module.exports={plugin,access};
