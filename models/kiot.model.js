var db = require('./db.model');
const mongoose = db.mongoose;
const Schema = mongoose.Schema;
const ObjectId = Schema.Types.ObjectId;
// Compatibility exports keep existing consumers on the relocated model instances.
const { PhieuNhap, CTPhieuNhap, GopPhieuNhap, PhieuNhapTongHop } = require('./phieunhap.model');

const CuaHangSchema = new Schema({
  ma_cua_hang: { type: String, unique: true },
  ten_cua_hang: { type: String },
  ma_so_thue: { type: String },
  dia_chi: { type: String },
  dia_chi_chi_tiet: { type: String },
  dia_chi_day_du: { type: String },
  tinh_thanh: { type: String },
  tinh_thanh_id: { type: Number },
  phuong_xa: { type: String },
  phuong_xa_code: { type: String },
  sdt: { type: String },
  email: { type: String },
  ghi_chu: { type: String, default: '' },
  trang_thai: {
    type: String,
    enum: ['active', 'inactive'],
    default: 'active'
  },
}, {
  collection: 'cua_hang',
  timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' }
});

const NguoiDungSchema = new Schema({
  cua_hang_id: { type: ObjectId, ref: 'CuaHang' },
  google_id: { type: String, unique: true, sparse: true },
  email: { type: String, unique: true, required: true, trim: true, lowercase: true },
  password_hash: { type: String, select: false },
  ho_ten: { type: String },
  anh_dai_dien: { type: String },
  sdt: { type: String },
  dia_chi_chi_tiet: { type: String, trim: true },
  phuong_xa: { type: String, trim: true },
  tinh_thanh: { type: String, trim: true },
  dia_chi_day_du: { type: String, trim: true },
  vai_tro: {
    type: String,
    enum: ['super_admin', 'admin', 'quan_ly', 'ban_hang', 'kho', 'ke_toan', 'nhan_vien', 'user'],
    default: 'user'
  },
  phan_quyen: {
    type: new Schema({
      ma_vai_tro: {type:String,enum:['quan_ly','ban_hang','kho','ke_toan','user'],default:'user'},
      nhom_quyen_id: {type:ObjectId,ref:'NhomQuyen'},
      quyen_hieu_luc: {type:[String],default:[]},
      quyen_gia: {type:[String],default:undefined,validate:{validator:function(value) {
        // A profile edit may still carry an unchanged price array from an older account.
        if (value === undefined || (this.isNew === false && !this.isModified('quyen_gia'))) return true;
        return JSON.stringify(require('../public/javascripts/permission-core').normalizePrices(value)) === JSON.stringify(value);
      },message:'Quyền xem giá không hợp lệ.'}},
      cua_hang_ids: [{type:ObjectId,ref:'CuaHang'}],
      tat_ca_cua_hang: {type:Boolean,default:false},
      nhom_hoat_dong: {type:Boolean,default:true},
      phien_ban_nhom: {type:Number,default:0},
      cap_nhat_luc: {type:Date,default:Date.now},
      cap_nhat_boi: {type:ObjectId,ref:'NguoiDung'}
    }, {_id:false}),
    default: undefined,
    select: false
  },
  must_change_password: { type: Boolean, default: false },
  trang_thai: {
    type: String,
    enum: ['active', 'inactive', 'blocked'],
    default: 'active'
  },
  lan_dang_nhap_cuoi: { type: Date }
}, {
  collection: 'nguoi_dung',
  timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' }
});

