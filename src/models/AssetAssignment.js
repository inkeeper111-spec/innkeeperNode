import mongoose from 'mongoose';
import { ASSET_CONDITIONS } from './Asset.js';

const assetAssignmentSchema = new mongoose.Schema({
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
  assetId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Asset',
    required: true,
    index: true
  },
  roomId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Room',
    required: true,
    index: true
  },
  roomNumberSnapshot: {
    type: String,
    trim: true,
    default: ''
  },
  floorSnapshot: {
    type: String,
    trim: true,
    default: ''
  },
  assignedAt: {
    type: Date,
    default: Date.now,
    index: true
  },
  assignedBy: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true
  },
  unassignedAt: {
    type: Date,
    default: null
  },
  unassignedBy: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    default: null
  },
  conditionAtAssignment: {
    type: String,
    enum: ASSET_CONDITIONS,
    default: 'good'
  },
  conditionAtUnassignment: {
    type: String,
    enum: [...ASSET_CONDITIONS, ''],
    default: ''
  },
  reason: {
    type: String,
    trim: true,
    default: ''
  },
  isActive: {
    type: Boolean,
    default: true,
    index: true
  }
}, {
  timestamps: true
});

// Guarantee an asset cannot have two conflicting active room assignments simultaneously
assetAssignmentSchema.index(
  { hotelId: 1, assetId: 1, isActive: 1 },
  { unique: true, partialFilterExpression: { isActive: true } }
);
assetAssignmentSchema.index({ hotelId: 1, roomId: 1, isActive: 1 });

export const AssetAssignment =
  mongoose.models.AssetAssignment ||
  mongoose.model('AssetAssignment', assetAssignmentSchema);
