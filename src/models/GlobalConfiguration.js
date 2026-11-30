import mongoose from 'mongoose';

const globalConfigurationSchema = new mongoose.Schema({
  hotelId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Hotel',
    required: true,
    unique: true,
    index: true
  },
  attendanceCutoffDay: {
    type: Number,
    required: true,
    min: 1,
    max: 31
  },
  payrollCutoffDay: {
    type: Number,
    required: true,
    min: 1,
    max: 31
  },
  /** Optional working days override (0 = use calendar days in month) */
  workingDaysPerMonth: { type: Number, default: 0, min: 0, max: 31 },
  weeklyOffDays: { type: [String], default: [] },
  defaultOvertimeRate: { type: Number, default: 0, min: 0 },
  /** When true, process/pay blocked until period is approved */
  approvalRequired: { type: Boolean, default: true },
  /** Allow non-admin staff to download draft payslips */
  allowDraftPayslipView: { type: Boolean, default: false },
  paymentDate: { type: Number, default: null, min: 1, max: 31 },
  processingDate: { type: Number, default: null, min: 1, max: 31 }
}, { timestamps: true });

export const GlobalConfiguration =
  mongoose.models.GlobalConfiguration ||
  mongoose.model('GlobalConfiguration', globalConfigurationSchema);
