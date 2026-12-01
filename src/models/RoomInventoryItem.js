import mongoose from 'mongoose';

export const ROOM_INVENTORY_UNITS = [
  'Pieces',
  'Kilograms',
  'Grams',
  'Litres',
  'Millilitres',
  'Packs',
  'Boxes',
  'Bottles'
];

const roomInventoryItemSchema = new mongoose.Schema({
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
  itemName: {
    type: String,
    required: true,
    trim: true
  },
  itemCode: {
    type: String,
    required: true,
    uppercase: true,
    trim: true
  },
  categoryId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'RoomInventoryCategory',
    required: true,
    index: true
  },
  categoryName: {
    type: String,
    trim: true,
    default: ''
  },
  description: {
    type: String,
    trim: true,
    default: ''
  },
  baseUnit: {
    type: String,
    required: true,
    trim: true,
    default: 'Pieces'
  },
  purchaseUnit: {
    type: String,
    required: true,
    trim: true,
    default: 'Pieces'
  },
  unitConversion: {
    type: Number,
    required: true,
    min: 0.0001,
    default: 1
  },
  currentStock: {
    type: Number,
    required: true,
    min: 0,
    default: 0
  },
  minStockLevel: {
    type: Number,
    required: true,
    min: 0,
    default: 0
  },
  reorderLevel: {
    type: Number,
    required: true,
    min: 0,
    default: 0
  },
  maxStockLevel: {
    type: Number,
    min: 0,
    default: null
  },
  unitPurchasePrice: {
    type: Number,
    required: true,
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
  timestamps: true,
  optimisticConcurrency: true
});

roomInventoryItemSchema.index({ hotelId: 1, itemCode: 1 }, { unique: true });
roomInventoryItemSchema.index({ hotelId: 1, categoryId: 1, isActive: 1 });
roomInventoryItemSchema.index({ hotelId: 1, itemName: 1 });

export const RoomInventoryItem =
  mongoose.models.RoomInventoryItem ||
  mongoose.model('RoomInventoryItem', roomInventoryItemSchema);
