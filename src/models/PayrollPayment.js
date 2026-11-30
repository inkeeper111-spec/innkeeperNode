import mongoose from 'mongoose';

const payrollPaymentSchema = new mongoose.Schema({
  hotelId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Hotel',
    required: true,
    index: true
  },
  monthYear: { type: String, required: true, index: true },
  staffId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'StaffProfile',
    required: true,
    index: true
  },
  monthlyPayrollId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'MonthlyPayroll',
    required: true
  },
  amount: { type: Number, required: true, min: 0 },
  transactionRef: { type: String, required: true, index: true },
  status: {
    type: String,
    enum: ['pending', 'paid', 'failed'],
    default: 'paid'
  },
  failureReason: { type: String, default: '' },
  bank: {
    accountName: { type: String, default: '' },
    accountNo: { type: String, default: '' },
    IFSC: { type: String, default: '' }
  },
  idempotencyKey: { type: String, default: '' },
  paidAt: { type: Date, default: null },
  createdBy: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    default: null
  }
}, { timestamps: true });

payrollPaymentSchema.index(
  { hotelId: 1, monthYear: 1, staffId: 1, transactionRef: 1 },
  { unique: true }
);
payrollPaymentSchema.index(
  { hotelId: 1, idempotencyKey: 1 },
  { sparse: true, unique: true }
);

export const PayrollPayment =
  mongoose.models.PayrollPayment ||
  mongoose.model('PayrollPayment', payrollPaymentSchema);
