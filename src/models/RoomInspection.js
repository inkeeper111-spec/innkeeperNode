import mongoose from 'mongoose';

const inventoryCheckEntrySchema = new mongoose.Schema({
  itemId: { type: mongoose.Schema.Types.ObjectId, ref: 'RoomInventoryItem', required: true },
  itemName: { type: String, trim: true, default: '' },
  standardQuantity: { type: Number, min: 0, default: 0 },
  previousAvailable: { type: Number, min: 0, default: 0 },
  verifiedAvailable: { type: Number, min: 0, default: 0 },
  consumedQuantity: { type: Number, min: 0, default: 0 },
  damagedQuantity: { type: Number, min: 0, default: 0 },
  missingQuantity: { type: Number, min: 0, default: 0 },
  replenishedQuantity: { type: Number, min: 0, default: 0 },
  notes: { type: String, trim: true, default: '' }
}, { _id: false });

const assetCheckEntrySchema = new mongoose.Schema({
  assetId: { type: mongoose.Schema.Types.ObjectId, ref: 'Asset', required: true },
  assetCode: { type: String, trim: true, default: '' },
  assetName: { type: String, trim: true, default: '' },
  condition: {
    type: String,
    enum: ['excellent', 'good', 'fair', 'poor', 'damaged', 'non_functional'],
    default: 'good'
  },
  isDamaged: { type: Boolean, default: false },
  damageNotes: { type: String, trim: true, default: '' },
  createMaintenanceTicket: { type: Boolean, default: false },
  maintenanceTicketId: { type: mongoose.Schema.Types.ObjectId, ref: 'MaintenanceTicket', default: null }
}, { _id: false });

const checklistSchema = new mongoose.Schema({
  toiletriesVerified: { type: Boolean, default: false },
  linenVerified: { type: Boolean, default: false },
  minibarChecked: { type: Boolean, default: false },
  waterBottlesVerified: { type: Boolean, default: false },
  televisionInspected: { type: Boolean, default: false },
  acInspected: { type: Boolean, default: false },
  furnitureInspected: { type: Boolean, default: false },
  electricalInspected: { type: Boolean, default: false },
  missingDamagedReported: { type: Boolean, default: false }
}, { _id: false });

const roomInspectionSchema = new mongoose.Schema({
  hotelId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Hotel',
    required: true,
    index: true
  },
  propertyId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Property',
    default: null
  },
  housekeepingTaskId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'HousekeepingTask',
    default: null,
    index: true
  },
  roomId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Room',
    required: true,
    index: true
  },
  reservationId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Reservation',
    default: null
  },
  inspectionType: {
    type: String,
    enum: ['checkout', 'routine', 'deep_clean', 'audit'],
    default: 'checkout'
  },
  status: {
    type: String,
    enum: ['in_progress', 'submitted', 'verified', 'rejected'],
    default: 'in_progress',
    index: true
  },
  checklist: {
    type: checklistSchema,
    default: () => ({})
  },
  inventoryChecks: {
    type: [inventoryCheckEntrySchema],
    default: []
  },
  assetChecks: {
    type: [assetCheckEntrySchema],
    default: []
  },
  attachments: {
    type: [String],
    default: []
  },
  remarks: {
    type: String,
    trim: true,
    default: ''
  },
  supervisorRemarks: {
    type: String,
    trim: true,
    default: ''
  },
  inspectedBy: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true
  },
  submittedAt: {
    type: Date,
    default: null
  },
  verifiedBy: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    default: null
  },
  verifiedAt: {
    type: Date,
    default: null
  }
}, {
  timestamps: true
});

roomInspectionSchema.index({ hotelId: 1, roomId: 1, createdAt: -1 });

export const RoomInspection =
  mongoose.models.RoomInspection ||
  mongoose.model('RoomInspection', roomInspectionSchema);
