import mongoose from 'mongoose';

const roomInventorySchema = new mongoose.Schema({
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
  roomId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Room',
    required: true,
    index: true
  },
  itemId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'RoomInventoryItem',
    required: true,
    index: true
  },
  templateId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'RoomInventoryTemplate',
    default: null
  },
  standardQuantity: {
    type: Number,
    required: true,
    min: 0,
    default: 0
  },
  availableQuantity: {
    type: Number,
    required: true,
    min: 0,
    default: 0
  },
  consumedQuantity: {
    type: Number,
    required: true,
    min: 0,
    default: 0
  },
  damagedQuantity: {
    type: Number,
    required: true,
    min: 0,
    default: 0
  },
  missingQuantity: {
    type: Number,
    required: true,
    min: 0,
    default: 0
  },
  isOverride: {
    type: Boolean,
    default: false
  },
  lastReplenishedAt: {
    type: Date,
    default: null
  },
  inventoryStatus: {
    type: String,
    enum: ['optimal', 'low', 'replenishment_pending', 'critical'],
    default: 'optimal',
    index: true
  },
  updatedBy: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    default: null
  }
}, {
  timestamps: true,
  optimisticConcurrency: true
});

roomInventorySchema.pre('save', function computeStatus() {
  if (this.availableQuantity <= 0 && this.standardQuantity > 0) {
    this.inventoryStatus = 'critical';
  } else if (this.availableQuantity < this.standardQuantity) {
    this.inventoryStatus = this.damagedQuantity > 0 || this.missingQuantity > 0
      ? 'replenishment_pending'
      : 'low';
  } else {
    this.inventoryStatus = 'optimal';
  }
});

roomInventorySchema.index({ hotelId: 1, roomId: 1, itemId: 1 }, { unique: true });
roomInventorySchema.index({ hotelId: 1, inventoryStatus: 1 });

export const RoomInventory =
  mongoose.models.RoomInventory ||
  mongoose.model('RoomInventory', roomInventorySchema);
