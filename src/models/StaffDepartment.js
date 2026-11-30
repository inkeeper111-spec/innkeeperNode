import mongoose from 'mongoose';

const staffDepartmentSchema = new mongoose.Schema({
  hotelId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Hotel',
    required: true,
    index: true
  },
  name: {
    type: String,
    required: true,
    trim: true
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

staffDepartmentSchema.pre('validate', function normalizeKeys() {
  if (this.name) {
    this.nameKey = this.name.trim().toLocaleLowerCase();
    if (!this.code) this.code = this.nameKey.replace(/\s+/g, '_');
  }
});

staffDepartmentSchema.index({ hotelId: 1, nameKey: 1 }, { unique: true });
staffDepartmentSchema.index({ hotelId: 1, code: 1 }, { unique: true });

export const StaffDepartment =
  mongoose.models.StaffDepartment || mongoose.model('StaffDepartment', staffDepartmentSchema);
