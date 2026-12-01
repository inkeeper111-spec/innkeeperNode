import mongoose from 'mongoose';
import { MAINTENANCE_STATUS, PRIORITY } from '../config/constants.js';

const maintenanceTicketSchema = new mongoose.Schema({
  hotelId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Hotel',
    required: true,
    index: true
  },
  propertyId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Property',
    required: true,
    index: true
  },
  ticketNumber: {
    type: String,
    required: true,
    unique: true,
    index: true
  },
  roomId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Room'
  },
  roomNumber: String,
  floor: {
    type: String,
    default: ''
  },
  assetId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Asset',
    default: null,
    index: true
  },
  equipmentName: {
    type: String,
    default: ''
  },
  issueTitle: {
    type: String,
    trim: true,
    default: ''
  },
  category: {
    type: String,
    enum: [
      'plumbing', 'electrical', 'hvac', 'air_conditioning',
      'carpentry', 'furniture', 'appliances', 'electronics',
      'painting', 'cleaning', 'general_maintenance', 'other'
    ],
    default: 'general_maintenance'
  },
  issueDescription: {
    type: String,
    required: true
  },
  attachments: {
    type: [String],
    default: []
  },
  targetCompletionDate: {
    type: Date,
    default: null
  },
  preventiveScheduleId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'PreventiveMaintenanceSchedule',
    default: null
  },
  idempotencyKey: {
    type: String,
    trim: true,
    default: undefined
  },
  priority: {
    type: String,
    enum: Object.values(PRIORITY),
    default: PRIORITY.MEDIUM
  },
  status: {
    type: String,
    enum: Object.values(MAINTENANCE_STATUS),
    default: MAINTENANCE_STATUS.OPEN,
    index: true
  },
  reportedBy: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User'
  },
  assignedTechnician: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User'
  },
  assignedBy: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    default: null
  },
  assignedAt: Date,
  assignmentStatus: {
    type: String,
    enum: ['pending', 'accepted', 'rejected'],
    default: 'pending'
  },
  acceptedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  acceptedAt: Date,
  rejectionReason: { type: String, default: '' },
  rejectedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  rejectedAt: Date,
  assignmentHistory: [{
    action: { type: String, enum: ['assigned', 'accepted', 'rejected', 'reassigned'], required: true },
    actorId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    assignedTo: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    previousAssignee: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    timestamp: { type: Date, required: true },
    reason: { type: String, default: '' }
  }],
  technicianName: String,
  estimatedCost: {
    type: Number,
    default: 0
  },
  actualCost: {
    type: Number,
    default: 0
  },
  materialsUsed: {
    type: String,
    default: ''
  },
  resolutionNotes: {
    type: String,
    default: ''
  },
  takesRoomOutOfService: {
    type: Boolean,
    default: false
  },
  roomOutOfOrderReason: {
    type: String,
    trim: true,
    default: ''
  },
  roomOutOfServiceMode: {
    type: String,
    enum: ['', 'out_of_order', 'out_of_service'],
    default: ''
  },
  verifiedBy: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    default: null
  },
  verifiedAt: Date,
  verificationNotes: {
    type: String,
    trim: true,
    default: ''
  },
  reopenCount: {
    type: Number,
    default: 0
  },
  reopenReason: {
    type: String,
    trim: true,
    default: ''
  },
  totalExpense: {
    type: Number,
    min: 0,
    default: 0
  },
  resolvedAt: Date,
  closedAt: Date,
  completedAt: Date
}, {
  timestamps: true,
  optimisticConcurrency: true
});

maintenanceTicketSchema.index(
  { hotelId: 1, idempotencyKey: 1 },
  { unique: true, partialFilterExpression: { idempotencyKey: { $type: 'string' } } }
);

export const MaintenanceTicket = mongoose.models.MaintenanceTicket || mongoose.model('MaintenanceTicket', maintenanceTicketSchema);
