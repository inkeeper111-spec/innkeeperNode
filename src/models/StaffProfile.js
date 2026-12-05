import mongoose from 'mongoose';

const staffDocumentSchema = new mongoose.Schema({
  name: { type: String, required: true, trim: true },
  type: { type: String, default: 'other', trim: true },
  url: { type: String, required: true },
  uploadedAt: { type: Date, default: Date.now }
}, { _id: true });

const staffProfileSchema = new mongoose.Schema({
  hotelId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Hotel',
    required: true,
    index: true
  },
  userId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true,
    index: true
  },
  employeeId: {
    type: String,
    required: true,
    trim: true
  },
  // Free-form string so custom departments work; seed known defaults in UI.
  department: {
    type: String,
    required: true,
    trim: true,
    default: 'front_desk'
  },
  designation: {
    type: String,
    required: true,
    trim: true,
    maxlength: 80
  },
  salary: {
    type: Number,
    default: 0
  },
  basicSalary: {
    type: Number,
    default: 0
  },
  allowances: {
    type: Number,
    default: 0
  },
  fixedDeductions: {
    type: Number,
    default: 0
  },
  joiningDate: {
    type: Date,
    required: true,
    default: Date.now
  },
  /** Default scheduled times applied when marking present (HH:mm). */
  defaultCheckInTime: {
    type: String,
    default: '',
    trim: true
  },
  defaultCheckOutTime: {
    type: String,
    default: '',
    trim: true
  },
  address: {
    type: String,
    default: '',
    trim: true,
    maxlength: 300
  },
  emergencyContact: {
    name: { type: String, default: '', trim: true },
    relation: { type: String, default: '', trim: true },
    phone: { type: String, default: '', trim: true }
  },
  bank: {
    accountName: { type: String, default: '', trim: true },
    accountNo: { type: String, default: '', trim: true },
    IFSC: { type: String, default: '', trim: true, uppercase: true }
  },
  documents: {
    type: [staffDocumentSchema],
    default: []
  },
  avatarUrl: {
    type: String,
    default: ''
  },
  resignationDate: {
    type: Date,
    default: null
  },
  terminationDate: {
    type: Date,
    default: null
  },
  terminationReason: {
    type: String,
    default: '',
    trim: true
  },
  status: {
    type: String,
    enum: ['active', 'inactive', 'on_leave', 'resigned', 'terminated'],
    default: 'active'
  }
}, {
  timestamps: true
});

staffProfileSchema.index({ hotelId: 1, employeeId: 1 }, { unique: true });

export const StaffProfile = mongoose.models.StaffProfile || mongoose.model('StaffProfile', staffProfileSchema);
