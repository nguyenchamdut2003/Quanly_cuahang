'use strict';
const mongoose = require('mongoose');
const {Schema} = mongoose;
function model(name, collection, sourceRef) {
  const schema = new Schema({
    ma_phieu_tong_hop: {type:String,required:true,unique:true},
    cua_hang_id: {type:Schema.Types.ObjectId,ref:'CuaHang',required:true},
    kho_id: {type:Schema.Types.ObjectId,ref:'Kho',required:true},
    khach_hang_id: {type:Schema.Types.ObjectId,ref:'KhachHang',required:true},
    phieu_nguon_ids: {type:[{type:Schema.Types.ObjectId,ref:sourceRef}],required:true,validate:function(v){return v.length >= (sourceRef==='HoaDonBanHang' && this.don_hang_tong_hop_id ? 1 : 2);}},
    trang_thai:{type:String,enum:['active','split'],default:'active',required:true},
    nguoi_tao_id:{type:Schema.Types.ObjectId,ref:'NguoiDung'},
    don_hang_tong_hop_id:{type:Schema.Types.ObjectId,ref:'DonHangTongHop',index:true},
    vat_chua_config:Schema.Types.Mixed, delivery_count:{type:Number,default:0},
    ghi_chu:String, ngay_tach:Date, nguoi_tach_id:{type:Schema.Types.ObjectId,ref:'NguoiDung'}
  },{collection,timestamps:{createdAt:'created_at',updatedAt:'updated_at'}});
  schema.index({cua_hang_id:1,created_at:-1});
  schema.index({cua_hang_id:1,phieu_nguon_ids:1},{unique:true,partialFilterExpression:{trang_thai:'active'},name:'uq_active_sales_group_source'});
  return mongoose.models[name] || mongoose.model(name,schema);
}
module.exports={DonHangTongHop:model('DonHangTongHop','don_hang_tong_hop','DonHang'),HoaDonTongHop:model('HoaDonTongHop','hoa_don_tong_hop','HoaDonBanHang')};
