import mongoose from 'mongoose';

export const ASSET_HISTORY_EVENTS = [
  'registered',
  'assigned',
  'transferred',
  'unassigned',
  'inspection',
  'condition_changed',
  'status_changed',
  'maintenance_started',
  'maintenance_completed',
  'repair_expense',
  'retired',
  'disposed'
];

const assetHistorySchema = new mongoose.Schema({
  hotelId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Hotel',
    required: true,
    index: true
  },
  assetId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Asset',
    required: true,
    index: true
  },
  eventType: {
    type: String,
    enum: ASSET_HISTORY_EVENTS,
    required: true,
    index: true
  },
  previousValue: {
    type: mongoose.Schema.Types.Mixed,
    default: null
  },
  newValue: {
    type: mongoose.Schema.Types.Mixed,
    default: null
  },
  roomId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Room',
    default: null
  },
  fromRoomId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Room',
    default: null
  },
  toRoomId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Room',
    default: null
  },
  relatedTicketId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'MaintenanceTicket',
    default: null
  },
  cost: {
    type: Number,
    min: 0,
    default: 0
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
  },
  eventDate: {
    type: Date,
    default: Date.now,
    index: true
  }
}, {
  timestamps: true
});

assetHistorySchema.index({ hotelId: 1, assetId: 1, eventDate: -1 });

export const AssetHistory =
  mongoose.models.AssetHistory ||
  mongoose.model('AssetHistory', assetHistorySchema);
