import mongoose from 'mongoose';

const amountItemSchema = new mongoose.Schema({
  type: { type: String, required: true },
  amount: { type: Number, required: true, min: 0 }
}, { _id: false });

export const PAYROLL_WORKFLOW_STATUSES = [
  'draft',
  'pending_approval',
  'approved',
  'rejected',
  'processing',
  'paid'
];

export const PAYMENT_STATUSES = ['unpaid', 'pending', 'paid', 'failed'];

const monthlyPayrollSchema = new mongoose.Schema({
  hotelId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Hotel',
    required: true,
    index: true
  },
  staffId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'StaffProfile',
    required: true,
    index: true
  },
  userId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true,
    index: true
  },
  monthYear: { type: String, required: true, index: true },
  present: { type: Number, default: 0 },
  leave: { type: Number, default: 0 },
  lop: { type: Number, default: 0 },
  weekOff: { type: Number, default: 0 },
  holiday: { type: Number, default: 0 },
  grossSalary: { type: Number, default: 0 },
  basicSalary: { type: Number, default: 0 },
  allowanceSalary: { type: Number, default: 0 },
  earnings: { type: [amountItemSchema], default: [] },
  deductions: { type: [amountItemSchema], default: [] },
  leaveDeduction: { type: Number, default: 0 },
  pf: { type: Number, default: 0 },
  esi: { type: Number, default: 0 },
  professionTax: { type: Number, default: 0 },
  advancePayment: { type: Number, default: 0 },
  netSalary: { type: Number, default: 0 },
  paySlip: { type: String, default: '' },
  isPeriodConfig: { type: Boolean, default: false },
  payrollPeriodStatus: {
    type: String,
    enum: ['active', 'inactive'],
    default: 'active'
  },
  /** Period / row workflow */
  workflowStatus: {
    type: String,
    enum: PAYROLL_WORKFLOW_STATUSES,
    default: 'draft'
  },
  rejectionReason: { type: String, default: '' },
  approvedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  approvedAt: { type: Date, default: null },
  submittedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  submittedAt: { type: Date, default: null },
  paidAt: { type: Date, default: null },
  paymentRef: { type: String, default: '' },
  paymentStatus: {
    type: String,
    enum: PAYMENT_STATUSES,
    default: 'unpaid'
  },
  idempotencyKey: { type: String, default: '' }
}, { timestamps: true });

monthlyPayrollSchema.index({ hotelId: 1, staffId: 1, monthYear: 1 }, { unique: true });
monthlyPayrollSchema.index({ hotelId: 1, monthYear: 1, isPeriodConfig: 1 });
monthlyPayrollSchema.index({ hotelId: 1, monthYear: 1, paymentStatus: 1 });
monthlyPayrollSchema.index(
  { hotelId: 1, monthYear: 1, idempotencyKey: 1 },
  { sparse: true }
);

export const MonthlyPayroll =
  mongoose.models.MonthlyPayroll ||
  mongoose.model('MonthlyPayroll', monthlyPayrollSchema);
