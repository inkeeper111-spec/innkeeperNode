import mongoose from 'mongoose';
import { PRIORITY } from '../config/constants.js';

const preventiveCompletionSchema = new mongoose.Schema({
  completedAt: { type: Date, default: Date.now },
  completedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  ticketId: { type: mongoose.Schema.Types.ObjectId, ref: 'MaintenanceTicket', default: null },
  notes: { type: String, trim: true, default: '' },
  cost: { type: Number, min: 0, default: 0 }
}, { _id: false });

const preventiveMaintenanceScheduleSchema = new mongoose.Schema({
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
  title: {
    type: String,
    required: true,
    trim: true
  },
  description: {
    type: String,
    trim: true,
    default: ''
  },
  category: {
    type: String,
    enum: [
      'electrical',
      'plumbing',
      'air_conditioning',
      'hvac',
      'furniture',
      'electronics',
      'painting',
      'cleaning',
      'general_maintenance',
      'fire_safety',
      'generator',
      'other'
    ],
    default: 'general_maintenance'
  },
  assetId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Asset',
    default: null,
    index: true
  },
  roomId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Room',
    default: null,
    index: true
  },
  frequencyDays: {
    type: Number,
    required: true,
    min: 1,
    default: 30
  },
  reminderDaysBefore: {
    type: Number,
    min: 0,
    default: 3
  },
  nextDueDate: {
    type: Date,
    required: true,
    index: true
  },
  lastCompletedDate: {
    type: Date,
    default: null
  },
  lastReminderSentAt: {
    type: Date,
    default: null
  },
  assignedTechnician: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    default: null
  },
  priority: {
    type: String,
    enum: Object.values(PRIORITY),
    default: PRIORITY.MEDIUM
  },
  isActive: {
    type: Boolean,
    default: true,
    index: true
  },
  completedHistory: {
    type: [preventiveCompletionSchema],
    default: []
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

preventiveMaintenanceScheduleSchema.index({ hotelId: 1, nextDueDate: 1, isActive: 1 });

export const PreventiveMaintenanceSchedule =
  mongoose.models.PreventiveMaintenanceSchedule ||
  mongoose.model('PreventiveMaintenanceSchedule', preventiveMaintenanceScheduleSchema);
