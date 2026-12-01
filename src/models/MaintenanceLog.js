import mongoose from 'mongoose';

const sparePartEntrySchema = new mongoose.Schema({
  inventoryItemId: { type: mongoose.Schema.Types.ObjectId, ref: 'RoomInventoryItem', default: null },
  partName: { type: String, trim: true, required: true },
  quantity: { type: Number, min: 0, default: 1 },
  unitPrice: { type: Number, min: 0, default: 0 }
}, { _id: false });

const maintenanceLogSchema = new mongoose.Schema({
  hotelId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Hotel',
    required: true,
    index: true
  },
  ticketId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'MaintenanceTicket',
    required: true,
    index: true
  },
  action: {
    type: String,
    enum: [
      'created',
      'status_changed',
      'assigned',
      'reassigned',
      'accepted',
      'rejected',
      'work_log',
      'expense_recorded',
      'verified',
      'reopened'
    ],
    required: true
  },
  previousStatus: {
    type: String,
    default: ''
  },
  newStatus: {
    type: String,
    default: ''
  },
  diagnosis: {
    type: String,
    trim: true,
    default: ''
  },
  workPerformed: {
    type: String,
    trim: true,
    default: ''
  },
  sparePartsUsed: {
    type: [sparePartEntrySchema],
    default: []
  },
  labourCharges: {
    type: Number,
    min: 0,
    default: 0
  },
  additionalExpenses: {
    type: Number,
    min: 0,
    default: 0
  },
  beforeImages: {
    type: [String],
    default: []
  },
  afterImages: {
    type: [String],
    default: []
  },
  completionNotes: {
    type: String,
    trim: true,
    default: ''
  },
  timeSpentMinutes: {
    type: Number,
    min: 0,
    default: 0
  },
  completionDate: {
    type: Date,
    default: null
  },
  notes: {
    type: String,
    trim: true,
    default: ''
  },
  performedBy: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true
  }
}, {
  timestamps: true
});

maintenanceLogSchema.index({ hotelId: 1, ticketId: 1, createdAt: -1 });

export const MaintenanceLog =
  mongoose.models.MaintenanceLog ||
  mongoose.model('MaintenanceLog', maintenanceLogSchema);
