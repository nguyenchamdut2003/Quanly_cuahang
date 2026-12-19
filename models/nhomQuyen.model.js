const { mongoose } = require('./db.model');
const core = require('../public/javascripts/permission-core');
const schema = new mongoose.Schema({
  ma_nhom_quyen: {type:String,required:true,unique:true,immutable:true,enum:core.roles.filter(r=>!r.locked).map(r=>r.code)},
  ten_nhom_quyen: {type:String,required:true,trim:true,maxlength:120},
  mo_ta: {type:String,trim:true,maxlength:1000,default:''},
  quyen: {type:[String],default:[],validate:{validator:value=>{try{return JSON.stringify(core.normalize(value))===JSON.stringify(value);}catch(_){return false;}},message:'Quyền phải thuộc danh mục và có quyền Xem tương ứng.'}},
  quyen_gia: {type:[String],default:undefined,validate:{validator:value=>{try{return value===undefined||JSON.stringify(core.normalizePrices(value))===JSON.stringify(value);}catch(_){return false;}},message:'Quyền xem giá không hợp lệ.'}},
  trang_thai: {type:String,enum:['active','inactive'],default:'active'},
  phien_ban: {type:Number,default:1,min:1},
  nguoi_tao_id: {type:mongoose.Schema.Types.ObjectId,ref:'NguoiDung'},
  nguoi_cap_nhat_id: {type:mongoose.Schema.Types.ObjectId,ref:'NguoiDung'}
},{collection:'nhom_quyen',timestamps:{createdAt:'created_at',updatedAt:'updated_at'}});
module.exports = mongoose.models.NhomQuyen || mongoose.model('NhomQuyen',schema);
