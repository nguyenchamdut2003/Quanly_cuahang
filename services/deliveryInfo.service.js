// Delivery details belong to the order/invoice. The retired collection is read
// only as a fallback for documents created before delivery details were embedded.
const models = () => require('../models/kiot.model');
const id = value => value && value._id || value || null;
const text = value => String(value || '').trim();
const refs = ['doi_tac_giao_hang_id', 'dia_chi_khach_hang_id', 'chuyen_xe_id'];
const strings = ['ten_nguoi_nhan', 'sdt_nguoi_nhan', 'dia_chi_nhan', 'ghi_chu'];
const amounts = ['phi_giao_hang', 'don_gia_van_chuyen_ap_dung', 'so_luong_tinh_phi', 'thanh_tien_van_chuyen', 'cod_amount'];

function snapshot(input = {}) {
  const source = input && input.toObject ? input.toObject() : input || {};
  const result = {};
  for (const key of refs) result[key] = id(source[key]);
  for (const key of strings) result[key] = text(source[key]);
  for (const key of amounts) {
    const value = Number(source[key] == null ? key === 'so_luong_tinh_phi' ? 1 : 0 : source[key]);
    if (!Number.isFinite(value) || value < 0) throw Object.assign(new Error('Thông tin phí giao hàng không hợp lệ.'), { statusCode: 400 });
    result[key] = value;
  }
  result.nguoi_tra_phi_giao_hang = source.nguoi_tra_phi_giao_hang === 'cua_hang' ? 'cua_hang' : 'khach';
  result.cod_enabled = source.cod_enabled === true || source.cod_enabled === 'true';
  result.trang_thai_cod = ['khong_cod', 'chua_thu', 'da_thu', 'da_doi_soat'].includes(source.trang_thai_cod)
    ? source.trang_thai_cod : result.cod_enabled ? 'chua_thu' : 'khong_cod';
  result.trang_thai = ['draft', 'shipping', 'completed', 'cancelled'].includes(source.trang_thai) ? source.trang_thai : 'draft';
  result.thu_tu_giao = source.thu_tu_giao == null ? null : Number(source.thu_tu_giao);
  if (result.thu_tu_giao != null && !Number.isFinite(result.thu_tu_giao)) throw new Error('Thứ tự giao không hợp lệ.');
  return result;
}

function plain(row) { return row && row.toObject ? row.toObject() : row; }
function flat(parent, kind) {
  const row = plain(parent);
  if (!row || !row.giao_hang) return null;
  return { ...plain(row.giao_hang), _id: row._id,
    don_hang_id: kind === 'order' ? row._id : id(row.don_hang_id),
    hoa_don_id: kind === 'invoice' ? row._id : null,
    cua_hang_id: id(row.cua_hang_id), khach_hang_id: id(row.khach_hang_id),
    created_at: row.created_at, updated_at: row.updated_at,
    document_kind: kind };
}

function mappedFilter(filter, kind) {
  const aliases = { cua_hang_id: 'cua_hang_id', khach_hang_id: 'khach_hang_id',
    created_at: 'created_at', updated_at: 'updated_at',
    don_hang_id: kind === 'order' ? '_id' : 'don_hang_id',
    hoa_don_id: kind === 'invoice' ? '_id' : 'giao_hang.hoa_don_id', _id: '_id' };
  return Object.fromEntries(Object.entries(filter || {}).map(([key,value]) => {
    if (['$and','$or','$nor'].includes(key)) return [key,value.map(part => mappedFilter(part,kind))];
    return [aliases[key] || 'giao_hang.' + key, value];
  }));
}