const KhoSchema = new Schema({
  cua_hang_id: { type: ObjectId, ref: 'CuaHang' },
  ma_kho: { type: String, unique: true },
  ten_kho: { type: String },
  dia_chi: { type: String },
  dia_chi_chi_tiet: { type: String },
  phuong_xa: { type: String },
  tinh_thanh: { type: String },
  dia_chi_day_du: { type: String },
  trang_thai: {
    type: String,
    enum: ['active', 'inactive'],
    default: 'active'
  },
}, {
  collection: 'kho',
  timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' }
});
const NhomKhachHangSchema = new Schema({
  cua_hang_id: { type: ObjectId, ref: 'CuaHang' },
  ten_nhom: { type: String },
  mo_ta: { type: String },
  trang_thai: {
    type: String,
    enum: ['active', 'inactive'],
    default: 'active'
  }
}, {
  collection: 'nhom_khach_hang',
  timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' }
});
const KhachHangSchema = new Schema({
  cua_hang_id: { type: ObjectId, ref: 'CuaHang' },
  nhom_khach_hang_id: { type: ObjectId, ref: 'NhomKhachHang' },
  nguoi_tao_id: { type: ObjectId, ref: 'NguoiDung' },

  ma_khach_hang: { type: String, unique: true },

  loai_khach_hang: {
    type: String,
    enum: ['ca_nhan', 'cong_ty'],
    default: 'ca_nhan'
  },

  // Tên hiển thị chung trên danh sách
  ten_khach_hang: { type: String },

  // Nếu là cá nhân
  ten_ca_nhan: { type: String },
  mst: { type: String },
  ngay_sinh: { type: Date },
  gioi_tinh: { type: String },

  // Nếu là công ty
  ten_cong_ty: { type: String },
  ma_so_thue: { type: String },
  nguoi_dai_dien: { type: String },
  chuc_vu_nguoi_dai_dien: { type: String },

  // Thông tin liên hệ chung
  sdt: { type: String },
  sdt2: { type: String },
  email: { type: String },
  facebook: { type: String },

  // Ngân hàng
  ngan_hang: { type: String },
  stk_ngan_hang: { type: String },
  chu_tai_khoan: { type: String },

  // Công nợ, doanh số
  tong_no: { type: Number, default: 0 }, // khách đang nợ cửa hàng
  tong_ban: { type: Number, default: 0 },

  khu_vuc_giao_hang: { type: String },

  ghi_chu: { type: String },

  trang_thai: {
    type: String,
    enum: ['active', 'inactive'],
    default: 'active'
  },
}, {
  collection: 'khach_hang',
  timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' }
});
const DiaChiKhachHangSchema = new Schema({
  khach_hang_id: { type: ObjectId, ref: 'KhachHang' },
  ma_dia_chi: { type: String, unique: true },
  ten_nguoi_nhan: { type: String },
  sdt_nguoi_nhan: { type: String },
  so_nha: { type: String },
  dia_chi_chi_tiet: { type: String },
  dia_chi_day_du: { type: String },
  tinh_thanh: { type: String },
  tinh_thanh_id: { type: Number },
  quan_huyen: { type: String },
  quan_huyen_id: { type: Number },
  phuong_xa: { type: String },
  phuong_xa_code: { type: String },
  loai_dia_chi: { type: String, },
  ghi_chu: { type: String },
  mac_dinh: { type: Boolean, default: false },
  trang_thai: {
    type: String,
    enum: ['active', 'inactive'],
    default: 'active'
  }
}, {
  collection: 'dia_chi_khach_hang',
  timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' }
});
const LoaiDiaChiKhachHangSchema = new Schema({
  ma_loai: { type: String, unique: true },
  ten_loai: { type: String, unique: true },
  trang_thai: {
    type: String,
    enum: ['active', 'inactive'],
    default: 'active'
  }
}, {
  collection: 'loai_dia_chi_khach_hang',
  timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' }
});
const NhomNhaCungCapSchema = new Schema({
  cua_hang_id: { type: ObjectId, ref: 'CuaHang' },
  ma_nhom_ncc: { type: String, unique: true },
  ten_nhom_ncc: { type: String },
  mo_ta: { type: String },
  trang_thai: {
    type: String,
    enum: ['active', 'inactive'],
    default: 'active'
  }
}, {
  collection: 'nhom_nha_cung_cap',
  timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' }
});
const NhaCungCapSchema = new Schema({
  cua_hang_id: { type: ObjectId, ref: 'CuaHang' },
  nhom_nha_cung_cap_id: { type: ObjectId, ref: 'NhomNhaCungCap' },
  nguoi_tao_id: { type: ObjectId, ref: 'NguoiDung' },
  ma_ncc: { type: String, unique: true },
  ten_ncc: { type: String },
  sdt: { type: String },
  email: { type: String },
  ghi_chu: { type: String },
  ten_cong_ty: { type: String },
  ma_so_thue: { type: String },
  // Cửa hàng đang nợ nhà cung cấp
  tong_no: { type: Number, default: 0 },
  tong_mua: { type: Number, default: 0 },
  trang_thai: {
    type: String,
    enum: ['active', 'inactive'],
    default: 'active'
  }
}, {
  collection: 'nha_cung_cap',
  timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' }
});
const DiaChiNccSchema = new Schema({
  nha_cung_cap_id: { type: ObjectId, ref: 'NhaCungCap' },
  ma_dia_chi: { type: String, unique: true },
  ten_nguoi_nhan: { type: String },
  sdt_nguoi_nhan: { type: String },
  so_nha: { type: String },
  dia_chi_day_du: { type: String },
  tinh_thanh: { type: String },
  quan_huyen: { type: String },
  phuong_xa: { type: String },
  loai_dia_chi: { type: String, },
  ghi_chu: { type: String },
  mac_dinh: { type: Boolean, default: false },
  trang_thai: {
    type: String,
    enum: ['active', 'inactive'],
    default: 'active'
  }
}, {
  collection: 'dia_chi_ncc',
  timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' }
});
const DoiTacGiaoHangSchema = new Schema({
  cua_hang_id: { type: ObjectId, ref: 'CuaHang' },
  ma_doi_tac: { type: String, unique: true },
  ten_doi_tac: { type: String, required: true },
  sdt: { type: String },
  email: { type: String },
  dia_chi: { type: String },
  dia_chi_chi_tiet: String,
  phuong_xa: String,
  tinh_thanh: String,
  dia_chi_day_du: String,
  ghi_chu: { type: String },
  trang_thai: {
    type: String,
    enum: ['active', 'inactive'],
    default: 'active'
  }
}, {
  collection: 'doi_tac_giao_hang',
  timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' }
});
const XeVanChuyenSchema = new Schema({
  doi_tac_giao_hang_id: { type: ObjectId, ref: 'DoiTacGiaoHang', required: true },
  ma_xe: { type: String, required: true, trim: true },
  ten_xe: String,
  bien_so_xe: { type: String, required: true, trim: true },
  tai_xe_ten: String,
  tai_xe_sdt: String,
  tuyen: String,
  mac_dinh: { type: Boolean, default: false },
  ghi_chu: String,
  trang_thai: { type: String, enum: ['active', 'inactive'], default: 'active' }
}, { collection: 'xe_van_chuyen', timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' } });
XeVanChuyenSchema.index({ doi_tac_giao_hang_id: 1, ma_xe: 1 }, { unique: true });
XeVanChuyenSchema.index({ doi_tac_giao_hang_id: 1, mac_dinh: 1 }, { unique: true, partialFilterExpression: { mac_dinh: true, trang_thai: 'active' } });

const KhachHangNhaXeSchema = new Schema({
  khach_hang_id: { type: ObjectId, ref: 'KhachHang', required: true },
  doi_tac_giao_hang_id: { type: ObjectId, ref: 'DoiTacGiaoHang', required: true, index: true },
  xe_ids: { type: [{ type: ObjectId, ref: 'XeVanChuyen' }], default: [] },
  xe_mac_dinh_id: { type: ObjectId, ref: 'XeVanChuyen', default: null },
  mac_dinh: { type: Boolean, default: false },
  ghi_chu: String,
  trang_thai: { type: String, enum: ['active', 'inactive'], default: 'active' }
}, { collection: 'khach_hang_nha_xe', timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' } });
KhachHangNhaXeSchema.index({ khach_hang_id: 1, doi_tac_giao_hang_id: 1 }, { unique: true });
KhachHangNhaXeSchema.index({ khach_hang_id: 1, mac_dinh: 1 }, { unique: true, partialFilterExpression: { mac_dinh: true, trang_thai: 'active' } });

const BangGiaVanChuyenSchema = new Schema({
  doi_tac_giao_hang_id: { type: ObjectId, ref: 'DoiTacGiaoHang' },
  cua_hang_id: { type: ObjectId, ref: 'CuaHang' },
  ten_bang_gia: { type: String },
  loai_tinh_phi: {
    type: String,
    enum: ['theo_km', 'co_dinh', 'theo_tuyen'],
    default: 'theo_km'
  },
  diem_di: { type: String },
  diem_den: { type: String },
  khoang_cach_km: { type: Number, default: 0 },
  don_gia_km: { type: Number, default: 0 },
  phi_co_dinh: { type: Number, default: 0 },
  phi_toi_thieu: { type: Number, default: 0 },
  trang_thai: {
    type: String,
    enum: ['active', 'inactive'],
    default: 'active'
  }
}, {
  collection: 'bang_gia_van_chuyen',
  timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' }
});
const NhomHangSchema = new Schema({
  cua_hang_id: { type: ObjectId, ref: 'CuaHang' },

  ma_nhom_hang: { type: String, unique: true, sparse: true },
  ten_nhom_hang: { type: String, required: true },

  mo_ta: { type: String },

  trang_thai: {
    type: String,
    enum: ['active', 'inactive'],
    default: 'active'
  }
}, {
  collection: 'nhom_hang',
  timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' }
});
const DonViTinhSchema = new Schema({
  cua_hang_id: { type: ObjectId, ref: 'CuaHang' },

  ma_don_vi: { type: String, unique: true, sparse: true },
  ten_don_vi: { type: String, required: true },

  trang_thai: {
    type: String,
    enum: ['active', 'inactive'],
    default: 'active'
  }
}, {
  collection: 'don_vi_tinh',
  timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' }
});

const HangHoaSchema = new Schema({
  cua_hang_id: { type: ObjectId, ref: 'CuaHang' },
  nhom_hang_id: { type: ObjectId, ref: 'NhomHang' },
  thuong_hieu_id: { type: ObjectId, ref: 'ThuongHieu' },
  don_vi_tinh_id: { type: ObjectId, ref: 'DonViTinh' },
  nha_cung_cap_id: { type: ObjectId, ref: 'NhaCungCap' },
  nguoi_tao_id: { type: ObjectId, ref: 'NguoiDung' },

  ma_hang: { type: String, unique: true, sparse: true },
  ten_hang: { type: String, required: true },

  mo_ta: { type: String },
  ghi_chu_dat_hang: { type: String },

  gia_von: {
    type: Number,
    default: 0
  },

  gia_nhap_cuoi: {
    type: Number,
    default: 0
  },

  loai_gia: {
    type: String,
    enum: ['thi_truong', 'co_dinh'],
    default: 'thi_truong'
  },

  gia_co_dinh: {
    type: Number,
    default: 0
  },

  ban_truc_tiep: {
    type: Boolean,
    default: true
  },

  quan_ly_theo_lo: {
    type: Boolean,
    default: false
  },

  han_su_dung_mac_dinh_so_ngay: {
    type: Number,
    default: 5
  },

  anh_san_pham: {
    type: String
  },

  // Stable lifecycle boundary for source-bound historical returns/corrections.
  ngung_kinh_doanh_at: { type: Date },

  trang_thai: {
    type: String,
    enum: ['active', 'inactive'],
    default: 'active'
  },
}, {
  collection: 'hang_hoa',
  timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' }
});
const TonKhoSchema = new Schema({
  cua_hang_id: { type: ObjectId, ref: 'CuaHang' },
  kho_id: { type: ObjectId, ref: 'Kho', required: true },
  hang_hoa_id: { type: ObjectId, ref: 'HangHoa', required: true },

  so_luong: {
    type: Number,
    default: 0
  }
}, {
  collection: 'ton_kho',
  timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' }
});
TonKhoSchema.index(
  { kho_id: 1, hang_hoa_id: 1 },
  { unique: true }
);
const BangGiaSchema = new Schema({
  cua_hang_id: { type: ObjectId, ref: 'CuaHang' },
  nguoi_tao_id: { type: ObjectId, ref: 'NguoiDung' },

  ma_bang_gia: { type: String, unique: true, sparse: true },
  ten_bang_gia: { type: String, required: true },

  ngay_bat_dau: { type: Date },
  ngay_ket_thuc: { type: Date },

  trang_thai: {
    type: String,
    enum: ['active', 'inactive', 'draft'],
    default: 'active'
  },

  nguon_gia: {
    type: String,
    enum: ['nhap_tay', 'gia_von', 'gia_nhap_cuoi', 'bang_gia_khac'],
    default: 'nhap_tay'
  },

  bang_gia_goc_id: {
    type: ObjectId,
    ref: 'BangGia'
  },

  phep_tinh: {
    type: String,
    enum: ['cong', 'tru']
  },

  kieu_dieu_chinh: {
    type: String,
    enum: ['vnd', 'phan_tram']
  },

  gia_tri_dieu_chinh: {
    type: Number,
    default: 0
  },

  cho_phep_hang_ngoai_bang_gia: {
    type: Boolean,
    default: true
  },

  canh_bao_hang_ngoai_bang_gia: {
    type: Boolean,
    default: false
  },

  ghi_chu: { type: String }
}, {
  collection: 'bang_gia',
  timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' }
});
const CtBangGiaSchema = new Schema({
  bang_gia_id: {
    type: ObjectId,
    ref: 'BangGia',
    required: true
  },

  hang_hoa_id: {
    type: ObjectId,
    ref: 'HangHoa',
    required: true
  },

  gia_goc: {
    type: Number,
    default: 0
  },

  gia_ban: {
    type: Number,
    default: 0
  }
}, {
  collection: 'ct_bang_gia',
  timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' }
});
CtBangGiaSchema.index(
  { bang_gia_id: 1, hang_hoa_id: 1 },
  { unique: true }
);

const GiaBanHangHoaSchema = new Schema({
  cua_hang_id: { type: ObjectId, ref: 'CuaHang', index: true },
  bang_gia_id: { type: ObjectId, ref: 'BangGia', default: null, index: true },

  hang_hoa_id: { type: ObjectId, ref: 'HangHoa', required: true, index: true },
  lo_hang_id: { type: ObjectId, ref: 'LoHang', default: null, index: true },

  gia_tri_thuoc_tinh_id: { type: ObjectId, ref: 'GiaTriThuocTinh', default: null, index: true },
  ten_quy_cach: { type: String, default: '', trim: true },

  gia_co_dinh: { type: Number, default: 0, min: 0 },
  gia_thi_truong: { type: Number, default: 0, min: 0 },

  loai_ap_dung: {
    type: String,
    enum: ['co_dinh', 'thi_truong', 'ca_hai'],
    default: 'co_dinh'
  },

  gia_mac_dinh: {
    type: String,
    enum: ['co_dinh', 'thi_truong'],
    default: 'co_dinh'
  },

  cho_phep_sua_gia: { type: Boolean, default: true },

  trang_thai: {
    type: String,
    enum: ['active', 'inactive'],
    default: 'active',
    index: true
  }
}, {
  collection: 'gia_ban_hang_hoa',
  timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' }
});

GiaBanHangHoaSchema.index({ cua_hang_id: 1, bang_gia_id: 1, hang_hoa_id: 1, lo_hang_id: 1 });
GiaBanHangHoaSchema.index({ hang_hoa_id: 1, lo_hang_id: 1, gia_tri_thuoc_tinh_id: 1, ten_quy_cach: 1 });
GiaBanHangHoaSchema.index({ hang_hoa_id: 1, trang_thai: 1 });
const PhieuTraHangNhapSchema = new Schema({
  vat_chua_request_key: { type: String, trim: true, maxlength: 120 },
  vat_chua_config: { type: Schema.Types.Mixed, default: undefined },
  cua_hang_id: { type: ObjectId, ref: 'CuaHang', required: true },
  kho_id: { type: ObjectId, ref: 'Kho' },
  ma_phieu_tra_nhap: { type: String, unique: true, sparse: true },
  ngay_tra: { type: Date, default: Date.now },
  nha_cung_cap_id: { type: ObjectId, ref: 'NhaCungCap' },
  phieu_nhap_id: { type: ObjectId, ref: 'PhieuNhap' },
  phieu_tra_tong_hop_id: { type: ObjectId, ref: 'PhieuTraHangTongHop', default: null, index: true },
  // Explicit debt offset for new grouped returns. Missing means legacy accounting.
  gia_tri_can_tru_cong_no: { type: Number, min: 0 },
  tong_tien_hang: { type: Number, default: 0 },
  giam_gia: { type: Number, default: 0 },
  kieu_giam_gia: { type: String, enum: ['vnd', 'percent'], default: 'vnd' },
  ncc_can_tra: { type: Number, default: 0 },
  ncc_da_tra: { type: Number, default: 0 },
  // Draft refund plans are not money received. Missing keeps old drafts readable.
  ncc_hoan_du_kien: { type: Number, min: 0 },
  chi_tiet_hoan_du_kien: {
    type: new Schema({
      tien_mat: { type: Number, default: 0, min: 0 },
      so_quy_tien_mat_id: { type: ObjectId, ref: 'SoQuy', default: null },
      chuyen_khoan: { type: Number, default: 0, min: 0 },
      so_quy_chuyen_khoan_id: { type: ObjectId, ref: 'SoQuy', default: null },
      tien_tra_khach: { type: Number, default: 0, min: 0 }
    }, { _id: false }),
    default: undefined
  },
  ncc_con_phai_tra: { type: Number, default: 0 },
  so_quy_id: { type: ObjectId, ref: 'SoQuy' },
  chi_tiet_thanh_toan: {
    tien_mat: { type: Number, default: 0, min: 0 },
    so_quy_tien_mat_id: { type: ObjectId, ref: 'SoQuy', default: null },
    chuyen_khoan: { type: Number, default: 0, min: 0 },
    so_quy_chuyen_khoan_id: { type: ObjectId, ref: 'SoQuy', default: null },
    tien_tra_khach: { type: Number, default: 0, min: 0 }
  },
  tinh_vao_cong_no: { type: Boolean, default: true },
  tong_tien_tra: { type: Number, default: 0 },
  trang_thai: { type: String, enum: ['draft', 'completed', 'cancelled'], default: 'completed' },
  trang_thai_du_lieu: { type: String, enum: ['active', 'inactive'], default: 'active' },
  ly_do: { type: String },
  ghi_chu: { type: String },
  nguoi_tra_id: { type: ObjectId, ref: 'NguoiDung' },
  nguoi_tao_id: { type: ObjectId, ref: 'NguoiDung' },
}, {
  collection: 'phieu_tra_hang_nhap',
  timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' }
});
PhieuTraHangNhapSchema.index({ cua_hang_id: 1, phieu_tra_tong_hop_id: 1, trang_thai_du_lieu: 1 });
const PhieuTraHangTongHopSchema = new Schema({
  ma_phieu_tra_tong_hop: { type: String, required: true, unique: true, trim: true },
  request_key: { type: String, trim: true },
  phieu_nhap_tong_hop_id: { type: ObjectId, ref: 'PhieuNhapTongHop', required: true },
  cua_hang_id: { type: ObjectId, ref: 'CuaHang', required: true },
  kho_id: { type: ObjectId, ref: 'Kho', required: true },
  nha_cung_cap_id: { type: ObjectId, ref: 'NhaCungCap', required: true },
  ngay_tra: { type: Date, default: Date.now },
  nguoi_tao_id: { type: ObjectId, ref: 'NguoiDung', required: true },
  ghi_chu: { type: String, default: '' },
  vat_chua_config: { type: Schema.Types.Mixed, default: undefined },
  trang_thai: { type: String, enum: ['active', 'cancelled'], default: 'active' }
}, { collection: 'phieu_tra_hang_nhap_tong_hop', timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' } });
PhieuTraHangTongHopSchema.index({ cua_hang_id: 1, phieu_nhap_tong_hop_id: 1, ngay_tra: -1 });
PhieuTraHangTongHopSchema.index({ cua_hang_id: 1, ngay_tra: -1 });
PhieuTraHangTongHopSchema.index({ cua_hang_id: 1, request_key: 1 }, { unique: true, partialFilterExpression: { request_key: { $type: 'string' } } });
const CtPhieuTraHangNhapSchema = new Schema({
  phieu_tra_nhap_id: { type: ObjectId, ref: 'PhieuTraHangNhap', required: true },
  phieu_nhap_id: { type: ObjectId, ref: 'PhieuNhap' },
  ct_phieu_nhap_id: { type: ObjectId, ref: 'CTPhieuNhap' },
  hang_hoa_id: { type: ObjectId, ref: 'HangHoa', required: true },
  lo_hang_id: { type: ObjectId, ref: 'LoHang' },
  /** Quy cách trong lô (trùng ten_quy_cach trong TonKhoLoQuyCach / lot_info.quy_cach_items) */
  ten_quy_cach: { type: String, trim: true },
  ton_kho_lo_quy_cach_id: { type: ObjectId, ref: 'TonKhoLoQuyCach' },
  gia_tri_thuoc_tinh_id: { type: ObjectId, ref: 'GiaTriThuocTinh' },
  don_vi_tinh_id: { type: ObjectId, ref: 'DonViTinh' },
  so_luong: { type: Number, default: 0 },
  don_gia: { type: Number, default: 0 },
  gia_nhap: { type: Number, default: 0 },
  gia_tra_lai: { type: Number, default: 0 },
  ghi_chu: { type: String },
  thanh_tien: { type: Number, default: 0 },
}, {
  collection: 'ct_phieu_tra_hang_nhap',
  timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' }
});
const LichSuKhoSchema = new Schema({
  cua_hang_id: {
    type: ObjectId,
    ref: 'CuaHang',
    required: true
  },

  chi_nhanh_id: {
    type: ObjectId,
    ref: 'ChiNhanh'
  },

  kho_id: {
    type: ObjectId,
    ref: 'Kho',
    required: true
  },

  hang_hoa_id: {
    type: ObjectId,
    ref: 'HangHoa',
    required: true
  },

  lo_hang_id: {
    type: ObjectId,
    ref: 'LoHang'
  },
  gia_tri_thuoc_tinh_id: {
    type: ObjectId,
    ref: 'GiaTriThuocTinh'
  },

  nguoi_tao_id: {
    type: ObjectId,
    ref: 'NguoiDung'
  },

  loai_phieu: {
    type: String,
    enum: ['nhap_hang', 'tra_hang_nhap', 'tra_hang', 'kiem_kho', 'ban_hang', 'huy_hoa_don', 'rollback_ban_hang', 'dieu_chinh_ban_hang', 'xuat_huy', 'xuat_noi_bo', 'dieu_chinh', 'phan_loai'],
    required: true
  },

  ma_phieu: {
    type: String
  },

  so_luong_thay_doi: {
    type: Number,
    default: 0
  },

  ton_kho_truoc: {
    type: Number,
    default: 0
  },

  ton_kho_sau: {
    type: Number,
    default: 0
  },

  ten_quy_cach: {
    type: String
  },

  cap_ton: {
    type: String,
    enum: ['tong', 'lo', 'quy_cach']
  },

  gia_tri_thay_doi: {
    type: Number,
    default: 0
  },

  ghi_chu: {
    type: String
  },

  ngay: {
    type: Date,
    default: Date.now
  }
}, {
  collection: 'lich_su_kho',
  timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' }
});

LichSuKhoSchema.index({ kho_id: 1, hang_hoa_id: 1, ngay: -1 });
LichSuKhoSchema.index({ hang_hoa_id: 1, ngay: -1, created_at: -1 });

const CongNoNhaCungCapSchema = new Schema({
  cua_hang_id: {
    type: ObjectId,
    ref: 'CuaHang',
    required: true
  },

  nha_cung_cap_id: {
    type: ObjectId,
    ref: 'NhaCungCap',
    required: true
  },

  phieu_nhap_id: {
    type: ObjectId,
    ref: 'PhieuNhap'
  },

  nhap_vat_chua_id: {
    type: ObjectId,
    ref: 'NhapVatChua'
  },

  xuat_vat_chua_id: {
    type: ObjectId,
    ref: 'XuatVatChua'
  },

  phieu_tra_nhap_id: {
    type: ObjectId,
    ref: 'PhieuTraHangNhap'
  },

  phieu_thu_chi_id: {
    type: ObjectId,
    ref: 'PhieuThuChi'
  },

  so_tien: {
    type: Number,
    default: 0
  },

  loai: {
    type: String,
    enum: ['tang_no', 'giam_no', 'thanh_toan'],
    required: true
  },

  ghi_chu: {
    type: String
  },

  ngay: {
    type: Date,
    default: Date.now
  },
}, {
  collection: 'cong_no_nha_cung_cap',
  timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' }
});

CongNoNhaCungCapSchema.index({
  nha_cung_cap_id: 1,
  ngay: -1
});
const LoHangSchema = new Schema({
  cua_hang_id: {
    type: ObjectId,
    ref: 'CuaHang',
    required: true
  },

  kho_id: {
    type: ObjectId,
    ref: 'Kho',
    required: true
  },

  hang_hoa_id: {
    type: ObjectId,
    ref: 'HangHoa',
    required: true
  },

  nha_cung_cap_id: {
    type: ObjectId,
    ref: 'NhaCungCap'
  },

  phieu_nhap_id: {
    type: ObjectId,
    ref: 'PhieuNhap'
  },

  ct_phieu_nhap_id: {
    type: ObjectId,
    ref: 'CtPhieuNhap'
  },
  gia_tri_thuoc_tinh_id: {
    type: ObjectId,
    ref: 'GiaTriThuocTinh'
  },

  ma_lo: {
    type: String,
    unique: true,
    sparse: true
  },

  ten_lo: {
    type: String
  },

  ngay_nhap: {
    type: Date,
    default: Date.now
  },

  han_su_dung: {
    type: Date
  },

  so_luong_ban_dau: {
    type: Number,
    default: 0
  },

  so_luong_con_lai: {
    type: Number,
    default: 0
  },

  don_gia_nhap: {
    type: Number,
    default: 0
  },

  gia_von: {
    type: Number,
    default: 0
  },

  trang_thai: {
    type: String,
    enum: ['active', 'het_hang', 'huy'],
    default: 'active'
  },

  trang_thai_du_lieu: {
    type: String,
    enum: ['active', 'inactive'],
    default: 'active',
    index: true
  },

  ghi_chu: {
    type: String
  }
}, {
  collection: 'lo_hang',
  timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' }
});
LoHangSchema.index({
  kho_id: 1,
  hang_hoa_id: 1,
  ngay_nhap: -1
});
const TonKhoLoSchema = new Schema({
  cua_hang_id: {
    type: ObjectId,
    ref: 'CuaHang',
    required: true
  },

  kho_id: {
    type: ObjectId,
    ref: 'Kho',
    required: true
  },

  hang_hoa_id: {
    type: ObjectId,
    ref: 'HangHoa',
    required: true
  },

  lo_hang_id: {
    type: ObjectId,
    ref: 'LoHang',
    required: true
  },
  gia_tri_thuoc_tinh_id: {
    type: ObjectId,
    ref: 'GiaTriThuocTinh'
  },

  so_luong: {
    type: Number,
    default: 0
  },

  gia_von: {
    type: Number,
    default: 0
  }
}, {
  collection: 'ton_kho_lo',
  timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' }
});

TonKhoLoSchema.index(
  { kho_id: 1, hang_hoa_id: 1, lo_hang_id: 1, gia_tri_thuoc_tinh_id: 1 },
  { unique: true }
);

const TonKhoLoQuyCachSchema = new Schema({
  cua_hang_id: {
    type: ObjectId,
    ref: 'CuaHang',
    required: true
  },
  kho_id: {
    type: ObjectId,
    ref: 'Kho',
    required: true
  },
  hang_hoa_id: {
    type: ObjectId,
    ref: 'HangHoa',
    required: true
  },
  lo_hang_id: {
    type: ObjectId,
    ref: 'LoHang',
    default: null
  },
  gia_tri_thuoc_tinh_id: { type: ObjectId, ref: 'GiaTriThuocTinh', default: null },
  ten_quy_cach: {
    type: String,
    required: true,
    trim: true
  },
  ten_thuoc_tinh: {
    type: String,
    trim: true
  },
  so_luong: {
    type: Number,
    default: 0
  },
  gia_von: {
    type: Number,
    default: 0
  },
  don_gia_nhap: {
    type: Number,
    default: 0
  },
  thanh_tien: {
    type: Number,
    default: 0
  }
}, {
  collection: 'ton_kho_lo_quy_cach',
  timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' }
});

TonKhoLoQuyCachSchema.index(
  { kho_id: 1, hang_hoa_id: 1, lo_hang_id: 1, ten_quy_cach: 1 },
  { unique: true }
);

// A classification is an append-only audit event. Stock remains in the existing
// TonKhoLoQuyCach collection; purchase and sales documents are never rewritten.
const LichSuPhanLoaiChiTietSchema = new Schema({
  ten_quy_cach: { type: String, required: true, trim: true },
  gia_tri_thuoc_tinh_id: { type: ObjectId, ref: 'GiaTriThuocTinh', default: null },
  so_luong_truoc: { type: Number, required: true },
  so_luong_thay_doi: { type: Number, required: true },
  so_luong_sau: { type: Number, required: true },
  gia_von: { type: Number, required: true, min: 0 },
  gia_von_truoc: { type: Number, min: 0 },
  gia_von_sau: { type: Number, min: 0 },
  loai_dong: { type: String, enum: ['nguon', 'dich'], required: true }
}, { _id: false });
const LichSuPhanLoaiSchema = new Schema({
  cua_hang_id: { type: ObjectId, ref: 'CuaHang', required: true },
  ma_phan_loai: { type: String, trim: true, match: /^PL\d{5,}$/ },
  kho_id: { type: ObjectId, ref: 'Kho', required: true },
  hang_hoa_id: { type: ObjectId, ref: 'HangHoa', required: true },
  lo_hang_id: { type: ObjectId, ref: 'LoHang', default: null },
  nguon_thao_tac: { type: String, enum: ['phieu_nhap', 'ton_kho'], required: true },
  phieu_nhap_id: { type: ObjectId, ref: 'PhieuNhap', default: null },
  ct_phieu_nhap_id: { type: ObjectId, ref: 'CtPhieuNhap', default: null },
  chi_tiet: { type: [LichSuPhanLoaiChiTietSchema], required: true },
  tong_so_luong_chuyen: { type: Number, required: true, min: 0 },
  nguoi_thuc_hien_id: { type: ObjectId, ref: 'NguoiDung', required: true },
  ngay_thuc_hien: { type: Date, default: Date.now },
  ghi_chu: { type: String, trim: true, maxlength: 2000 },
  request_key: { type: String, required: true, trim: true, maxlength: 120 },
  request_digest: { type: String, required: true }
}, { collection: 'lich_su_phan_loai', timestamps: { createdAt: 'created_at', updatedAt: false } });
LichSuPhanLoaiSchema.index({ cua_hang_id: 1, request_key: 1 }, { unique: true, name: 'uq_phan_loai_store_request' });
LichSuPhanLoaiSchema.index({ cua_hang_id: 1, ma_phan_loai: 1 }, {
  unique: true, name: 'uq_phan_loai_store_code', partialFilterExpression: { ma_phan_loai: { $type: 'string' } }
});
LichSuPhanLoaiSchema.index({ cua_hang_id: 1, kho_id: 1, hang_hoa_id: 1, lo_hang_id: 1, ngay_thuc_hien: -1 });
LichSuPhanLoaiSchema.index({ cua_hang_id: 1, hang_hoa_id: 1, ngay_thuc_hien: -1 });

// DON_HANG
// Delivery information is owned by the order/invoice, without a separate voucher.
const GiaoHangInfoSchema = new Schema({
  doi_tac_giao_hang_id: { type: ObjectId, ref: 'DoiTacGiaoHang', default: null },
  dia_chi_khach_hang_id: { type: ObjectId, ref: 'DiaChiKhachHang', default: null },
  ten_nguoi_nhan: String,
  sdt_nguoi_nhan: String,
  dia_chi_nhan: String,
  phi_giao_hang: { type: Number, min: 0, default: 0 },
  don_gia_van_chuyen_ap_dung: { type: Number, min: 0, default: 0 },
  so_luong_tinh_phi: { type: Number, min: 0, default: 1 },
  thanh_tien_van_chuyen: { type: Number, min: 0, default: 0 },
  nguoi_tra_phi_giao_hang: { type: String, enum: ['khach', 'cua_hang'], default: 'khach' },
  cod_enabled: { type: Boolean, default: false },
  cod_amount: { type: Number, min: 0, default: 0 },
  trang_thai_cod: { type: String, enum: ['khong_cod', 'chua_thu', 'da_thu', 'da_doi_soat'], default: 'khong_cod' },
  chuyen_xe_id: { type: ObjectId, ref: 'ChuyenXe', default: null },
  thu_tu_giao: { type: Number, default: null },
  trang_thai: { type: String, enum: ['draft', 'shipping', 'completed', 'cancelled'], default: 'draft' },
  ghi_chu: String
}, { _id: false });

const DonHangSchema = new Schema({
  giao_hang: { type: GiaoHangInfoSchema, default: undefined },
  vat_chua_request_key: { type: String, trim: true, maxlength: 120 },
  vat_chua_config: { type: Schema.Types.Mixed, default: undefined },
  ma_don_hang: { type: String, unique: true },
  bang_gia_id: { type: ObjectId, ref: 'BangGia' },
  ngay_dat: { type: Date, default: Date.now },
  ngay_tao: { type: Date, default: Date.now },
  tong_tien: { type: Number, default: 0 },
  tong_tien_hang: { type: Number },
  giam_gia: { type: Number, default: 0 },
  kieu_giam_gia: { type: String, enum: ['vnd', 'phan_tram'], default: 'vnd' },
  tong_thanh_toan: { type: Number },
  khach_can_tra: { type: Number, default: 0 },
  khach_thanh_toan: { type: Number, default: 0 },
  tien_thua_tra_khach: { type: Number, default: 0 },
  cod_enabled: { type: Boolean, default: false },
  cod_amount: { type: Number, default: 0 },
  trang_thai: { type: String },
  trang_thai_du_lieu: { type: String, enum: ['active', 'inactive'], default: 'active' },
  trang_thai_giao_hang: { type: String, enum: ['chua_giao', 'giao_mot_phan', 'giao_thieu', 'giao_du'], default: 'chua_giao' },
  ngay_giao_thuc_te: { type: Date },
  is_merged_order: {
    type: Boolean,
    default: false
  },
  merged_to_don_hang_id: {
    type: ObjectId,
    ref: 'DonHang',
    default: null
  },
  merged_to_ma_don_hang: {
    type: String,
    default: ''
  },
  merged_from_don_hang_ids: [{
    type: ObjectId,
    ref: 'DonHang'
  }],
  merged_from_ma_don_hangs: [{
    type: String
  }],
  merged_at: {
    type: Date
  },
  merged_by: {
    type: ObjectId,
    ref: 'NguoiDung'
  },
  merge_note: {
    type: String
  },
  ghi_chu: { type: String },
  cua_hang_id: { type: ObjectId, ref: 'CuaHang' },
  chi_nhanh_id: { type: ObjectId, ref: 'ChiNhanh' },
  kho_id: { type: ObjectId, ref: 'Kho' },
  khach_hang_id: { type: ObjectId, ref: 'KhachHang' },
  nguoi_tao_id: { type: ObjectId, ref: 'NguoiDung' },
}, { collection: "don_hang", timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' } });

// CT_DON_HANG
const CTDonHangSchema = new Schema({
  don_hang_id: { type: ObjectId, ref: 'DonHang' },
  hang_hoa_id: { type: ObjectId, ref: 'HangHoa' },
  gia_tri_thuoc_tinh_id: {
    type: ObjectId,
    ref: 'GiaTriThuocTinh',
    default: null
  },
  ten_quy_cach: {
    type: String,
    default: '',
    trim: true
  },
  ten_thuoc_tinh: {
    type: String,
    default: '',
    trim: true
  },
  don_vi_tinh_id: {
    type: ObjectId,
    ref: 'DonViTinh',
    default: null
  },
  so_luong: { type: Number },
  so_luong_dat: { type: Number, default: 0 },
  so_luong_xac_nhan: { type: Number, default: 0 },
  so_luong_da_giao: { type: Number, default: 0 },
  so_luong_con_thieu: { type: Number, default: 0 },
  trang_thai_giao: { type: String, enum: ['chua_giao', 'giao_thieu', 'giao_du'], default: 'chua_giao' },
  lo_hang_id: {
    type: ObjectId,
    ref: 'LoHang',
    default: null
  },
  don_gia_ban: { type: Number },
  ma_hang_snapshot: {
    type: String
  },
  ten_hang_snapshot: {
    type: String
  },
  don_vi_tinh_snapshot: {
    type: String
  },
  gia_goc: {
    type: Number,
    default: 0
  },
  chiet_khau: { type: Number },
  kieu_chiet_khau: { type: String, enum: ['vnd', 'phan_tram'], default: 'vnd' },
  thanh_tien: { type: Number },
  ghi_chu: {
    type: String
  }
}, { collection: "ct_don_hang" });
CTDonHangSchema.index({
  don_hang_id: 1,
  hang_hoa_id: 1,
  gia_tri_thuoc_tinh_id: 1,
  ten_quy_cach: 1
});

// HOA_DON_BAN_HANG
const HoaDonBanHangSchema = new Schema({
  giao_hang: { type: GiaoHangInfoSchema, default: undefined },
  // Optional request identity for one confirmed container delivery event.
  vat_chua_event_key: { type: String, trim: true, maxlength: 120 },
  ma_hoa_don: { type: String, unique: true },
  ngay_ban: { type: Date, default: Date.now },
  tong_tien: { type: Number },
  giam_gia: { type: Number, default: 0 },
  thanh_toan: { type: Number },
  phuong_thuc_tt: { type: String },
  trang_thai: { type: String },
  trang_thai_du_lieu: { type: String, enum: ['active', 'inactive'], default: 'active' },
  ghi_chu: { type: String },
  cua_hang_id: { type: ObjectId, ref: 'CuaHang' },
  chi_nhanh_id: { type: ObjectId, ref: 'ChiNhanh' },
  kho_id: { type: ObjectId, ref: 'Kho' },
  don_hang_id: { type: ObjectId, ref: 'DonHang' },
  khach_hang_id: { type: ObjectId, ref: 'KhachHang' },
  nguoi_ban_id: { type: ObjectId, ref: 'NguoiDung' },
  da_tru_ton_kho: { type: Boolean, default: false },
  is_merged_invoice: { type: Boolean, default: false },
  merged_to_hoa_don_id: { type: ObjectId, ref: 'HoaDonBanHang', default: null },
  merged_to_ma_hoa_don: { type: String, default: '' },
  merged_from_hoa_don_ids: [{
    type: ObjectId,
    ref: 'HoaDonBanHang'
  }],
  merged_from_ma_hoa_dons: [{
    type: String
  }],
  merged_at: { type: Date, default: null },
  merged_by: { type: ObjectId, ref: 'NguoiDung', default: null },
  merge_note: { type: String, default: '' },
}, { collection: "hoa_don_ban_hang", timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' } });
// Một đơn có thể có nhiều hóa đơn (mỗi lần xác nhận giao). Chạy scripts/migrate-hoa-don-don-hang-index.js nếu DB còn unique cũ.
HoaDonBanHangSchema.index({ don_hang_id: 1 });

const LotAllocationSchema = new Schema({
  lo_hang_id: { type: ObjectId, ref: 'LoHang' },
  ma_lo: { type: String, trim: true },
  ten_lo: { type: String, trim: true },
  han_su_dung: { type: Date },
  so_luong: { type: Number, default: 0 }
}, { _id: false });

// CT_HOA_DON_BAN_HANG
const CTHoaDonBanHangSchema = new Schema({
  hoa_don_id: { type: ObjectId, ref: 'HoaDonBanHang' },
  ct_don_hang_id: {
    type: ObjectId,
    ref: 'CTDonHang',
    default: null
  },
  hang_hoa_id: { type: ObjectId, ref: 'HangHoa' },
  lo_hang_id: { type: ObjectId, ref: 'LoHang', default: null },
  lot_allocations: {
    type: [LotAllocationSchema],
    default: []
  },
  gia_tri_thuoc_tinh_id: {
    type: ObjectId,
    ref: 'GiaTriThuocTinh',
    default: null
  },
  ten_quy_cach: {
    type: String,
    default: '',
    trim: true
  },
  ten_thuoc_tinh: {
    type: String,
    default: '',
    trim: true
  },
  don_vi_tinh_id: {
    type: ObjectId,
    ref: 'DonViTinh',
    default: null
  },
  ma_hang_snapshot: {
    type: String
  },
  ten_hang_snapshot: {
    type: String
  },
  don_vi_tinh_snapshot: {
    type: String
  },
  so_luong: { type: Number },
  don_gia: { type: Number },
  chiet_khau: { type: Number },
  thanh_tien: { type: Number },
  ghi_chu: {
    type: String
  }
}, { collection: "ct_hoa_don_ban_hang" });
CTHoaDonBanHangSchema.index({ hoa_don_id: 1, ct_don_hang_id: 1 });

// Archived delivery vouchers: retained only to read historical references.
const VanDonSchema = new Schema({
  ma_van_don: { type: String, unique: true },
  don_hang_id: { type: ObjectId, ref: 'DonHang' },
  hoa_don_id: { type: ObjectId, ref: 'HoaDonBanHang' },
  phieu_tra_hang_id: {
    type: ObjectId,
    ref: 'PhieuTraHang',
    default: null
  },
  loai_van_don: {
    type: String,
    enum: ['giao_hang', 'lay_hang_tra', 'doi_hang'],
    default: 'giao_hang'
  },
  doi_tac_giao_hang_id: { type: ObjectId, ref: 'DoiTacGiaoHang' },
  cua_hang_id: { type: ObjectId, ref: 'CuaHang' },
  khach_hang_id: { type: ObjectId, ref: 'KhachHang' },
  dia_chi_khach_hang_id: { type: ObjectId, ref: 'DiaChiKhachHang' },
  ten_nguoi_nhan: { type: String },
  sdt_nguoi_nhan: { type: String },
  dia_chi_nhan: { type: String },
  phi_giao_hang: { type: Number, default: 0 },
  don_gia_van_chuyen_ap_dung: { type: Number, default: 0 },
  so_luong_tinh_phi: { type: Number, default: 1 },
  thanh_tien_van_chuyen: { type: Number, default: 0 },
  nguoi_tra_phi_giao_hang: { type: String, enum: ['khach', 'cua_hang'], default: 'khach' },
  cod_enabled: { type: Boolean, default: false },
  cod_amount: { type: Number, default: 0 },
  trang_thai_cod: { type: String, enum: ['khong_cod', 'chua_thu', 'da_thu', 'da_doi_soat'], default: 'khong_cod' },
  chuyen_xe_id: {
    type: ObjectId,
    ref: 'ChuyenXe',
    default: null
  },
  thu_tu_giao: {
    type: Number,
    default: null
  },
  trang_thai: { type: String, enum: ['draft', 'shipping', 'completed', 'cancelled'], default: 'draft' },
  ghi_chu: { type: String }
}, { collection: "van_don", autoCreate: false, autoIndex: false, timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' } });
VanDonSchema.index(
  { don_hang_id: 1 }
);
VanDonSchema.index(
  { doi_tac_giao_hang_id: 1, trang_thai: 1 }
);
VanDonSchema.index(
  { chuyen_xe_id: 1, thu_tu_giao: 1 }
);

// CHUYEN_XE — chuyến giao của nhà xe (gom nhiều hóa đơn)
const ChuyenXeSchema = new Schema({
  ma_chuyen: {
    type: String,
    unique: true,
    sparse: true
  },
  cua_hang_id: {
    type: ObjectId,
    ref: 'CuaHang',
    required: true,
    index: true
  },
  doi_tac_giao_hang_id: {
    type: ObjectId,
    ref: 'DoiTacGiaoHang',
    required: true,
    index: true
  },
  xe_id: { type: ObjectId, ref: 'XeVanChuyen', default: null, index: true },
  hoa_don_ids: { type: [{ type: ObjectId, ref: 'HoaDonBanHang' }], default: [] },
  ngay_gio_xuat_phat: {
    type: Date,
    default: null
  },
  ngay_gio_du_kien_ve: {
    type: Date,
    default: null
  },
  ngay_gio_ket_thuc: {
    type: Date,
    default: null
  },
  tai_xe_ten: {
    type: String,
    default: ''
  },
  tai_xe_sdt: {
    type: String,
    default: ''
  },
  bien_so_xe: {
    type: String,
    default: ''
  },
  tuyen: {
    type: String,
    default: ''
  },
  trang_thai: {
    type: String,
    enum: ['draft', 'dang_giao', 'hoan_thanh', 'huy'],
    default: 'draft',
    index: true
  },
  trang_thai_du_lieu: {
    type: String,
    enum: ['active', 'inactive'],
    default: 'active',
    index: true
  },
  ghi_chu: {
    type: String,
    default: ''
  }
}, {
  collection: 'chuyen_xe',
  timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' }
});
ChuyenXeSchema.index(
  { doi_tac_giao_hang_id: 1, trang_thai: 1, ngay_gio_xuat_phat: -1 }
);
ChuyenXeSchema.index(
  { cua_hang_id: 1, trang_thai: 1, ngay_gio_xuat_phat: -1 }
);
ChuyenXeSchema.index(
  { cua_hang_id: 1, trang_thai_du_lieu: 1, ngay_gio_xuat_phat: -1 }
);

ChuyenXeSchema.index({ cua_hang_id: 1, hoa_don_ids: 1 });

const GopDonHangSchema = new Schema({
  ma_gop_don: {
    type: String,
    unique: true
  },
  cua_hang_id: {
    type: ObjectId,
    ref: 'CuaHang',
    required: true,
    index: true
  },
  don_nhan_id: {
    type: ObjectId,
    ref: 'DonHang',
    required: true,
    index: true
  },
  ma_don_nhan: {
    type: String
  },
  khach_hang_id: {
    type: ObjectId,
    ref: 'KhachHang',
    index: true
  },
  sdt_khach_hang: {
    type: String
  },
  don_nguon_ids: [{
    type: ObjectId,
    ref: 'DonHang'
  }],
  ma_don_nguon: [{
    type: String
  }],
  tong_tien_hang_truoc_gop: {
    type: Number,
    default: 0
  },
  tong_khach_da_tra_truoc_gop: {
    type: Number,
    default: 0
  },
  tong_tien_hang_sau_gop: {
    type: Number,
    default: 0
  },
  tong_khach_da_tra_sau_gop: {
    type: Number,
    default: 0
  },
  so_luong_don_gop: {
    type: Number,
    default: 0
  },
  ghi_chu: {
    type: String
  },
  trang_thai: {
    type: String,
    enum: ['active', 'cancelled'],
    default: 'active',
    index: true
  },
  nguoi_tao_id: {
    type: ObjectId,
    ref: 'NguoiDung'
  },
  ngay_gop: {
    type: Date,
    default: Date.now
  },
  nguoi_huy_id: {
    type: ObjectId,
    ref: 'NguoiDung'
  },
  ngay_huy: {
    type: Date
  },
  ly_do_huy: {
    type: String
  }
}, {
  collection: 'gop_don_hang',
  timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' }
});
GopDonHangSchema.index({ cua_hang_id: 1, ma_gop_don: 1 }, { unique: true });
GopDonHangSchema.index({ cua_hang_id: 1, khach_hang_id: 1, ngay_gop: -1 });
GopDonHangSchema.index({ don_nhan_id: 1 });
GopDonHangSchema.index({ don_nguon_ids: 1 });

const GopHoaDonSchema = new Schema({
  ma_gop_hoa_don: {
    type: String,
    unique: true
  },
  cua_hang_id: {
    type: ObjectId,
    ref: 'CuaHang',
    required: true,
    index: true
  },
  hoa_don_nhan_id: {
    type: ObjectId,
    ref: 'HoaDonBanHang',
    required: true,
    index: true
  },
  ma_hoa_don_nhan: {
    type: String
  },
  khach_hang_id: {
    type: ObjectId,
    ref: 'KhachHang',
    index: true
  },
  sdt_khach_hang: {
    type: String
  },
  hoa_don_nguon_ids: [{
    type: ObjectId,
    ref: 'HoaDonBanHang'
  }],
  ma_hoa_don_nguon: [{
    type: String
  }],
  tong_tien_hang_truoc_gop: {
    type: Number,
    default: 0
  },
  tong_khach_da_tra_truoc_gop: {
    type: Number,
    default: 0
  },
  tong_tien_hang_sau_gop: {
    type: Number,
    default: 0
  },
  tong_khach_da_tra_sau_gop: {
    type: Number,
    default: 0
  },
  so_luong_hoa_don_gop: {
    type: Number,
    default: 0
  },
  ghi_chu: {
    type: String
  },
  trang_thai: {
    type: String,
    enum: ['active', 'cancelled'],
    default: 'active',
    index: true
  },
  nguoi_tao_id: {
    type: ObjectId,
    ref: 'NguoiDung'
  },
  ngay_gop: {
    type: Date,
    default: Date.now
  }
}, {
  collection: 'gop_hoa_don',
  timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' }
});
GopHoaDonSchema.index({ cua_hang_id: 1, ma_gop_hoa_don: 1 }, { unique: true });
GopHoaDonSchema.index({ cua_hang_id: 1, khach_hang_id: 1, ngay_gop: -1 });
GopHoaDonSchema.index({ hoa_don_nhan_id: 1 });
GopHoaDonSchema.index({ hoa_don_nguon_ids: 1 });

// PHIEU_TRA_HANG
const PhieuTraHangSchema = new Schema({
  nguoi_huy_id: { type: ObjectId, ref: 'NguoiDung' },
  ngay_huy: Date,
  ly_do_huy: String,
  vat_chua_request_key: { type: String, trim: true, maxlength: 120 },
  vat_chua_config: { type: Schema.Types.Mixed, default: undefined },
  ma_phieu_tra: { type: String, unique: true },
  ngay_tra: { type: Date, default: Date.now },
  tong_tien_tra: { type: Number },
  tong_tien_hang_tra: { type: Number, default: 0 },
  tong_tien_hang_doi: { type: Number, default: 0 },
  chenh_lech: { type: Number, default: 0 },
  giam_gia: { type: Number, default: 0 },
  kieu_giam_gia: { type: String, enum: ['vnd'], default: 'vnd' },
  phi_tra_hang: { type: Number, default: 0 },
  khach_can_tra_them: { type: Number, default: 0 },
  can_tra_khach: { type: Number, default: 0 },
  // Phiếu cũ không lưu tách phần thực hoàn và phần cấn nợ.
  gia_tri_can_tru_cong_no: { type: Number, min: 0 },
  no_hoa_don_truoc: { type: Number, min: 0 },
  no_hoa_don_sau: { type: Number, min: 0 },
  hoan_tam_ung: { type: Number, min: 0 },
  tien_mat_hoan: { type: Number, min: 0 },
  chuyen_khoan_hoan: { type: Number, min: 0 },
  thuc_hoan: { type: Number, min: 0 },
  ly_do: { type: String },
  trang_thai: { type: String },
  trang_thai_du_lieu: { type: String, enum: ['active', 'inactive'], default: 'active' },
  ghi_chu: { type: String },
  hinh_thuc_nhan_hang_tra: {
    type: String,
    enum: ['tai_quay', 'lay_tai_nha', 'khach_gui_ve'],
    default: 'tai_quay'
  },
  van_don_id: {
    type: ObjectId,
    ref: 'VanDon',
    default: null
  },
  doi_tac_giao_hang_id: {
    type: ObjectId,
    ref: 'DoiTacGiaoHang',
    default: null
  },
  dia_chi_lay_hang: {
    type: String,
    default: ''
  },
  ten_nguoi_gui_tra: {
    type: String,
    default: ''
  },
  sdt_nguoi_gui_tra: {
    type: String,
    default: ''
  },
  phi_lay_hang_tra: {
    type: Number,
    default: 0
  },
  nguoi_tra_phi_lay_hang: {
    type: String,
    enum: ['khach', 'cua_hang'],
    default: 'cua_hang'
  },
  ma_van_don_tra_hang: {
    type: String,
    default: ''
  },
  ghi_chu_van_chuyen_tra: {
    type: String,
    default: ''
  },
  cua_hang_id: { type: ObjectId, ref: 'CuaHang' },
  chi_nhanh_id: { type: ObjectId, ref: 'ChiNhanh' },
  kho_id: { type: ObjectId, ref: 'Kho' },
  hoa_don_id: { type: ObjectId, ref: 'HoaDonBanHang' },
  khach_hang_id: { type: ObjectId, ref: 'KhachHang' },
  nguoi_tao_id: { type: ObjectId, ref: 'NguoiDung' },
}, { collection: "phieu_tra_hang", timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' } });

// CT_PHIEU_TRA_HANG
const CTPhieuTraHangSchema = new Schema({
  phieu_tra_hang_id: { type: ObjectId, ref: 'PhieuTraHang' },
  ct_hoa_don_id: {
    type: ObjectId,
    ref: 'CTHoaDonBanHang',
    default: null
  },
  hang_hoa_id: { type: ObjectId, ref: 'HangHoa' },
  lo_hang_id: { type: ObjectId, ref: 'LoHang' },
  gia_tri_thuoc_tinh_id: {
    type: ObjectId,
    ref: 'GiaTriThuocTinh',
    default: null
  },
  ten_quy_cach: {
    type: String,
    default: '',
    trim: true
  },
  ten_thuoc_tinh: {
    type: String,
    default: '',
    trim: true
  },
  don_vi_tinh_id: {
    type: ObjectId,
    ref: 'DonViTinh',
    default: null
  },
  ma_hang_snapshot: {
    type: String
  },
  ten_hang_snapshot: {
    type: String
  },
  don_vi_tinh_snapshot: {
    type: String
  },
  loai_dong: { type: String, enum: ['hang_tra', 'hang_doi'], default: 'hang_tra' },
  so_luong: { type: Number },
  don_gia: { type: Number },
  thanh_tien: { type: Number },
  ghi_chu: {
    type: String
  },
}, { collection: "ct_phieu_tra_hang" });
CTPhieuTraHangSchema.index({ phieu_tra_hang_id: 1, ct_hoa_don_id: 1 });

// PHIEU_KIEM_KHO
const PhieuKiemKhoSchema = new Schema({
  ma_kiem_kho: { type: String, unique: true },
  ngay_kiem: { type: Date, default: Date.now },
  tong_so_luong_thuc_te: { type: Number },
  tong_so_luong_lech: { type: Number },
  tong_gia_tri_lech: { type: Number, default: 0 },
  trang_thai: { type: String, enum: ['pending', 'completed', 'cancelled'], default: 'completed' },
  ghi_chu: { type: String },
  cua_hang_id: { type: ObjectId, ref: 'CuaHang' },
  chi_nhanh_id: { type: ObjectId, ref: 'ChiNhanh' },
  kho_id: { type: ObjectId, ref: 'Kho' },
  nguoi_tao_id: { type: ObjectId, ref: 'NguoiDung' },
  trang_thai_du_lieu: { type: String, enum: ['active', 'inactive'], default: 'active', index: true },
  stock_rollback_at: { type: Date, default: null }
}, { collection: "phieu_kiem_kho", timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' } });

// CT_PHIEU_KIEM_KHO
const CTPhieuKiemKhoSchema = new Schema({
  phieu_kiem_kho_id: { type: ObjectId, ref: 'PhieuKiemKho' },
  hang_hoa_id: { type: ObjectId, ref: 'HangHoa' },
  lo_hang_id: { type: ObjectId, ref: 'LoHang' },
  ton_kho_he_thong: { type: Number },
  so_luong_thuc_te: { type: Number },
  so_luong_lech: { type: Number },
  gia_tri_lech: { type: Number },
  ten_quy_cach: { type: String },
  nguyen_nhan_lech: { type: String }
}, { collection: "ct_phieu_kiem_kho" });

const SoQuySchema = new Schema({
  ten_so_quy: {
    type: String,
    required: true,
    trim: true
  },
  loai_so_quy: {
    type: String,
    enum: ['tien_mat', 'chuyen_khoan'],
    default: 'tien_mat',
    required: true,
    index: true
  },
  mac_dinh: {
    type: Boolean,
    default: false,
    index: true
  },
  thong_tin_ngan_hang: {
    ten_ngan_hang: {
      type: String,
      trim: true
    },
    so_tai_khoan: {
      type: String,
      trim: true
    },
    chu_tai_khoan: {
      type: String,
      trim: true
    },
    chi_nhanh_ngan_hang: {
      type: String,
      trim: true
    }
  },
  anh_so_quy: {
    url: {
      type: String,
      trim: true
    },
    public_id: {
      type: String,
      trim: true
    }
  },
  trang_thai: {
    type: String,
    enum: ['active', 'inactive'],
    default: 'active',
    index: true
  },
}, { collection: "so_quy", timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' } });
SoQuySchema.index(
  {
    loai_so_quy: 1,
    ten_so_quy: 1
  },
  {
    unique: true,
    name: 'uq_so_quy_type_name'
  }
);
SoQuySchema.index(
  {
    'thong_tin_ngan_hang.so_tai_khoan': 1
  },
  {
    unique: true,
    name: 'uq_so_quy_bank_account',
    partialFilterExpression: {
      loai_so_quy: 'chuyen_khoan',
      'thong_tin_ngan_hang.so_tai_khoan': {
        $type: 'string'
      }
    }
  }
);
SoQuySchema.index(
  {
    loai_so_quy: 1,
    mac_dinh: 1
  },
  {
    unique: true,
    name: 'uq_so_quy_default_per_type',
    partialFilterExpression: {
      mac_dinh: true
    }
  }
);
SoQuySchema.index(
  {
    loai_so_quy: 1,
    trang_thai: 1,
    mac_dinh: -1
  },
  {
    name: 'idx_so_quy_list'
  }
);

// PHIEU_THU_CHI
const PhieuThuChiSchema = new Schema({
  ma_phieu: { type: String, unique: true },
  request_key: { type: String, trim: true, maxlength: 120 },
  ngay_lap: { type: Date, default: Date.now },
  loai_phieu: { type: String, enum: ['thu', 'chi'] },
  loai_thu_chi: { type: String },
  gia_tri: { type: Number },
  doi_tuong: { type: String },
  ghi_chu: { type: String },
  trang_thai: { type: String, default: 'paid' },
  hach_toan: { type: Boolean, default: true },
  cua_hang_id: { type: ObjectId, ref: 'CuaHang' },
  chi_nhanh_id: { type: ObjectId, ref: 'ChiNhanh' },
  so_quy_id: { type: ObjectId, ref: 'SoQuy' },
  nguoi_tao_id: { type: ObjectId, ref: 'NguoiDung' },
  khach_hang_id: { type: ObjectId, ref: 'KhachHang' },
  nha_cung_cap_id: { type: ObjectId, ref: 'NhaCungCap' },
  nhan_vien_id: { type: ObjectId, ref: 'NhanVien' },
  bang_luong_id: { type: ObjectId, ref: 'BangLuong' },
  doi_tac_giao_hang_id: { type: ObjectId, ref: 'DoiTacGiaoHang' },
  don_hang_id: { type: ObjectId, ref: 'DonHang' },
  hoa_don_id: { type: ObjectId, ref: 'HoaDonBanHang' },
  phieu_nhap_id: { type: ObjectId, ref: 'PhieuNhap' },
  nhap_vat_chua_id: { type: ObjectId, ref: 'NhapVatChua' },
  phieu_nhap_tong_hop_id: { type: ObjectId, ref: 'PhieuNhapTongHop' },
  phieu_tra_tong_hop_id: { type: ObjectId, ref: 'PhieuTraHangTongHop', default: null, index: true },
  xuat_vat_chua_id: { type: ObjectId, ref: 'XuatVatChua' },
  phieu_tra_hang_nhap_id: { type: ObjectId, ref: 'PhieuTraHangNhap' },
  phieu_tra_hang_id: { type: ObjectId, ref: 'PhieuTraHang' },
  van_don_id: { type: ObjectId, ref: 'VanDon' },
  ma_chung_tu_goc: { type: String },
  chung_tu_khac: { type: String },
  allocation_type: { type: String },
  overpayment_amount: { type: Number, default: 0 },
  allocations: [{
    phieu_nhap_id: { type: ObjectId, ref: 'PhieuNhap' },
    phieu_tra_hang_nhap_id: { type: ObjectId, ref: 'PhieuTraHangNhap' },
    ma_phieu_tra_nhap: { type: String },
    nhap_vat_chua_id: { type: ObjectId, ref: 'NhapVatChua' },
    hoa_don_id: { type: ObjectId, ref: 'HoaDonBanHang' },
    ma_phieu_nhap: { type: String },
    ma_nhap_vat_chua: { type: String },
    ma_hoa_don: { type: String },
    so_tien: { type: Number, default: 0 },
    con_no_truoc: { type: Number, default: 0 },
    con_no_sau: { type: Number, default: 0 },
    legacy_paid_baseline: { type: Number, min: 0, default: 0 }
  }],
  nhom_doi_tuong: {
    type: String,
    enum: ['khach_hang', 'nha_cung_cap', 'doi_tac_giao_hang', 'nhan_vien', 'khac'],
    default: 'khac'
  },
  phuong_thuc_thanh_toan: {
    type: String,
    enum: ['tien_mat', 'chuyen_khoan', 'vi_dien_tu', 'khac'],
    default: 'tien_mat'
  },
  chi_tiet_thanh_toan: {
    tien_mat: { type: Number, default: 0, min: 0 },
    so_quy_tien_mat_id: { type: ObjectId, ref: 'SoQuy', default: null },
    chuyen_khoan: { type: Number, default: 0, min: 0 },
    so_quy_chuyen_khoan_id: { type: ObjectId, ref: 'SoQuy', default: null },
    tien_tra_khach: { type: Number, default: 0, min: 0 }
  },
  trang_thai_du_lieu: {
    type: String,
    enum: ['active', 'inactive'],
    default: 'active',
    index: true
  },
  nguoi_huy_id: { type: ObjectId, ref: 'NguoiDung' },
  ngay_huy: { type: Date },
  ly_do_huy: { type: String },
}, { collection: "phieu_thu_chi", timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' } });

PhieuThuChiSchema.index(
  {
    cua_hang_id: 1,
    'chi_tiet_thanh_toan.so_quy_tien_mat_id': 1,
    ngay_lap: -1
  },
  {
    name: 'idx_phieu_thu_chi_cash_book'
  }
);
PhieuThuChiSchema.index(
  {
    cua_hang_id: 1,
    'chi_tiet_thanh_toan.so_quy_chuyen_khoan_id': 1,
    ngay_lap: -1
  },
  {
    name: 'idx_phieu_thu_chi_bank_book'
  }
);
PhieuThuChiSchema.index({
  cua_hang_id: 1,
  trang_thai_du_lieu: 1,
  ngay_lap: -1
});

// CONG_NO_KHACH_HANG
const CongNoKhachHangSchema = new Schema({
  khach_hang_id: { type: ObjectId, ref: 'KhachHang' },
  don_hang_id: { type: ObjectId, ref: 'DonHang' },
  hoa_don_id: { type: ObjectId, ref: 'HoaDonBanHang' },
  phieu_thu_chi_id: { type: ObjectId, ref: 'PhieuThuChi' },
  phieu_tra_hang_id: { type: ObjectId, ref: 'PhieuTraHang', default: null },
  cua_hang_id: { type: ObjectId, ref: 'CuaHang', default: null },
  so_tien: { type: Number },
  loai: { type: String },
  ghi_chu: { type: String },
  ngay: { type: Date, default: Date.now },
}, { collection: "cong_no_khach_hang", timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' } });

const VatChuaNhapXuatItemSchema = new Schema({
  don_gia_giao_dich: { type: Number, min: 0, default: 0 },
  thanh_tien_giao_dich: { type: Number, min: 0, default: 0 },
  vat_chua_id: {
    type: ObjectId,
    ref: 'VatChua',
    required: true
  },
  ma_vat_chua: { type: String, trim: true },
  ten_vat_chua: { type: String, trim: true },
  so_luong: {
    type: Number,
    required: true,
    min: [1, 'so_luong must be greater than 0']
  },
  gia_von: {
    type: Number,
    default: 0,
    min: 0
  },
  thanh_tien: {
    type: Number,
    default: 0,
    min: 0
  },
  ghi_chu: { type: String }
}, { _id: true });

// PHIEU_XUAT_NOI_BO (feature supplement - not in core ref schema)
const PhieuXuatNoiBoSchema = new Schema({
  ma_xuat_noi_bo: { type: String, unique: true },
  ngay_xuat: { type: Date, default: Date.now },
  loai_xuat: { type: String },
  cua_hang_id: { type: ObjectId, ref: 'CuaHang' },
  kho_id: { type: ObjectId, ref: 'Kho' },
  nguoi_tao_id: { type: ObjectId, ref: 'NguoiDung' },
  nguoi_nhan: { type: String },
  loai_nguoi_nhan: { type: String, enum: ['nhan_vien', 'khach_hang', 'nha_cung_cap', 'khac'], default: 'khac' },
  tong_so_luong: { type: Number, default: 0 },
  tong_gia_tri: { type: Number, default: 0 },
  vat_chua_items: { type: [VatChuaNhapXuatItemSchema], default: [] },
  cong_don_vao_the: { type: Boolean, default: false },
  trang_thai: { type: String, enum: ['draft', 'completed', 'cancelled'], default: 'draft' },
  trang_thai_du_lieu: { type: String, enum: ['active', 'inactive'], default: 'active', index: true },
  ghi_chu: { type: String },
}, { collection: "phieu_xuat_noi_bo", timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' } });

const CTXuatNoiBoSchema = new Schema({
  phieu_xuat_id: { type: ObjectId, ref: 'PhieuXuatNoiBo' },
  hang_hoa_id: { type: ObjectId, ref: 'HangHoa' },
  lo_hang_id: { type: ObjectId, ref: 'LoHang' },
  ten_quy_cach: { type: String },
  so_luong: { type: Number },
  gia_von: { type: Number },
  thanh_tien: { type: Number }
}, { collection: "ct_xuat_noi_bo" });

const LoaiXuatNoiBoSchema = new Schema({
  ma_loai: { type: String, unique: true },
  ten_loai: { type: String, unique: true },
  trang_thai: {
    type: String,
    enum: ['active', 'inactive'],
    default: 'active'
  }
}, {
  collection: 'loai_xuat_noi_bo',
  timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' }
});

// PHIEU_XUAT_HUY
const PhieuXuatHuySchema = new Schema({
  ma_xuat_huy: { type: String, unique: true },
  ngay_xuat: { type: Date, default: Date.now },
  cua_hang_id: { type: ObjectId, ref: 'CuaHang' },
  chi_nhanh_id: { type: ObjectId, ref: 'ChiNhanh' },
  kho_id: { type: ObjectId, ref: 'Kho' },
  nguoi_tao_id: { type: ObjectId, ref: 'NguoiDung' },
  ly_do_huy: { type: String, required: true },
  tong_so_luong: { type: Number, default: 0 },
  tong_gia_tri: { type: Number, default: 0 },
  trang_thai: { type: String, enum: ['draft', 'completed', 'cancelled'], default: 'draft' },
  trang_thai_du_lieu: { type: String, enum: ['active', 'inactive'], default: 'active', index: true },
  ghi_chu: { type: String },
}, { collection: "phieu_xuat_huy", timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' } });

const CTXuatHuySchema = new Schema({
  phieu_xuat_huy_id: { type: ObjectId, ref: 'PhieuXuatHuy' },
  hang_hoa_id: { type: ObjectId, ref: 'HangHoa' },
  lo_hang_id: { type: ObjectId, ref: 'LoHang' },
  ten_quy_cach: { type: String },
  so_luong: { type: Number },
  gia_von: { type: Number },
  thanh_tien: { type: Number },
  ghi_chu: { type: String }
}, { collection: "ct_xuat_huy" });

// PHAN_BO_HANG
const PhanBoHangSchema = new Schema({
  ma_phan_bo: { type: String, unique: true },
  cua_hang_id: { type: ObjectId, ref: 'CuaHang' },
  chi_nhanh_id: { type: ObjectId, ref: 'ChiNhanh' },
  kho_id: { type: ObjectId, ref: 'Kho' },
  khach_hang_id: { type: ObjectId, ref: 'KhachHang' },
  don_hang_id: { type: ObjectId, ref: 'DonHang' },
  nguoi_tao_id: { type: ObjectId, ref: 'NguoiDung' },
  nguoi_phan_bo_id: { type: ObjectId, ref: 'NguoiDung' },
  tong_so_luong: { type: Number, default: 0 },
  tong_tien_hang: { type: Number, default: 0 },
  tong_thanh_tien: { type: Number, default: 0 },
  trang_thai: { type: String, enum: ['draft', 'confirmed', 'cancelled'], default: 'draft' },
  ngay_xac_nhan: { type: Date },
  ghi_chu: { type: String },
}, { collection: "phan_bo_hang", timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' } });

const CTPhanBoHangSchema = new Schema({
  phan_bo_hang_id: { type: ObjectId, ref: 'PhanBoHang' },
  ct_don_hang_id: { type: ObjectId, ref: 'CTDonHang' },
  hang_hoa_id: { type: ObjectId, ref: 'HangHoa' },
  lo_hang_id: { type: ObjectId, ref: 'LoHang' },
  ton_kho_lo_quy_cach_id: {
    type: ObjectId,
    ref: 'TonKhoLoQuyCach',
    default: null
  },
  gia_tri_thuoc_tinh_id: {
    type: ObjectId,
    ref: 'GiaTriThuocTinh',
    default: null
  },
  ten_quy_cach: {
    type: String,
    default: '',
    trim: true
  },
  ten_thuoc_tinh: {
    type: String,
    default: '',
    trim: true
  },
  don_vi_tinh_id: {
    type: ObjectId,
    ref: 'DonViTinh',
    default: null
  },
  ma_hang_snapshot: {
    type: String
  },
  ten_hang_snapshot: {
    type: String
  },
  don_vi_tinh_snapshot: {
    type: String
  },
  so_luong: { type: Number, default: 0 },
  don_gia_ban: { type: Number, default: 0 },
  chiet_khau: { type: Number, default: 0 },
  kieu_chiet_khau: { type: String, enum: ['vnd', 'phan_tram'], default: 'vnd' },
  thanh_tien: { type: Number, default: 0 },
  so_luong_xuat_thuc_te: { type: Number, default: 0 },
  ghi_chu: { type: String }
}, { collection: "ct_phan_bo_hang" });
CTPhanBoHangSchema.index(
  { phan_bo_hang_id: 1, ct_don_hang_id: 1, lo_hang_id: 1 }
);
const PhiVanChuyenKhachHangSchema = new Schema({
  cua_hang_id: { type: ObjectId, ref: 'CuaHang' },

  khach_hang_id: { type: ObjectId, ref: 'KhachHang', required: true },
  dia_chi_khach_hang_id: { type: ObjectId, ref: 'DiaChiKhachHang', required: true },
  doi_tac_giao_hang_id: { type: ObjectId, ref: 'DoiTacGiaoHang', required: true },

  phi_van_chuyen: { type: Number, default: 0 },

  ghi_chu: { type: String },

  trang_thai: {
    type: String,
    enum: ['active', 'inactive'],
    default: 'active'
  }
}, {
  collection: 'phi_van_chuyen_khach_hang',
  timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' }
});

PhiVanChuyenKhachHangSchema.index(
  {
    khach_hang_id: 1,
    dia_chi_khach_hang_id: 1,
    doi_tac_giao_hang_id: 1
  },
  { unique: true }
);
const CounterSchema = new Schema({
  _id: { type: String },
  seq: { type: Number, default: 0 }
}, { collection: "counters" });
const GiaoDichCongNoNhaCungCapSchema = new Schema({
  cua_hang_id: {
    type: ObjectId,
    ref: 'CuaHang',
    required: true,
    index: true
  },

  nha_cung_cap_id: {
    type: ObjectId,
    ref: 'NhaCungCap',
    required: true,
    index: true
  },

  ma_giao_dich: {
    type: String,
    required: true
  },

  loai_giao_dich: {
    type: String,
    enum: [
      'nhap_hang',
      'tra_hang_nhap',
      'thanh_toan',
      'chiet_khau_thanh_toan',
      'dieu_chinh_tang',
      'dieu_chinh_giam'
    ],
    required: true
  },

  huong_cong_no: {
    type: String,
    enum: ['tang_no', 'giam_no'],
    required: true
  },

  gia_tri: {
    type: Number,
    required: true,
    min: 0,
    default: 0
  },

  no_truoc: {
    type: Number,
    default: 0
  },

  no_sau: {
    type: Number,
    default: 0
  },

  ngay_giao_dich: {
    type: Date,
    default: Date.now
  },

  // Có phát sinh tiền thật trong sổ quỹ không?
  // Chiết khấu thanh toán: false
  // Thanh toán tiền mặt/chuyển khoản: true
  anh_huong_so_quy: {
    type: Boolean,
    default: false
  },

  // Nếu giao dịch này có phiếu thu/chi tiền thật thì link vào đây
  phieu_thu_chi_id: {
    type: ObjectId,
    ref: 'PhieuThuChi',
    default: null
  },

  // Nếu phát sinh từ phiếu nhập
  phieu_nhap_id: {
    type: ObjectId,
    ref: 'PhieuNhap',
    default: null
  },

  // Nếu phát sinh từ phiếu trả hàng nhập
  phieu_tra_hang_nhap_id: {
    type: ObjectId,
    ref: 'PhieuTraHangNhap',
    default: null
  },

  // Nếu sau này muốn phân bổ chiết khấu vào nhiều phiếu nhập
  phan_bo_phieu_nhap: {
    type: [
      {
        phieu_nhap_id: {
          type: ObjectId,
          ref: 'PhieuNhap'
        },
        so_tien_phan_bo: {
          type: Number,
          default: 0,
          min: 0
        },
        ghi_chu: {
          type: String
        }
      }
    ],
    default: []
  },

  ghi_chu: {
    type: String
  },

  trang_thai: {
    type: String,
    enum: ['active', 'cancelled'],
    default: 'active',
    index: true
  },

  nguoi_tao_id: {
    type: ObjectId,
    ref: 'NguoiDung'
  },

  nguoi_cap_nhat_id: {
    type: ObjectId,
    ref: 'NguoiDung'
  },

  nguoi_huy_id: {
    type: ObjectId,
    ref: 'NguoiDung'
  },

  ngay_huy: {
    type: Date
  },

  ly_do_huy: {
    type: String
  },
}, {
  collection: 'giao_dich_cong_no_nha_cung_cap',
  timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' }
});

GiaoDichCongNoNhaCungCapSchema.index(
  { cua_hang_id: 1, ma_giao_dich: 1 },
  { unique: true }
);

GiaoDichCongNoNhaCungCapSchema.index({
  cua_hang_id: 1,
  nha_cung_cap_id: 1,
  ngay_giao_dich: -1
});

GiaoDichCongNoNhaCungCapSchema.index({
  cua_hang_id: 1,
  nha_cung_cap_id: 1,
  loai_giao_dich: 1
});

GiaoDichCongNoNhaCungCapSchema.index({
  phieu_nhap_id: 1
});

GiaoDichCongNoNhaCungCapSchema.index({
  phieu_thu_chi_id: 1
});

const GiaoDichCongNoKhachHangSchema = new Schema({
  cua_hang_id: {
    type: ObjectId,
    ref: 'CuaHang',
    required: true,
    index: true
  },

  khach_hang_id: {
    type: ObjectId,
    ref: 'KhachHang',
    required: true,
    index: true
  },

  ma_giao_dich: {
    type: String,
    required: true
  },

  loai_giao_dich: {
    type: String,
    enum: [
      'hoa_don_ban_hang',
      'thanh_toan',
      'thu_cod',
      'tra_hang',
      'chiet_khau_thanh_toan',
      'dieu_chinh_tang',
      'dieu_chinh_giam',
      'huy_hoa_don',
      'huy_phieu_thu',
      'huy_phieu_tra'
    ],
    required: true
  },

  huong_cong_no: {
    type: String,
    enum: ['tang_no', 'giam_no'],
    required: true
  },

  gia_tri: {
    type: Number,
    required: true,
    min: 0,
    default: 0
  },

  no_truoc: {
    type: Number,
    default: 0
  },

  no_sau: {
    type: Number,
    default: 0
  },

  ngay_giao_dich: {
    type: Date,
    default: Date.now
  },

  anh_huong_so_quy: {
    type: Boolean,
    default: false
  },

  don_hang_id: {
    type: ObjectId,
    ref: 'DonHang',
    default: null
  },

  hoa_don_id: {
    type: ObjectId,
    ref: 'HoaDonBanHang',
    default: null
  },

  phieu_thu_chi_id: {
    type: ObjectId,
    ref: 'PhieuThuChi',
    default: null
  },

  phieu_tra_hang_id: {
    type: ObjectId,
    ref: 'PhieuTraHang',
    default: null
  },

  van_don_id: {
    type: ObjectId,
    ref: 'VanDon',
    default: null
  },

  ma_chung_tu_goc: {
    type: String,
    default: ''
  },

  ghi_chu: {
    type: String
  },

  trang_thai: {
    type: String,
    enum: ['active', 'cancelled'],
    default: 'active',
    index: true
  },

  nguoi_tao_id: {
    type: ObjectId,
    ref: 'NguoiDung'
  },

  nguoi_cap_nhat_id: {
    type: ObjectId,
    ref: 'NguoiDung'
  },

  nguoi_huy_id: {
    type: ObjectId,
    ref: 'NguoiDung'
  },

  ngay_huy: {
    type: Date
  },

  ly_do_huy: {
    type: String
  },
}, {
  collection: 'giao_dich_cong_no_khach_hang',
  timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' }
});

GiaoDichCongNoKhachHangSchema.index(
  { cua_hang_id: 1, ma_giao_dich: 1 },
  { unique: true }
);

GiaoDichCongNoKhachHangSchema.index({
  cua_hang_id: 1,
  khach_hang_id: 1,
  ngay_giao_dich: -1
});

GiaoDichCongNoKhachHangSchema.index({
  cua_hang_id: 1,
  khach_hang_id: 1,
  loai_giao_dich: 1
});

GiaoDichCongNoKhachHangSchema.index({
  hoa_don_id: 1
});

GiaoDichCongNoKhachHangSchema.index({
  phieu_thu_chi_id: 1
});

GiaoDichCongNoKhachHangSchema.index({
  phieu_tra_hang_id: 1
});

GiaoDichCongNoKhachHangSchema.index({
  van_don_id: 1
});
const VatChuaSchema = new Schema({
  ma_vat_chua: {
    type: String,
    required: true,
    trim: true
  },
  ten_vat_chua: {
    type: String,
    required: true,
    trim: true
  },
  so_luong_ton: {
    type: Number,
    default: 0,
    min: 0
  },
  trang_thai: {
    type: String,
    enum: ['active', 'inactive'],
    default: 'active'
  },
  cua_hang_id: {
    type: ObjectId,
    ref: 'CuaHang',
    required: true
  }
}, {
  collection: 'vat_chua',
  timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' }
});

VatChuaSchema.index(
  { cua_hang_id: 1, ma_vat_chua: 1 },
  { unique: true, name: 'uq_vat_chua_store_code' }
);
VatChuaSchema.index(
  { cua_hang_id: 1, ten_vat_chua: 1 },
  { name: 'idx_vat_chua_store_name' }
);
VatChuaSchema.index(
  { cua_hang_id: 1, trang_thai: 1 },
  { name: 'idx_vat_chua_store_status' }
);

const NhapVatChuaSchema = new Schema({
  che_do_ghi_so: { type: String, enum: ['none', 'thuc_te', 'noi_bo'] },
  so_quy_noi_bo_id: { type: ObjectId, ref: 'SoQuyNoiBo' },
  ghi_nhan_thu_chi: { type: Boolean, default: false },
  operation_key: { type: String, trim: true },
  ma_nhap_vat_chua: {
    type: String,
    required: true,
    trim: true
  },
  loai_nhap: {
    type: String,
    enum: ['mua_moi', 'kem_phieu_nhap_hang', 'khach_tra_lai', 'doi_tra_hang', 'dieu_chinh_tang', 'khac'],
    required: true
  },
  doi_tuong_type: {
    type: String,
    enum: ['nha_cung_cap', 'khach_hang', 'khac', 'none'],
    default: 'none'
  },
  doi_tuong_id: { type: ObjectId },
  doi_tuong_ten: { type: String, trim: true },
  source_type: {
    type: String,
    enum: ['phieu_nhap', 'don_hang', 'hoa_don', 'tra_hang_ban', 'manual', 'khac'],
    default: 'manual'
  },
  source_id: { type: ObjectId },
  source_code: { type: String, trim: true },
  items: {
    type: [VatChuaNhapXuatItemSchema],
    required: true,
    validate: {
      validator: function(value) {
        return Array.isArray(value) && value.length > 0;
      },
      message: 'items must contain at least 1 line'
    }
  },
  tong_so_luong: {
    type: Number,
    default: 0,
    min: 0
  },
  tong_tien: {
    type: Number,
    default: 0,
    min: 0
  },
  ghi_chu: { type: String },
  trang_thai: {
    type: String,
    enum: ['active', 'cancelled'],
    default: 'active'
  },
  cua_hang_id: {
    type: ObjectId,
    ref: 'CuaHang',
    required: true
  }
}, {
  collection: 'nhap_vat_chua',
  timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' }
});

NhapVatChuaSchema.index(
  { cua_hang_id: 1, operation_key: 1 },
  { unique: true, name: 'uq_nhap_vat_chua_operation', partialFilterExpression: { operation_key: { $type: 'string' }, trang_thai: 'active' } }
);
NhapVatChuaSchema.index(
  { cua_hang_id: 1, ma_nhap_vat_chua: 1 },
  { unique: true, name: 'uq_nhap_vat_chua_store_code' }
);
NhapVatChuaSchema.index(
  { cua_hang_id: 1, created_at: -1 },
  { name: 'idx_nhap_vat_chua_store_created' }
);
NhapVatChuaSchema.index(
  { cua_hang_id: 1, source_type: 1, source_id: 1 },
  { name: 'idx_nhap_vat_chua_source' }
);
NhapVatChuaSchema.index(
  { cua_hang_id: 1, doi_tuong_type: 1, doi_tuong_id: 1 },
  { name: 'idx_nhap_vat_chua_partner' }
);
NhapVatChuaSchema.index(
  { cua_hang_id: 1, trang_thai: 1 },
  { name: 'idx_nhap_vat_chua_status' }
);

const XuatVatChuaSchema = new Schema({
  // Missing on historical THN exports, whose PN was inferred at reconciliation.
  tu_dong_phan_bo: { type: Boolean, default: undefined },
  che_do_ghi_so: { type: String, enum: ['none', 'thuc_te', 'noi_bo'] },
  so_quy_noi_bo_id: { type: ObjectId, ref: 'SoQuyNoiBo' },
  don_hang_id: { type: ObjectId, ref: 'DonHang' },
  hoa_don_id: { type: ObjectId, ref: 'HoaDonBanHang' },
  ghi_nhan_thu_chi: { type: Boolean, default: false },
  operation_key: { type: String, trim: true },
  ma_xuat_vat_chua: {
    type: String,
    required: true,
    trim: true
  },
  loai_xuat: {
    type: String,
    enum: ['ban_hang', 'hoa_don', 'tra_hang_nhap', 'doi_tra_hang', 'su_dung_noi_bo', 'hong_mat', 'dieu_chinh_giam', 'khac'],
    required: true
  },
  doi_tuong_type: {
    type: String,
    enum: ['khach_hang', 'nha_cung_cap', 'khac', 'none'],
    default: 'none'
  },
  doi_tuong_id: { type: ObjectId },
  doi_tuong_ten: { type: String, trim: true },
  source_type: {
    type: String,
    enum: ['don_hang', 'hoa_don', 'hoa_don_tong_hop', 'phieu_tra_hang_nhap', 'phieu_nhap_tong_hop', 'tra_hang_ban', 'xuat_noi_bo', 'manual', 'khac'],
    default: 'manual'
  },
  source_id: { type: ObjectId },
  phieu_tra_tong_hop_id: { type: ObjectId, ref: 'PhieuTraHangTongHop' },
  source_code: { type: String, trim: true },
  items: {
    type: [VatChuaNhapXuatItemSchema],
    required: true,
    validate: {
      validator: function(value) {
        return Array.isArray(value) && value.length > 0;
      },
      message: 'items must contain at least 1 line'
    }
  },
  tong_so_luong: {
    type: Number,
    default: 0,
    min: 0
  },
  tong_tien: {
    type: Number,
    default: 0,
    min: 0
  },
  ghi_chu: { type: String },
  trang_thai: {
    type: String,
    enum: ['active', 'cancelled'],
    default: 'active'
  },
  cua_hang_id: {
    type: ObjectId,
    ref: 'CuaHang',
    required: true
  }
}, {
  collection: 'xuat_vat_chua',
  timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' }
});

XuatVatChuaSchema.index(
  { cua_hang_id: 1, operation_key: 1 },
  { unique: true, name: 'uq_xuat_vat_chua_operation', partialFilterExpression: { operation_key: { $type: 'string' }, trang_thai: 'active' } }
);
XuatVatChuaSchema.index(
  { cua_hang_id: 1, ma_xuat_vat_chua: 1 },
  { unique: true, name: 'uq_xuat_vat_chua_store_code' }
);
XuatVatChuaSchema.index(
  { cua_hang_id: 1, created_at: -1 },
  { name: 'idx_xuat_vat_chua_store_created' }
);
XuatVatChuaSchema.index(
  { cua_hang_id: 1, source_type: 1, source_id: 1 },
  { name: 'idx_xuat_vat_chua_source' }
);
XuatVatChuaSchema.index(
  { cua_hang_id: 1, doi_tuong_type: 1, doi_tuong_id: 1 },
  { name: 'idx_xuat_vat_chua_partner' }
);
XuatVatChuaSchema.index(
  { cua_hang_id: 1, trang_thai: 1 },
  { name: 'idx_xuat_vat_chua_status' }
);

XuatVatChuaSchema.index({ cua_hang_id: 1, phieu_tra_tong_hop_id: 1 }, { unique: true, partialFilterExpression: { phieu_tra_tong_hop_id: { $type: 'objectId' } } });

// Return allocations refer to actual stock movements, never planned order quantities.
const VatChuaReturnAllocationSchema = new Schema({
  // Optional on old allocations. A single container can have a different
  // negotiated return price on each source movement.
  don_gia_giao_dich: { type: Number, min: 0, validate: Number.isSafeInteger },
  movement_id: { type: ObjectId, required: true },
  vat_chua_id: { type: ObjectId, ref: 'VatChua', required: true },
  // Only the applied quantity reduces this source. A settled supplier
  // receipt can still be referenced by a return consisting entirely of surplus.
  so_luong: { type: Number, required: true, min: 0, validate: function (n) {
    return Number.isSafeInteger(n) && (n > 0 || this.so_luong_tra_du > 0);
  } },
  so_luong_tra_du: { type: Number, min: 0, validate: Number.isSafeInteger },
  source_type: String, source_id: ObjectId, source_code: String,
  kho_id: { type: ObjectId, ref: 'Kho' }
}, { _id: false });
for (const schema of [NhapVatChuaSchema, XuatVatChuaSchema]) {
  schema.path('source_type').enumValues.push('independent_return');
  schema.add({
    return_allocations: { type: [VatChuaReturnAllocationSchema], default: undefined },
    return_request_key: String, return_payload_hash: String,
    deleted_at: { type: Date, default: null },
    trang_thai_du_lieu: { type: String, enum: ['active', 'inactive'], default: 'active' },
    return_revision: { type: Number, default: 0 },
    kho_id: { type: ObjectId, ref: 'Kho' },
    nguoi_tao_id: { type: ObjectId, ref: 'NguoiDung' },
    ngay_thuc_hien: Date, ngay_huy: Date, ly_do_huy: String,
    nguoi_huy_id: ObjectId, phieu_thu_chi_id: { type: ObjectId, ref: 'PhieuThuChi' }
  });
  schema.index({ cua_hang_id: 1, return_request_key: 1 }, { unique: true,
    partialFilterExpression: { return_request_key: { $type: 'string' } } });
  schema.index({ cua_hang_id: 1, 'return_allocations.movement_id': 1 });
}
VatChuaSchema.add({ return_revision: { type: Number, default: 0 } });

// Register models
const CuaHang = mongoose.models.CuaHang || mongoose.model("CuaHang", CuaHangSchema);
const Kho = mongoose.models.Kho || mongoose.model("Kho", KhoSchema);
const NguoiDung = mongoose.models.NguoiDung || mongoose.model("NguoiDung", NguoiDungSchema);
const NhomKhachHang = mongoose.models.NhomKhachHang || mongoose.model("NhomKhachHang", NhomKhachHangSchema);
const KhachHang = mongoose.models.KhachHang || mongoose.model("KhachHang", KhachHangSchema);
const DiaChiKhachHang = mongoose.models.DiaChiKhachHang || mongoose.model("DiaChiKhachHang", DiaChiKhachHangSchema);
const LoaiDiaChiKhachHang = mongoose.models.LoaiDiaChiKhachHang || mongoose.model("LoaiDiaChiKhachHang", LoaiDiaChiKhachHangSchema);
const NhomNhaCungCap = mongoose.models.NhomNhaCungCap || mongoose.model("NhomNhaCungCap", NhomNhaCungCapSchema);
const DiaChiDoiTuong = mongoose.models.DiaChiDoiTuong || mongoose.model("DiaChiDoiTuong", DiaChiNccSchema);
const DiaChiNcc = mongoose.models.DiaChiNcc || mongoose.model("DiaChiNcc", DiaChiNccSchema);
const NhaCungCap = mongoose.models.NhaCungCap || mongoose.model("NhaCungCap", NhaCungCapSchema);
const NhomHang = mongoose.models.NhomHang || mongoose.model("NhomHang", NhomHangSchema);
const DonViTinh = mongoose.models.DonViTinh || mongoose.model("DonViTinh", DonViTinhSchema);
const HangHoa = mongoose.models.HangHoa || mongoose.model("HangHoa", HangHoaSchema);
const BangGia = mongoose.models.BangGia || mongoose.model("BangGia", BangGiaSchema);
const CTBangGia = mongoose.models.CTBangGia || mongoose.model("CTBangGia", CtBangGiaSchema);
const GiaBanHangHoa = mongoose.models.GiaBanHangHoa || mongoose.model('GiaBanHangHoa', GiaBanHangHoaSchema);
const TonKho = mongoose.models.TonKho || mongoose.model("TonKho", TonKhoSchema);
const LoHang = mongoose.models.LoHang || mongoose.model("LoHang", LoHangSchema);
const TonKhoLo = mongoose.models.TonKhoLo || mongoose.model("TonKhoLo", TonKhoLoSchema);
const TonKhoLoQuyCach = mongoose.models.TonKhoLoQuyCach || mongoose.model("TonKhoLoQuyCach", TonKhoLoQuyCachSchema);
const PhieuTraHangNhap = mongoose.models.PhieuTraHangNhap || mongoose.model("PhieuTraHangNhap", PhieuTraHangNhapSchema);
const PhieuTraHangTongHop = mongoose.models.PhieuTraHangTongHop || mongoose.model('PhieuTraHangTongHop', PhieuTraHangTongHopSchema);
const CTPhieuTraHangNhap = mongoose.models.CTPhieuTraHangNhap || mongoose.model("CTPhieuTraHangNhap", CtPhieuTraHangNhapSchema);
const DonHang = mongoose.models.DonHang || mongoose.model("DonHang", DonHangSchema);
const CTDonHang = mongoose.models.CTDonHang || mongoose.model("CTDonHang", CTDonHangSchema);
const HoaDonBanHang = mongoose.models.HoaDonBanHang || mongoose.model("HoaDonBanHang", HoaDonBanHangSchema);
const CTHoaDonBanHang = mongoose.models.CTHoaDonBanHang || mongoose.model("CTHoaDonBanHang", CTHoaDonBanHangSchema);
const DoiTacGiaoHang = mongoose.models.DoiTacGiaoHang || mongoose.model("DoiTacGiaoHang", DoiTacGiaoHangSchema);
const BangGiaVanChuyen = mongoose.models.BangGiaVanChuyen || mongoose.model("BangGiaVanChuyen", BangGiaVanChuyenSchema);
const VanDon = mongoose.models.VanDon || mongoose.model("VanDon", VanDonSchema);
const XeVanChuyen = mongoose.models.XeVanChuyen || mongoose.model('XeVanChuyen', XeVanChuyenSchema);
const KhachHangNhaXe = mongoose.models.KhachHangNhaXe || mongoose.model('KhachHangNhaXe', KhachHangNhaXeSchema);
const ChuyenXe = mongoose.models.ChuyenXe || mongoose.model("ChuyenXe", ChuyenXeSchema);
const GopDonHang = mongoose.models.GopDonHang || mongoose.model("GopDonHang", GopDonHangSchema);
const GopHoaDon = mongoose.models.GopHoaDon || mongoose.model("GopHoaDon", GopHoaDonSchema);
const PhieuTraHang = mongoose.models.PhieuTraHang || mongoose.model("PhieuTraHang", PhieuTraHangSchema);
const CTPhieuTraHang = mongoose.models.CTPhieuTraHang || mongoose.model("CTPhieuTraHang", CTPhieuTraHangSchema);
const PhieuKiemKho = mongoose.models.PhieuKiemKho || mongoose.model("PhieuKiemKho", PhieuKiemKhoSchema);
const CTPhieuKiemKho = mongoose.models.CTPhieuKiemKho || mongoose.model("CTPhieuKiemKho", CTPhieuKiemKhoSchema);
const SoQuy = mongoose.models.SoQuy || mongoose.model("SoQuy", SoQuySchema);
const PhieuThuChi = mongoose.models.PhieuThuChi || mongoose.model("PhieuThuChi", PhieuThuChiSchema);

async function backfillPhieuThuChiDataStatus() {
  try {
    await PhieuThuChi.updateMany(
      { trang_thai_du_lieu: { $exists: false } },
      { $set: { trang_thai_du_lieu: 'active' } }
    );
  } catch (error) {
    console.log('[SoQuy] Khong cap nhat duoc trang thai du lieu phieu thu chi cu');
    console.log(error);
  }
}

if (mongoose.connection.readyState === 1) {
  backfillPhieuThuChiDataStatus();
} else {
  mongoose.connection.once('open', backfillPhieuThuChiDataStatus);
}

const CongNoKhachHang = mongoose.models.CongNoKhachHang || mongoose.model("CongNoKhachHang", CongNoKhachHangSchema);
const CongNoNhaCungCap = mongoose.models.CongNoNhaCungCap || mongoose.model("CongNoNhaCungCap", CongNoNhaCungCapSchema);
const LichSuKho = mongoose.models.LichSuKho || mongoose.model("LichSuKho", LichSuKhoSchema);
const LichSuPhanLoai = mongoose.models.LichSuPhanLoai || mongoose.model('LichSuPhanLoai', LichSuPhanLoaiSchema);
const PhieuXuatNoiBo = mongoose.models.PhieuXuatNoiBo || mongoose.model("PhieuXuatNoiBo", PhieuXuatNoiBoSchema);
const CTXuatNoiBo = mongoose.models.CTXuatNoiBo || mongoose.model("CTXuatNoiBo", CTXuatNoiBoSchema);
const LoaiXuatNoiBo = mongoose.models.LoaiXuatNoiBo || mongoose.model("LoaiXuatNoiBo", LoaiXuatNoiBoSchema);
const PhieuXuatHuy = mongoose.models.PhieuXuatHuy || mongoose.model("PhieuXuatHuy", PhieuXuatHuySchema);
const CTXuatHuy = mongoose.models.CTXuatHuy || mongoose.model("CTXuatHuy", CTXuatHuySchema);
const PhanBoHang = mongoose.models.PhanBoHang || mongoose.model("PhanBoHang", PhanBoHangSchema);
const CTPhanBoHang = mongoose.models.CTPhanBoHang || mongoose.model("CTPhanBoHang", CTPhanBoHangSchema);
const PhiVanChuyenKhachHang = mongoose.models.PhiVanChuyenKhachHang || mongoose.model("PhiVanChuyenKhachHang", PhiVanChuyenKhachHangSchema);
const Counter = mongoose.models.Counter || mongoose.model("Counter", CounterSchema);
const GiaoDichCongNoNhaCungCap = mongoose.models.GiaoDichCongNoNhaCungCap || mongoose.model(
  'GiaoDichCongNoNhaCungCap',
  GiaoDichCongNoNhaCungCapSchema
);
const GiaoDichCongNoKhachHang = mongoose.models.GiaoDichCongNoKhachHang || mongoose.model(
  'GiaoDichCongNoKhachHang',
  GiaoDichCongNoKhachHangSchema
);
const VatChua = mongoose.models.VatChua || mongoose.model('VatChua', VatChuaSchema);
const NhapVatChua = mongoose.models.NhapVatChua || mongoose.model('NhapVatChua', NhapVatChuaSchema);
const XuatVatChua = mongoose.models.XuatVatChua || mongoose.model('XuatVatChua', XuatVatChuaSchema);
module.exports = {
  XeVanChuyen, KhachHangNhaXe,
  CuaHang, Kho, NguoiDung,
  NhomKhachHang, KhachHang, DiaChiKhachHang, LoaiDiaChiKhachHang, 
  NhomNhaCungCap, DiaChiDoiTuong, DiaChiNcc, NhaCungCap,
  NhomHang, DonViTinh, HangHoa,
  BangGia, CTBangGia, GiaBanHangHoa, TonKho, LoHang, TonKhoLo, TonKhoLoQuyCach,
  PhieuNhap, CTPhieuNhap, GopPhieuNhap, PhieuNhapTongHop,
  PhieuTraHangNhap, CTPhieuTraHangNhap, PhieuTraHangTongHop,
  DonHang, CTDonHang,
  HoaDonBanHang, CTHoaDonBanHang, DoiTacGiaoHang, BangGiaVanChuyen, VanDon, ChuyenXe, GopDonHang, GopHoaDon,
  PhieuTraHang, CTPhieuTraHang,
  PhieuKiemKho, CTPhieuKiemKho,
  SoQuy, PhieuThuChi,
  CongNoKhachHang, CongNoNhaCungCap, LichSuKho, LichSuPhanLoai,
  PhieuXuatNoiBo, CTXuatNoiBo, LoaiXuatNoiBo, PhieuXuatHuy, CTXuatHuy,
  PhanBoHang, CTPhanBoHang,
  PhiVanChuyenKhachHang,
  Counter,
  GiaoDichCongNoNhaCungCap,
  GiaoDichCongNoKhachHang,
  VatChua,
  NhapVatChua,
  XuatVatChua
};
