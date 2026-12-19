// Attribution only: physical balances and costs remain in the existing stock models.
const { mongoose } = require('./db.model');
const { Schema } = mongoose;
const ref = Schema.Types.ObjectId;
const scope = { cua_hang_id: { type: ref, required: true }, kho_id: { type: ref, required: true }, hang_hoa_id: { type: ref, required: true } };
const timestamps = { createdAt: 'created_at', updatedAt: 'updated_at' };
const variant = new Schema({ ten_quy_cach: { type: String, required: true }, so_luong: { type: Number, default: 0, min: 0 },
  so_luong_dang_giu: { type: Number, default: 0, min: 0 }, classified_in: { type: Number, default: 0 }, classified_out: { type: Number, default: 0 } }, { _id: false });
const sourceSchema = new Schema({ ...scope, source_key: { type: String, required: true },
  source_type: { type: String, enum: ['receipt', 'adjustment', 'legacy_unverified'], required: true },
  phieu_nhap_id: ref, ct_phieu_nhap_id: ref, ma_phieu: String, effective_at: { type: Date, required: true },
  verified: { type: Boolean, default: false }, received: { type: Number, default: 0 }, issued: { type: Number, default: 0 },
  variants: [variant], evidence: Schema.Types.Mixed }, { collection: 'fifo_sources', timestamps });
sourceSchema.index({ cua_hang_id: 1, kho_id: 1, hang_hoa_id: 1, source_key: 1 }, { unique: true });
sourceSchema.index({ cua_hang_id: 1, kho_id: 1, hang_hoa_id: 1, effective_at: 1, source_key: 1 });
sourceSchema.index({ phieu_nhap_id: 1, ct_phieu_nhap_id: 1 });
const allocation = new Schema({ source_id: { type: ref, required: true }, ten_quy_cach: String,
  so_luong: { type: Number, required: true }, restored: { type: Number, default: 0 } }, { _id: false });
const movementSchema = new Schema({ ...scope, movement_key: { type: String, required: true },
  kind: { type: String, enum: ['receive', 'issue', 'restore', 'transfer', 'reverse_receive'], required: true },
  document_type: String, document_id: String, line_id: String, ma_phieu: String, nguoi_tao_id: ref,
  allocations: [allocation], metadata: Schema.Types.Mixed }, { collection: 'fifo_movements', timestamps });
movementSchema.index({ cua_hang_id: 1, kho_id: 1, hang_hoa_id: 1, movement_key: 1 }, { unique: true });
movementSchema.index({ cua_hang_id: 1, kho_id: 1, hang_hoa_id: 1, line_id: 1, kind: 1 });
const reservationSchema = new Schema({ ...scope, owner: { type: String, required: true }, line_id: { type: String, required: true },
  ten_quy_cach: String, so_luong: { type: Number, default: 0 }, allocations: [allocation] }, { collection: 'fifo_reservations', timestamps });
reservationSchema.index({ owner: 1, line_id: 1, kho_id: 1, hang_hoa_id: 1 }, { unique: true });
reservationSchema.index({ cua_hang_id: 1, kho_id: 1, hang_hoa_id: 1 });
const requestSchema = new Schema({ cua_hang_id: { type: ref, required: true }, operation: { type: String, required: true },
  request_key: { type: String, required: true }, digest: { type: String, required: true }, document_id: String,
  result: Schema.Types.Mixed }, { collection: 'stock_requests', timestamps });
requestSchema.index({ cua_hang_id: 1, operation: 1, request_key: 1 }, { unique: true });
module.exports = {
  FifoSource: mongoose.models.FifoSource || mongoose.model('FifoSource', sourceSchema),
  FifoMovement: mongoose.models.FifoMovement || mongoose.model('FifoMovement', movementSchema),
  FifoReservation: mongoose.models.FifoReservation || mongoose.model('FifoReservation', reservationSchema),
  StockRequest: mongoose.models.StockRequest || mongoose.model('StockRequest', requestSchema)
};