function sessionQuery(query, session) { return session && query.session ? query.session(session) : query; }
async function readRows(filter, session) {
  const { DonHang, HoaDonBanHang, VanDon } = models();
  const fields = '_id giao_hang cua_hang_id khach_hang_id don_hang_id created_at updated_at';
  const embedded = kind => ({ $and: [mappedFilter(filter,kind),
    { giao_hang: { $exists:true, $ne:null }, trang_thai_du_lieu: { $ne:'inactive' } }] });
  const [orders,invoices,legacy] = await Promise.all([
    sessionQuery(DonHang.find(embedded('order')).select(fields),session).lean(),
    sessionQuery(HoaDonBanHang.find(embedded('invoice')).select(fields),session).lean(),
    // Read archived details only. No production path creates or updates these rows.
    sessionQuery(VanDon.find(filter),session).lean()
  ]);
  const legacyOrders = [...new Set(legacy.map(row => text(id(row.don_hang_id))).filter(Boolean))];
  const legacyInvoices = [...new Set(legacy.map(row => text(id(row.hoa_don_id))).filter(Boolean))];
  // An embedded record that no longer matches the filter must still supersede
  // its old archived state (for example, completed versus formerly draft).
  const [orderOwners,invoiceOwners] = await Promise.all([
    legacyOrders.length ? sessionQuery(DonHang.find({ _id:{$in:legacyOrders},giao_hang:{$exists:true,$ne:null} }).select('_id'),session).lean() : [],
    legacyInvoices.length ? sessionQuery(HoaDonBanHang.find({ _id:{$in:legacyInvoices},giao_hang:{$exists:true,$ne:null} }).select('_id'),session).lean() : []
  ]);
  const orderIds = new Set(orderOwners.map(row => text(row._id)));
  const invoiceIds = new Set(invoiceOwners.map(row => text(row._id)));
  const invoicedOrders = new Set(invoices.map(row => text(id(row.don_hang_id))).filter(Boolean));
  return [...invoices.map(row => flat(row,'invoice')),
    ...orders.filter(row => !invoicedOrders.has(text(row._id))).map(row => flat(row,'order')),
    ...legacy.filter(row => !orderIds.has(text(id(row.don_hang_id))) && !invoiceIds.has(text(id(row.hoa_don_id))))]
    .filter(Boolean);
}

const populationModels = { doi_tac_giao_hang_id:'DoiTacGiaoHang', dia_chi_khach_hang_id:'DiaChiKhachHang',
  cua_hang_id:'CuaHang', khach_hang_id:'KhachHang', don_hang_id:'DonHang', hoa_don_id:'HoaDonBanHang', chuyen_xe_id:'ChuyenXe' };
class DeliveryRead {
  constructor(filter, single = false) { this.filter=filter||{}; this.single=single; this.populations=[]; this.offset=0; }
  session(value) { this.sessionValue=value; return this; }
  populate(path, select) {
    const spec = typeof path === 'string' ? {path,select} : {...path};
    spec.model=populationModels[spec.path];
    if (spec.model) this.populations.push(spec);
    return this;
  }
  select() { return this; } // Projection is bounded to delivery details by readRows.
  lean() { return this; }
  sort(value) { this.sortValue=value; return this; }
  limit(value) { this.limitValue=value; return this; }
  skip(value) { this.offset=value; return this; }
  async exec() {
    let rows=await readRows(this.filter,this.sessionValue);
    if (this.sortValue) rows.sort((a,b) => {
      for (const [key,direction] of Object.entries(this.sortValue)) {
        const av=a[key] instanceof Date ? a[key].getTime() : String(a[key]||'');
        const bv=b[key] instanceof Date ? b[key].getTime() : String(b[key]||'');
        if (av!==bv) return (av>bv?1:-1)*direction;
      }
      return 0;
    });
    rows=rows.slice(this.offset,this.limitValue ? this.offset+this.limitValue : undefined);
    if (this.populations.length && rows.length) rows=await models().DonHang.populate(rows,this.populations);
    return this.single ? rows[0]||null : rows;
  }
  then(resolve,reject) { return this.exec().then(resolve,reject); }
}

