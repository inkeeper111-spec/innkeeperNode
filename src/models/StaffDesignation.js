import mongoose from 'mongoose';

const staffDesignationSchema = new mongoose.Schema({
  hotelId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Hotel',
    required: true,
    index: true
  },
  departmentId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'StaffDepartment',
    default: null,
    index: true
  },
  name: {
    type: String,
    required: true,
    trim: true,
    maxlength: 80
  },
  nameKey: {
    type: String,
    required: true,
    trim: true,
    lowercase: true
  },
  code: {
    type: String,
    required: true,
    trim: true,
    lowercase: true
  },
  isActive: {
    type: Boolean,
    default: true,
    index: true
  }
}, {
  timestamps: true
});

staffDesignationSchema.pre('validate', function normalizeKeys() {
  if (this.name) {
    this.nameKey = this.name.trim().toLocaleLowerCase();
    if (!this.code) this.code = this.nameKey.replace(/\s+/g, '_');
  }
});

staffDesignationSchema.index({ hotelId: 1, nameKey: 1 }, { unique: true });
staffDesignationSchema.index({ hotelId: 1, code: 1 }, { unique: true });

export const StaffDesignation =
  mongoose.models.StaffDesignation || mongoose.model('StaffDesignation', staffDesignationSchema);
