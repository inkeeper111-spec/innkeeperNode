import mongoose from 'mongoose';

const templateItemSchema = new mongoose.Schema({
  itemId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'RoomInventoryItem',
    required: true
  },
  itemNameSnapshot: {
    type: String,
    trim: true,
    default: ''
  },
  standardQuantity: {
    type: Number,
    required: true,
    min: 0
  }
}, { _id: false });

const templateVersionSnapshotSchema = new mongoose.Schema({
  version: { type: Number, required: true },
  items: [templateItemSchema],
  changedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  changeNotes: { type: String, trim: true, default: '' },
  changedAt: { type: Date, default: Date.now }
}, { _id: false });

const roomInventoryTemplateSchema = new mongoose.Schema({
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
  roomTypeId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'RoomType',
    required: true,
    index: true
  },
  name: {
    type: String,
    required: true,
    trim: true
  },
  description: {
    type: String,
    trim: true,
    default: ''
  },
  items: {
    type: [templateItemSchema],
    default: []
  },
  version: {
    type: Number,
    default: 1,
    min: 1
  },
  versionHistory: {
    type: [templateVersionSnapshotSchema],
    default: []
  },
  isActive: {
    type: Boolean,
    default: true,
    index: true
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

roomInventoryTemplateSchema.index({ hotelId: 1, roomTypeId: 1 }, { unique: true });

export const RoomInventoryTemplate =
  mongoose.models.RoomInventoryTemplate ||
  mongoose.model('RoomInventoryTemplate', roomInventoryTemplateSchema);
