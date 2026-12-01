import mongoose from 'mongoose';

const maintenanceExpenseSchema = new mongoose.Schema({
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
  ticketId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'MaintenanceTicket',
    required: true,
    index: true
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
  expenseCategory: {
    type: String,
    enum: ['spare_parts', 'labour', 'vendor_service', 'consumables', 'equipment_rental', 'other'],
    default: 'spare_parts'
  },
  sparePart: {
    type: String,
    trim: true,
    default: ''
  },
  inventoryItemId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'RoomInventoryItem',
    default: null
  },
  inventoryTransactionId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'RoomInventoryTransaction',
    default: null
  },
  quantity: {
    type: Number,
    min: 0,
    default: 0
  },
  unitPrice: {
    type: Number,
    min: 0,
    default: 0
  },
  labourCost: {
    type: Number,
    min: 0,
    default: 0
  },
  otherExpenses: {
    type: Number,
    min: 0,
    default: 0
  },
  totalExpense: {
    type: Number,
    min: 0,
    default: 0
  },
  vendorDetails: {
    type: String,
    trim: true,
    default: ''
  },
  invoiceAttachment: {
    type: String,
    trim: true,
    default: ''
  },
  notes: {
    type: String,
    trim: true,
    default: ''
  },
  recordedBy: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true
  },
  expenseDate: {
    type: Date,
    default: Date.now,
    index: true
  }
}, {
  timestamps: true
});

maintenanceExpenseSchema.pre('validate', function computeTotal() {
  const partsCost = Number(this.quantity || 0) * Number(this.unitPrice || 0);
  this.totalExpense = Math.round((partsCost + Number(this.labourCost || 0) + Number(this.otherExpenses || 0)) * 100) / 100;
});

maintenanceExpenseSchema.index({ hotelId: 1, expenseDate: -1 });

export const MaintenanceExpense =
  mongoose.models.MaintenanceExpense ||
  mongoose.model('MaintenanceExpense', maintenanceExpenseSchema);
