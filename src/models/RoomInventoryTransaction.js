import mongoose from 'mongoose';

export const ROOM_INVENTORY_TRANSACTION_TYPES = [
  'initial_allocation',
  'stock_replenishment',
  'consumption',
  'damage',
  'missing',
  'return',
  'adjustment',
  'transfer',
  'maintenance_spare_part'
];

const roomInventoryTransactionSchema = new mongoose.Schema({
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
  roomId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Room',
    default: null,
    index: true
  },
  targetRoomId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Room',
    default: null
  },
  itemId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'RoomInventoryItem',
    required: true,
    index: true
  },
  transactionType: {
    type: String,
    enum: ROOM_INVENTORY_TRANSACTION_TYPES,
    required: true,
    index: true
  },
  quantity: {
    type: Number,
    required: true
  },
  previousQuantity: {
    type: Number,
    required: true,
    min: 0
  },
  updatedQuantity: {
    type: Number,
    required: true,
    min: 0
  },
  reason: {
    type: String,
    trim: true,
    default: ''
  },
  staffId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true,
    index: true
  },
  referenceType: {
    type: String,
    enum: ['room_allocation', 'template_apply', 'inspection', 'maintenance', 'manual', 'stock_in'],
    default: 'manual'
  },
  referenceId: {
    type: mongoose.Schema.Types.ObjectId,
    default: null
  },
  idempotencyKey: {
    type: String,
    trim: true,
    default: undefined
  },
  transactionDate: {
    type: Date,
    default: Date.now,
    index: true
  }
}, {
  timestamps: true
});

// Prevent modification of immutable transaction records
roomInventoryTransactionSchema.pre('findOneAndUpdate', function () {
  throw new Error('Inventory transactions are immutable and cannot be modified.');
});
roomInventoryTransactionSchema.pre('updateOne', function () {
  throw new Error('Inventory transactions are immutable and cannot be modified.');
});

roomInventoryTransactionSchema.index({ hotelId: 1, transactionDate: -1 });
roomInventoryTransactionSchema.index({ hotelId: 1, roomId: 1, transactionDate: -1 });
roomInventoryTransactionSchema.index({ hotelId: 1, itemId: 1, transactionDate: -1 });
roomInventoryTransactionSchema.index(
  { hotelId: 1, idempotencyKey: 1 },
  { unique: true, partialFilterExpression: { idempotencyKey: { $type: 'string' } } }
);

export const RoomInventoryTransaction =
  mongoose.models.RoomInventoryTransaction ||
  mongoose.model('RoomInventoryTransaction', roomInventoryTransactionSchema);
