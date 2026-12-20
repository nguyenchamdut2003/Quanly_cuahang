const DeliveryInfo = require('../../services/deliveryInfo.service');
const {
    DoiTacGiaoHang,
    XeVanChuyen, KhachHangNhaXe, Counter
} = require('../../models/kiot.model');
const { normalizeAddress } = require('../../utils/address');

exports.getDoiTacGiaoHang = async (req, res, next) => {
    try {
        const partners = await DoiTacGiaoHang.find({ trang_thai: 'active' }).sort({ created_at: -1 });
        const partnerIds = partners.map(partner => partner._id);
        const deliveries = partnerIds.length
            ? await DeliveryInfo.find({ doi_tac_giao_hang_id: { $in: partnerIds } })
                .populate('don_hang_id')
                .populate('hoa_don_id')
                .populate('khach_hang_id')
                .populate('chuyen_xe_id', 'xe_id')
                .sort({ created_at: -1 })
            : [];
        const deliveryMap = {};
        partnerIds.forEach(id => { deliveryMap[String(id)] = []; });
        deliveries.forEach(item => {
            const key = String(item.doi_tac_giao_hang_id || '');
            if (deliveryMap[key]) deliveryMap[key].push(item);
        });
        const vehicles = await XeVanChuyen.find({doi_tac_giao_hang_id: {$in: partnerIds}}).sort({ma_xe:1}).lean();
        res.render('don-hang/doi-tac-giao-hang', { partners, deliveryMap, vehicles, flash: req.query || {} });
    } catch (error) {
        next(error);
    }
};

exports.postDoiTacGiaoHangIdDeactivate = async (req, res, next) => {
    try {
        const partner = await DoiTacGiaoHang.findByIdAndUpdate(
            req.params.id,
            { $set: { trang_thai: 'inactive' } },
            { new: true, runValidators: true }
        );
        if (!partner) return res.status(404).json({ success: false, message: 'Không tìm thấy đối tác giao hàng' });
        res.json({ success: true, message: 'Đã ngừng hoạt động đối tác giao hàng' });
    } catch (error) {
        next(error);
    }
};

exports.postDoiTacGiaoHangAdd = async (req, res, next) => {
    try {
        const { ma_doi_tac, ten_doi_tac, sdt, email, ghi_chu } = req.body || {};
        if (!ten_doi_tac || ten_doi_tac.trim() === '') {
            return res.status(400).json({ success: false, message: 'Tên đối tác là bắt buộc' });
        }
        const code = ma_doi_tac && ma_doi_tac.trim() !== ''
            ? ma_doi_tac.trim()
            : await require('./helpers/code.helper').generatePartnerCode(null);
        const address = normalizeAddress(req.body);
        await DoiTacGiaoHang.create({
            ma_doi_tac: code,
            ten_doi_tac: ten_doi_tac.trim(),
            sdt: sdt?.trim(),
            email: email?.trim(),
            dia_chi_chi_tiet: address.dia_chi_chi_tiet,
            phuong_xa: address.phuong_xa,
            tinh_thanh: address.tinh_thanh,
            dia_chi_day_du: address.dia_chi_day_du,
            ghi_chu: ghi_chu?.trim(),
            trang_thai: 'active'
        });
        res.json({ success: true, message: 'Đã thêm đối tác giao hàng' });
    } catch (error) {
        next(error);
    }
};

exports.postDoiTacGiaoHangIdUpdate = async (req, res, next) => {
    try {
        const { ma_doi_tac, ten_doi_tac, sdt, email, ghi_chu, trang_thai } = req.body || {};
        if (!ten_doi_tac || ten_doi_tac.trim() === '') {
            return res.status(400).json({ success: false, message: 'Tên đối tác là bắt buộc' });
        }
        const partner = await DoiTacGiaoHang.findById(req.params.id);
        if (!partner) return res.status(404).json({ success: false, message: 'Không tìm thấy đối tác giao hàng' });

        if (ma_doi_tac && ma_doi_tac.trim() !== '' && ma_doi_tac.trim() !== partner.ma_doi_tac) {
            const exists = await DoiTacGiaoHang.findOne({ ma_doi_tac: ma_doi_tac.trim(), _id: { $ne: partner._id } });
            if (exists) return res.status(400).json({ success: false, message: 'Mã đối tác đã tồn tại' });
            partner.ma_doi_tac = ma_doi_tac.trim();
        }
        partner.ten_doi_tac = ten_doi_tac.trim();
        partner.sdt = sdt?.trim();
        partner.email = email?.trim();
        const address = normalizeAddress(req.body);
        partner.dia_chi_chi_tiet = address.dia_chi_chi_tiet;
        partner.phuong_xa = address.phuong_xa;
        partner.tinh_thanh = address.tinh_thanh;
        partner.dia_chi_day_du = address.dia_chi_day_du;
        partner.ghi_chu = ghi_chu?.trim();
        if (trang_thai === 'active' || trang_thai === 'inactive') partner.trang_thai = trang_thai;
        await partner.save();
        res.json({ success: true, message: 'Đã cập nhật đối tác giao hàng', data: partner });
    } catch (error) {
        next(error);
    }
};