function find(filter) { return new DeliveryRead(filter); }
function findOne(filter) { return new DeliveryRead(filter,true); }
async function getOrder(order, options={}) {
  if (!order) return null;
  let parent = order.giao_hang ? order : await sessionQuery(models().DonHang.findOne({_id:id(order)}),options.session).lean();
  let result = parent && parent.giao_hang ? flat(parent,'order') : null;
  if (!result) {
    const filter={don_hang_id:id(order)};
    if (parent && parent.cua_hang_id) filter.cua_hang_id=id(parent.cua_hang_id);
    result=await sessionQuery(models().VanDon.findOne(filter).sort({created_at:-1}),options.session).lean();
  }
  return populateInfo(result,options);
}
async function getInvoice(invoice, options={}) {
  if (!invoice) return null;
  if (invoice.giao_hang) return populateInfo(flat(invoice,'invoice'),options);
  const direct=await findOne({hoa_don_id:id(invoice)}).session(options.session).sort({created_at:-1});
  if (direct) return populateInfo(direct,options);
  return invoice.don_hang_id ? getOrder(invoice.don_hang_id,options) : null;
}
async function populateInfo(info,options) {
  if (!info || !options.populate) return info;
  const rows=await models().DonHang.populate([info],[
    {path:'doi_tac_giao_hang_id',model:'DoiTacGiaoHang'},
    {path:'dia_chi_khach_hang_id',model:'DiaChiKhachHang'}
  ]);
  return rows[0]||null;
}
async function setOrder(order, data, options={}) {
  const value=snapshot(data);
  const filter={_id:id(order)};
  if (order.cua_hang_id) filter.cua_hang_id=id(order.cua_hang_id);
  const result=await models().DonHang.updateOne(filter,{$set:{giao_hang:value}},{session:options.session,runValidators:true});
  if (!result.matchedCount) throw Object.assign(new Error('Không tìm thấy đơn hàng trong cửa hàng đang làm việc.'),{statusCode:404});
  order.giao_hang=value;
  return flat(order,'order');
}
async function setInvoice(invoice, data, options={}) {
  const value=snapshot(data);
  const filter={_id:id(invoice)};
  if (invoice.cua_hang_id) filter.cua_hang_id=id(invoice.cua_hang_id);
  const result=await models().HoaDonBanHang.updateOne(filter,{$set:{giao_hang:value}},{session:options.session,runValidators:true});
  if (!result.matchedCount) throw Object.assign(new Error('Không tìm thấy hóa đơn trong cửa hàng đang làm việc.'),{statusCode:404});
  invoice.giao_hang=value;
  return flat(invoice,'invoice');
}
async function vehicleCounts({customerId,vehicleIds,storeId}) {
  if (!vehicleIds.length) return [];
  const rows=await find({khach_hang_id:customerId,cua_hang_id:storeId,trang_thai:{$in:['completed','shipping']},loai_van_don:{$ne:'lay_hang_tra'}});
  const ids=[...new Set(rows.map(row=>text(id(row.chuyen_xe_id))).filter(Boolean))];
  const trips=ids.length ? await models().ChuyenXe.find({_id:{$in:ids},cua_hang_id:storeId,
    xe_id:{$in:vehicleIds},trang_thai_du_lieu:{$ne:'inactive'},trang_thai:{$ne:'huy'}}).lean() : [];
  const byId=new Map(trips.map(row=>[text(row._id),row]));
  const seen=new Set(),counts=new Map();
  for (const row of rows) {
    const trip=byId.get(text(id(row.chuyen_xe_id)));
    if (!trip || text(id(trip.doi_tac_giao_hang_id))!==text(id(row.doi_tac_giao_hang_id))) continue;
    const vehicle=text(id(trip.xe_id));
    const key=[vehicle,row.trang_thai,text(id(row.don_hang_id)||id(row.hoa_don_id)||row._id)].join(':');
    if (seen.has(key)) continue;
    seen.add(key);
    if (!counts.has(vehicle)) counts.set(vehicle,{_id:trip.xe_id,da_giao:0,dang_giao:0});
    counts.get(vehicle)[row.trang_thai==='completed'?'da_giao':'dang_giao']++;
  }
  return [...counts.values()];
}
module.exports={snapshot,find,findOne,getOrder,getInvoice,setOrder,setInvoice,vehicleCounts};
