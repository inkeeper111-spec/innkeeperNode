import mongoose from 'mongoose';

export const ASSET_STATUSES = [
  'active',
  'under_maintenance',
  'damaged',
  'transferred',
  'retired',
  'disposed'
];

export const ASSET_CONDITIONS = [
  'excellent',
  'good',
  'fair',
  'poor',
  'damaged',
  'non_functional'
];

const attachmentSchema = new mongoose.Schema({
  filename: { type: String, trim: true, default: '' },
  originalName: { type: String, trim: true, default: '' },
  url: { type: String, trim: true, required: true },
  mimeType: { type: String, trim: true, default: '' },
  uploadedAt: { type: Date, default: Date.now }
}, { _id: false });

const assetSchema = new mongoose.Schema({
  hotelId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Hotel',
    required: true,
    index: true
  },
  propertyId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Property',
    default: null,
    index: true
  },
  assetCode: {
    type: String,
    required: true,
    uppercase: true,
    trim: true
  },
  name: {
    type: String,
    required: true,
    trim: true
  },
  categoryId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'AssetCategory',
    required: true,
    index: true
  },
  categoryName: {
    type: String,
    trim: true,
    default: ''
  },
  brand: {
    type: String,
    trim: true,
    default: ''
  },
  modelNumber: {
    type: String,
    trim: true,
    default: ''
  },
  serialNumber: {
    type: String,
    trim: true,
    default: ''
  },
  purchaseDate: {
    type: Date,
    default: null
  },
  purchaseCost: {
    type: Number,
    min: 0,
    default: 0
  },
  supplier: {
    type: String,
    trim: true,
    default: ''
  },
  vendorId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Vendor',
    default: null
  },
  warrantyStartDate: {
    type: Date,
    default: null
  },
  warrantyExpiryDate: {
    type: Date,
    default: null,
    index: true
  },
  expectedUsefulLifeMonths: {
    type: Number,
    min: 0,
    default: null
  },
  currentCondition: {
    type: String,
    enum: ASSET_CONDITIONS,
    default: 'good',
    index: true
  },
  assetLocation: {
    type: String,
    trim: true,
    default: 'Main Store'
  },
  assignedFloor: {
    type: String,
    trim: true,
    default: ''
  },
  assignedRoomId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Room',
    default: null,
    index: true
  },
  attachments: {
    type: [attachmentSchema],
    default: []
  },
  status: {
    type: String,
    enum: ASSET_STATUSES,
    default: 'active',
    index: true
  },
  totalRepairExpenditure: {
    type: Number,
    min: 0,
    default: 0
  },
  disposalInfo: {
    disposedAt: { type: Date, default: null },
    disposalMethod: { type: String, trim: true, default: '' },
    disposalReason: { type: String, trim: true, default: '' },
    salvageValue: { type: Number, min: 0, default: 0 },
    disposedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null }
  },
  notes: {
    type: String,
    trim: true,
    default: ''
  },
  createdBy: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    default: null
  },
  updatedBy: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    default: null
  }
}, {
  timestamps: true
});

assetSchema.index({ hotelId: 1, assetCode: 1 }, { unique: true });
assetSchema.index(
  { hotelId: 1, serialNumber: 1 },
  { unique: true, partialFilterExpression: { serialNumber: { $type: 'string', $gt: '' } } }
);
assetSchema.index({ hotelId: 1, status: 1, categoryId: 1 });
assetSchema.index({ hotelId: 1, assignedRoomId: 1, status: 1 });

export const Asset =
  mongoose.models.Asset ||
  mongoose.model('Asset', assetSchema);