async function generateVehicleCode(session) {
    const vehicles = await XeVanChuyen.find({ ma_xe: /^XE\d+$/ })
        .select('ma_xe').session(session).lean();
    const currentMax = vehicles.reduce((max, vehicle) => {
        const number = Number(vehicle.ma_xe.slice(2));
        return Number.isSafeInteger(number) ? Math.max(max, number) : max;
    }, 0);
    await Counter.updateOne(
        { _id: 'xe_van_chuyen' },
        { $max: { seq: currentMax } },
        { upsert: true, session }
    );
    const counter = await Counter.findOneAndUpdate(
        { _id: 'xe_van_chuyen' },
        { $inc: { seq: 1 } },
        { new: true, session }
    ).lean();
    return 'XE' + String(counter.seq).padStart(5, '0');
}

exports.saveVehicle = async (req,res,next) => {
 try {
  const partner = await DoiTacGiaoHang.findOne({_id:req.params.id,trang_thai:'active'});
  if (!partner) return res.status(404).json({success:false,message:'Không tìm thấy nhà xe'});
  const data = {};
  for (const key of ['ma_xe','ten_xe','bien_so_xe','tai_xe_ten','tai_xe_sdt','tuyen','ghi_chu']) data[key]=String(req.body[key]||'').trim();
  if (!data.bien_so_xe) return res.status(400).json({success:false,message:'Cần nhập biển số xe'});
  const inputVehicleCode = data.ma_xe;
  data.trang_thai=req.body.trang_thai==='inactive'?'inactive':'active';
  data.mac_dinh=data.trang_thai==='active' && req.body.mac_dinh===true;
  let savedVehicle;
  const session=await XeVanChuyen.startSession();
  try { await session.withTransaction(async()=>{
  if(!inputVehicleCode){
   const existing = req.body.xe_id ? await XeVanChuyen.findOne({_id:req.body.xe_id,doi_tac_giao_hang_id:partner._id}).select('ma_xe').session(session).lean() : null;
   if(req.body.xe_id && !existing)throw Object.assign(new Error('Không tìm thấy xe'),{status:404});
   data.ma_xe = existing?.ma_xe || await generateVehicleCode(session);
  }
  if(data.mac_dinh) await XeVanChuyen.updateMany({doi_tac_giao_hang_id:partner._id,mac_dinh:true},{$set:{mac_dinh:false}},{session});
  if(req.body.xe_id){
   const vehicle=await XeVanChuyen.findOneAndUpdate({_id:req.body.xe_id,doi_tac_giao_hang_id:partner._id},{$set:data},{new:true,runValidators:true,session});
   savedVehicle=vehicle;
   if(!vehicle)throw Object.assign(new Error("Không tìm thấy xe"),{status:404});
   if(data.trang_thai==='inactive') await KhachHangNhaXe.updateMany({xe_mac_dinh_id:vehicle._id},{$set:{xe_mac_dinh_id:null}},{session});
  }else [savedVehicle] = await XeVanChuyen.create([{...data,doi_tac_giao_hang_id:partner._id}],{session});
  }); } finally {await session.endSession();}
  res.json({success:true,xe_id:String(savedVehicle._id)});
 }catch(e){if(e.status)return res.status(e.status).json({success:false,message:e.message});if(e.code===11000)return res.status(409).json({success:false,message:'Mã xe đã tồn tại'});return res.status(500).json({success:false,message:e.code===20?'MongoDB cần replica set để lưu xe an toàn.':'Không lưu được xe: '+e.message});}
};
