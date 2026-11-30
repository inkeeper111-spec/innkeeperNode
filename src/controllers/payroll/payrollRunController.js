import dayjs from 'dayjs';
import ejs from 'ejs';
import path from 'path';
import { fileURLToPath } from 'url';
import ExcelJS from 'exceljs';
import puppeteer from 'puppeteer';
import { MonthlyPayroll } from '../../models/MonthlyPayroll.js';
import { PayrollPayment } from '../../models/PayrollPayment.js';
import { StaffSalary } from '../../models/StaffSalary.js';
import { StaffProfile } from '../../models/StaffProfile.js';
import { Hotel } from '../../models/Hotel.js';
import { GlobalConfiguration } from '../../models/GlobalConfiguration.js';
import {
  PayrollExportConfig,
  DEFAULT_EXPORT_FIELDS
} from '../../models/PayrollExportConfig.js';
import {
  runMonthlyPayroll,
  getPreviousSixMonthData,
  getPeriodConfig,
  pickEffectiveSalary
} from '../../services/payroll/payrollProcess.js';
import { getCutoffStatus } from '../../services/payroll/cutoff.js';
import { SalaryAttendance } from '../../models/SalaryAttendance.js';
import { validateBankDetails } from '../../services/payroll/payrollFormulas.js';
import { generateReference } from '../../utils/reference.js';
import { logAudit } from '../../services/auditService.js';
import { ROLES } from '../../config/constants.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const AUDIT_ENTITY = 'MonthlyPayroll';

async function auditTransition(req, action, monthYear, details = {}) {
  await logAudit({
    hotelId: req.hotelId,
    action,
    entity: AUDIT_ENTITY,
    entityId: monthYear,
    details: { monthYear, ...details },
    req
  });
}

async function requirePeriodRows(hotelId, monthYear) {
  const period = await getPeriodConfig(hotelId, monthYear);
  if (!period) {
    const err = new Error(`No payroll period found for ${monthYear}. Generate payroll first.`);
    err.statusCode = 404;
    throw err;
  }
  const count = await MonthlyPayroll.countDocuments({
    hotelId,
    monthYear,
    isPeriodConfig: false
  });
  if (!count) {
    const err = new Error(`No payroll records for ${monthYear}. Generate payroll first.`);
    err.statusCode = 404;
    throw err;
  }
  return period;
}

export const monthlyPayrollProcess = async (req, res, next) => {
  try {
    const { monthYear, staffIds, department, forceRegenerate } = req.body;
    if (!monthYear) {
      return res.status(400).json({ success: false, message: 'monthYear is required.' });
    }
    const result = await runMonthlyPayroll({
      hotelId: req.hotelId,
      monthYear,
      userId: req.user._id,
      staffIds,
      department,
      forceRegenerate: !!forceRegenerate
    });
    await auditTransition(req, 'payroll.generate', monthYear, {
      processed: result.processed,
      warnings: result.warnings?.length || 0
    });
    res.json({
      success: true,
      message: `Payroll processed for ${result.processed} staff.`,
      data: result
    });
  } catch (err) {
    if (err.statusCode) {
      return res.status(err.statusCode).json({
        success: false,
        message: err.message,
        code: err.code,
        warnings: err.warnings
      });
    }
    next(err);
  }
};

export const submitPayroll = async (req, res, next) => {
  try {
    const { monthYear } = req.body;
    if (!monthYear) {
      return res.status(400).json({ success: false, message: 'monthYear is required.' });
    }
    const period = await requirePeriodRows(req.hotelId, monthYear);

    if (period.workflowStatus === 'pending_approval') {
      return res.json({
        success: true,
        message: 'Payroll already pending approval.',
        data: period
      });
    }
    if (!['draft', 'rejected'].includes(period.workflowStatus || 'draft')) {
      return res.status(400).json({
        success: false,
        message: `Cannot submit payroll in status ${period.workflowStatus}.`
      });
    }

    period.workflowStatus = 'pending_approval';
    period.submittedBy = req.user._id;
    period.submittedAt = new Date();
    period.rejectionReason = '';
    await period.save();

    await MonthlyPayroll.updateMany(
      { hotelId: req.hotelId, monthYear, isPeriodConfig: false },
      { workflowStatus: 'pending_approval' }
    );

    await auditTransition(req, 'payroll.submit', monthYear);
    res.json({ success: true, message: 'Payroll submitted for approval.', data: period });
  } catch (err) {
    if (err.statusCode) {
      return res.status(err.statusCode).json({ success: false, message: err.message });
    }
    next(err);
  }
};

export const approvePayroll = async (req, res, next) => {
  try {
    const { monthYear } = req.body;
    if (!monthYear) {
      return res.status(400).json({ success: false, message: 'monthYear is required.' });
    }
    const period = await requirePeriodRows(req.hotelId, monthYear);

    // Idempotent
    if (period.workflowStatus === 'approved' || period.workflowStatus === 'processing' || period.workflowStatus === 'paid') {
      return res.json({
        success: true,
        message: 'Payroll already approved.',
        data: period
      });
    }
    if (period.workflowStatus !== 'pending_approval') {
      return res.status(400).json({
        success: false,
        message: `Cannot approve payroll in status ${period.workflowStatus}. Submit first.`
      });
    }

    period.workflowStatus = 'approved';
    period.approvedBy = req.user._id;
    period.approvedAt = new Date();
    period.rejectionReason = '';
    await period.save();

    await MonthlyPayroll.updateMany(
      { hotelId: req.hotelId, monthYear, isPeriodConfig: false },
      { workflowStatus: 'approved' }
    );

    await auditTransition(req, 'payroll.approve', monthYear, { approvedBy: req.user._id });
    res.json({ success: true, message: 'Payroll approved.', data: period });
  } catch (err) {
    if (err.statusCode) {
      return res.status(err.statusCode).json({ success: false, message: err.message });
    }
    next(err);
  }
};

export const rejectPayroll = async (req, res, next) => {
  try {
    const { monthYear, reason, rejectionReason } = req.body;
    if (!monthYear) {
      return res.status(400).json({ success: false, message: 'monthYear is required.' });
    }
    const why = String(reason || rejectionReason || '').trim();
    if (!why) {
      return res.status(400).json({ success: false, message: 'Rejection reason is required.' });
    }
    const period = await requirePeriodRows(req.hotelId, monthYear);

    if (period.workflowStatus === 'rejected') {
      return res.json({
        success: true,
        message: 'Payroll already rejected.',
        data: period
      });
    }
    if (period.workflowStatus !== 'pending_approval') {
      return res.status(400).json({
        success: false,
        message: `Cannot reject payroll in status ${period.workflowStatus}.`
      });
    }

    period.workflowStatus = 'rejected';
    period.rejectionReason = why;
    await period.save();

    await MonthlyPayroll.updateMany(
      { hotelId: req.hotelId, monthYear, isPeriodConfig: false },
      { workflowStatus: 'rejected', rejectionReason: why }
    );

    await auditTransition(req, 'payroll.reject', monthYear, { reason: why });
    res.json({ success: true, message: 'Payroll rejected.', data: period });
  } catch (err) {
    if (err.statusCode) {
      return res.status(err.statusCode).json({ success: false, message: err.message });
    }
    next(err);
  }
};

export const reprocessPayroll = async (req, res, next) => {
  try {
    const { monthYear } = req.body;
    if (!monthYear) {
      return res.status(400).json({ success: false, message: 'monthYear is required.' });
    }
    const period = await getPeriodConfig(req.hotelId, monthYear);
    const status = period?.workflowStatus || 'draft';
    if (!['draft', 'rejected'].includes(status)) {
      return res.status(400).json({
        success: false,
        message: `Cannot reprocess payroll in status ${status}.`
      });
    }

    const result = await runMonthlyPayroll({
      hotelId: req.hotelId,
      monthYear,
      userId: req.user._id,
      forceRegenerate: true
    });
    await auditTransition(req, 'payroll.reprocess', monthYear, { processed: result.processed });
    res.json({
      success: true,
      message: 'Payroll regenerated as draft.',
      data: result
    });
  } catch (err) {
    if (err.statusCode) {
      return res.status(err.statusCode).json({
        success: false,
        message: err.message,
        code: err.code,
        warnings: err.warnings
      });
    }
    next(err);
  }
};

export const processPayroll = async (req, res, next) => {
  try {
    const { monthYear } = req.body;
    if (!monthYear) {
      return res.status(400).json({ success: false, message: 'monthYear is required.' });
    }
    const period = await requirePeriodRows(req.hotelId, monthYear);
    const config = await GlobalConfiguration.findOne({ hotelId: req.hotelId });

    if (period.workflowStatus === 'processing' || period.workflowStatus === 'paid') {
      return res.json({
        success: true,
        message: 'Payroll already in processing/paid state.',
        data: period
      });
    }

    const approvalRequired = config?.approvalRequired !== false;
    if (approvalRequired && period.workflowStatus !== 'approved') {
      return res.status(400).json({
        success: false,
        message: 'Payroll must be approved before processing.',
        code: 'APPROVAL_REQUIRED'
      });
    }
    if (!approvalRequired && !['approved', 'draft', 'pending_approval'].includes(period.workflowStatus)) {
      return res.status(400).json({
        success: false,
        message: `Cannot process payroll in status ${period.workflowStatus}.`
      });
    }

    period.workflowStatus = 'processing';
    await period.save();
    await MonthlyPayroll.updateMany(
      { hotelId: req.hotelId, monthYear, isPeriodConfig: false },
      { workflowStatus: 'processing' }
    );

    await auditTransition(req, 'payroll.process', monthYear);
    res.json({ success: true, message: 'Payroll moved to processing.', data: period });
  } catch (err) {
    if (err.statusCode) {
      return res.status(err.statusCode).json({ success: false, message: err.message });
    }
    next(err);
  }
};

export const payPayroll = async (req, res, next) => {
  try {
    const { monthYear, staffId } = req.body;
    if (!monthYear) {
      return res.status(400).json({ success: false, message: 'monthYear is required.' });
    }
    const period = await requirePeriodRows(req.hotelId, monthYear);

    if (!['processing', 'approved', 'paid'].includes(period.workflowStatus)) {
      return res.status(400).json({
        success: false,
        message: 'Payroll must be approved or processing before payment.',
        code: 'NOT_READY_FOR_PAYMENT'
      });
    }

    const idempotencyKey = req.get('Idempotency-Key') || req.body.idempotencyKey || '';

    if (idempotencyKey) {
      const existingPay = await PayrollPayment.findOne({
        hotelId: req.hotelId,
        idempotencyKey
      });
      if (existingPay) {
        return res.json({
          success: true,
          message: 'Payment already recorded (idempotent).',
          data: {
            payments: [existingPay],
            period,
            idempotent: true
          }
        });
      }
    }

    const filter = {
      hotelId: req.hotelId,
      monthYear,
      isPeriodConfig: false
    };
    if (staffId) filter.staffId = staffId;

    const rows = await MonthlyPayroll.find(filter);
    if (!rows.length) {
      return res.status(404).json({ success: false, message: 'No payroll rows to pay.' });
    }

    // Already fully paid + same period paymentRef → idempotent
    const allPaid = rows.every((r) => r.paymentStatus === 'paid' && r.paymentRef);
    if (allPaid && !staffId) {
      return res.json({
        success: true,
        message: 'Payroll already paid.',
        data: {
          payments: await PayrollPayment.find({ hotelId: req.hotelId, monthYear }),
          period,
          idempotent: true
        }
      });
    }

    const monthEnd = dayjs(`${monthYear}-01`).endOf('month').toDate();
    const salaries = await StaffSalary.find({
      hotelId: req.hotelId,
      staffId: { $in: rows.map((r) => r.staffId) },
      isActive: true
    }).lean();

    const payments = [];
    const blocked = [];

    for (const row of rows) {
      if (row.paymentStatus === 'paid' && row.paymentRef) {
        payments.push({
          staffId: row.staffId,
          status: 'paid',
          transactionRef: row.paymentRef,
          amount: row.netSalary,
          idempotent: true
        });
        continue;
      }

      const sal = pickEffectiveSalary(salaries, row.staffId, monthEnd);
      const bankCheck = validateBankDetails(sal?.bank);
      if (!bankCheck.ok) {
        blocked.push({
          staffId: row.staffId,
          message: bankCheck.message
        });
        continue;
      }

      const transactionRef = generateReference('PAY');
      const payment = await PayrollPayment.create({
        hotelId: req.hotelId,
        monthYear,
        staffId: row.staffId,
        monthlyPayrollId: row._id,
        amount: row.netSalary,
        transactionRef,
        status: 'paid',
        bank: {
          accountName: sal.bank.accountName || '',
          accountNo: bankCheck.accountNo,
          IFSC: bankCheck.IFSC
        },
        idempotencyKey: idempotencyKey || undefined,
        paidAt: new Date(),
        createdBy: req.user._id
      });

      row.paymentStatus = 'paid';
      row.paymentRef = transactionRef;
      row.paidAt = payment.paidAt;
      row.workflowStatus = 'paid';
      await row.save();
      payments.push(payment);
    }

    if (blocked.length && !payments.filter((p) => !p.idempotent).length) {
      return res.status(400).json({
        success: false,
        message: 'Payment blocked due to missing or invalid bank details.',
        code: 'BANK_INVALID',
        blocked
      });
    }

    if (blocked.length) {
      // Partial success
      await auditTransition(req, 'payroll.pay.partial', monthYear, {
        paid: payments.length,
        blocked: blocked.length
      });
      return res.status(200).json({
        success: true,
        message: 'Partial payment completed. Some staff blocked.',
        data: { payments, blocked, period }
      });
    }

    const remaining = await MonthlyPayroll.countDocuments({
      hotelId: req.hotelId,
      monthYear,
      isPeriodConfig: false,
      paymentStatus: { $ne: 'paid' }
    });

    if (remaining === 0) {
      period.workflowStatus = 'paid';
      period.paidAt = new Date();
      period.paymentRef = payments[0]?.transactionRef || period.paymentRef || generateReference('PAY');
      await period.save();
    } else if (period.workflowStatus !== 'processing') {
      period.workflowStatus = 'processing';
      await period.save();
    }

    await auditTransition(req, 'payroll.pay', monthYear, {
      count: payments.length,
      paymentRef: period.paymentRef
    });

    res.json({
      success: true,
      message: 'Salary payment recorded.',
      data: { payments, period, blocked }
    });
  } catch (err) {
    if (err.code === 11000) {
      return res.json({
        success: true,
        message: 'Payment already recorded (duplicate key).',
        data: { idempotent: true }
      });
    }
    if (err.statusCode) {
      return res.status(err.statusCode).json({ success: false, message: err.message });
    }
    next(err);
  }
};

export const updatePayrollEarnings = async (req, res, next) => {
  try {
    const { monthYear, staffId, earnings, deductions, override } = req.body;
    if (!monthYear || !staffId) {
      return res.status(400).json({ success: false, message: 'monthYear and staffId are required.' });
    }
    const period = await getPeriodConfig(req.hotelId, monthYear);
    const locked = ['approved', 'paid', 'processing'].includes(period?.workflowStatus);
    if (locked && !override) {
      return res.status(403).json({
        success: false,
        message: 'Cannot edit earnings when payroll is approved/paid unless override is set.'
      });
    }

    const row = await MonthlyPayroll.findOne({
      hotelId: req.hotelId,
      monthYear,
      staffId,
      isPeriodConfig: false
    });
    if (!row) {
      return res.status(404).json({ success: false, message: 'Payroll row not found.' });
    }
    if (earnings) row.earnings = earnings;
    if (deductions) row.deductions = deductions;

    const earnTotal = (row.earnings || []).reduce((s, e) => s + (Number(e.amount) || 0), 0);
    const dedTotal = (row.deductions || []).reduce((s, d) => s + (Number(d.amount) || 0), 0);
    row.grossSalary = Math.max(row.grossSalary || 0, earnTotal);
    row.netSalary = Math.max(
      0,
      (row.grossSalary || 0)
        - (row.pf || 0) - (row.esi || 0) - (row.professionTax || 0)
        - dedTotal - (row.advancePayment || 0)
    );
    await row.save();
    await auditTransition(req, 'payroll.edit', monthYear, { staffId, override: !!override });
    res.json({ success: true, message: 'Payroll row updated.', data: row });
  } catch (err) {
    next(err);
  }
};

export const getPayrollDetails = async (req, res, next) => {
  try {
    const { monthYear, department, staffId, paymentStatus } = req.query;
    if (!monthYear) {
      return res.status(400).json({ success: false, message: 'monthYear is required.' });
    }
    const cutoff = await getCutoffStatus(req.hotelId, monthYear, 'payroll');
    const period = await MonthlyPayroll.findOne({
      hotelId: req.hotelId,
      monthYear,
      isPeriodConfig: true
    });

    const filter = {
      hotelId: req.hotelId,
      monthYear,
      isPeriodConfig: false
    };
    if (staffId) filter.staffId = staffId;
    if (paymentStatus) filter.paymentStatus = paymentStatus;

    let records = await MonthlyPayroll.find(filter)
      .populate('staffId')
      .populate('userId', 'name email');

    if (department) {
      records = records.filter(
        (r) => String(r.staffId?.department || '') === String(department)
      );
    }

    res.json({
      success: true,
      data: {
        monthYear,
        periodStatus: period?.payrollPeriodStatus || 'active',
        workflowStatus: period?.workflowStatus || 'draft',
        rejectionReason: period?.rejectionReason || '',
        approvedBy: period?.approvedBy,
        approvedAt: period?.approvedAt,
        submittedBy: period?.submittedBy,
        submittedAt: period?.submittedAt,
        paidAt: period?.paidAt,
        paymentRef: period?.paymentRef || '',
        cutoff,
        records,
        summary: {
          staffCount: records.length,
          totalGross: records.reduce((s, r) => s + (r.grossSalary || 0), 0),
          totalNet: records.reduce((s, r) => s + (r.netSalary || 0), 0),
          totalPf: records.reduce((s, r) => s + (r.pf || 0), 0),
          totalEsi: records.reduce((s, r) => s + (r.esi || 0), 0),
          totalAdvance: records.reduce((s, r) => s + (r.advancePayment || 0), 0)
        }
      }
    });
  } catch (err) {
    next(err);
  }
};

export const getPayrollByStaff = async (req, res, next) => {
  try {
    const { staffId, monthYear } = req.query;
    const filter = { hotelId: req.hotelId, isPeriodConfig: false };
    if (staffId) filter.staffId = staffId;
    if (monthYear) filter.monthYear = monthYear;
    const data = await MonthlyPayroll.find(filter)
      .populate('staffId')
      .populate('userId', 'name email')
      .sort({ monthYear: -1 });
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
};

export const updatePayrollPeriodStatus = async (req, res, next) => {
  try {
    const { monthYear, payrollPeriodStatus } = req.body;
    if (!monthYear || !['active', 'inactive'].includes(payrollPeriodStatus)) {
      return res.status(400).json({
        success: false,
        message: 'monthYear and payrollPeriodStatus (active|inactive) required.'
      });
    }
    const period = await MonthlyPayroll.findOneAndUpdate(
      { hotelId: req.hotelId, monthYear, isPeriodConfig: true },
      {
        hotelId: req.hotelId,
        staffId: req.hotelId,
        userId: req.hotelId,
        monthYear,
        isPeriodConfig: true,
        payrollPeriodStatus,
        netSalary: 0,
        grossSalary: 0
      },
      { upsert: true, new: true }
    );
    res.json({ success: true, message: 'Period status updated.', data: period });
  } catch (err) {
    next(err);
  }
};

export const previousSixMonthData = async (req, res, next) => {
  try {
    const data = await getPreviousSixMonthData(req.hotelId);
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
};

export const getPayrollExportConfig = async (req, res, next) => {
  try {
    let config = await PayrollExportConfig.findOne({ hotelId: req.hotelId });
    if (!config) {
      config = await PayrollExportConfig.create({
        hotelId: req.hotelId,
        fields: DEFAULT_EXPORT_FIELDS,
        fileType: 'excel',
        isWithoutHeader: false
      });
    }
    res.json({ success: true, data: config });
  } catch (err) {
    next(err);
  }
};

export const upsertPayrollExportConfig = async (req, res, next) => {
  try {
    const config = await PayrollExportConfig.findOneAndUpdate(
      { hotelId: req.hotelId },
      {
        hotelId: req.hotelId,
        fields: req.body.fields || DEFAULT_EXPORT_FIELDS,
        fileType: req.body.fileType || 'excel',
        format: req.body.format || 'standard',
        isWithoutHeader: !!req.body.isWithoutHeader
      },
      { upsert: true, new: true }
    );
    res.json({ success: true, message: 'Export configuration saved.', data: config });
  } catch (err) {
    next(err);
  }
};

async function buildExportRows(hotelId, { monthYear, department, staffId, paymentStatus }) {
  const filter = {
    hotelId,
    monthYear,
    isPeriodConfig: false
  };
  if (staffId) filter.staffId = staffId;
  if (paymentStatus) filter.paymentStatus = paymentStatus;

  let records = await MonthlyPayroll.find(filter)
    .populate('staffId')
    .populate('userId', 'name email');

  if (department) {
    records = records.filter(
      (r) => String(r.staffId?.department || '') === String(department)
    );
  }

  const salaries = await StaffSalary.find({ hotelId });
  const monthEnd = dayjs(`${monthYear}-01`).endOf('month').toDate();

  return records.map((r) => {
    const sal = pickEffectiveSalary(salaries, r.staffId?._id || r.staffId, monthEnd);
    return {
      employeeId: r.staffId?.employeeId || '',
      name: r.userId?.name || '',
      department: r.staffId?.department || '',
      monthYear: r.monthYear,
      present: r.present,
      leave: r.leave,
      lop: r.lop,
      weekOff: r.weekOff,
      holiday: r.holiday,
      grossSalary: r.grossSalary,
      basicSalary: r.basicSalary,
      allowanceSalary: r.allowanceSalary,
      pf: r.pf,
      esi: r.esi,
      professionTax: r.professionTax,
      advancePayment: r.advancePayment,
      netSalary: r.netSalary,
      paymentStatus: r.paymentStatus || 'unpaid',
      paymentRef: r.paymentRef || '',
      accountNo: sal?.bank?.accountNo || '',
      IFSC: sal?.bank?.IFSC || '',
      accountName: sal?.bank?.accountName || '',
      earnings: r.earnings,
      deductions: r.deductions,
      leaveDeduction: r.leaveDeduction
    };
  });
}

export const downloadPayrollExcel = async (req, res, next) => {
  try {
    const { monthYear, department, staffId, paymentStatus, fileType } = req.body || {};
    if (!monthYear) {
      return res.status(400).json({ success: false, message: 'monthYear is required.' });
    }
    let config = await PayrollExportConfig.findOne({ hotelId: req.hotelId });
    if (!config) {
      config = { fields: DEFAULT_EXPORT_FIELDS, fileType: 'excel', isWithoutHeader: false };
    }
    const rows = await buildExportRows(req.hotelId, {
      monthYear, department, staffId, paymentStatus
    });
    const fields = (config.fields || DEFAULT_EXPORT_FIELDS)
      .filter((f) => f.isActive !== false)
      .sort((a, b) => (a.order || 0) - (b.order || 0));

    const exportType = fileType || config.fileType || 'excel';

    if (exportType === 'txt') {
      const lines = [];
      if (!config.isWithoutHeader) lines.push(fields.map((f) => f.label).join('\t'));
      for (const row of rows) {
        lines.push(fields.map((f) => row[f.key] ?? '').join('\t'));
      }
      res.setHeader('Content-Type', 'text/plain');
      res.setHeader('Content-Disposition', `attachment; filename=payroll-${monthYear}.txt`);
      return res.send(lines.join('\n'));
    }

    if (exportType === 'pdf') {
      const html = `
        <html><head><style>
          body{font-family:Arial;font-size:11px}
          table{border-collapse:collapse;width:100%}
          th,td{border:1px solid #ccc;padding:4px;text-align:left}
        </style></head><body>
        <h2>Payroll Register ${monthYear}</h2>
        <table>
          <thead><tr>${fields.map((f) => `<th>${f.label}</th>`).join('')}</tr></thead>
          <tbody>
            ${rows.length
    ? rows.map((row) => `<tr>${fields.map((f) => `<td>${row[f.key] ?? ''}</td>`).join('')}</tr>`).join('')
    : `<tr><td colspan="${fields.length}">No records</td></tr>`}
          </tbody>
        </table></body></html>`;
      const browser = await puppeteer.launch({
        headless: true,
        args: ['--no-sandbox', '--disable-setuid-sandbox']
      });
      try {
        const page = await browser.newPage();
        await page.setContent(html, { waitUntil: 'networkidle0' });
        const pdf = await page.pdf({ format: 'A4', landscape: true, printBackground: true });
        res.setHeader('Content-Type', 'application/pdf');
        res.setHeader('Content-Disposition', `attachment; filename=payroll-${monthYear}.pdf`);
        return res.send(Buffer.from(pdf));
      } finally {
        await browser.close();
      }
    }

    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Payroll');
    ws.columns = fields.map((f) => ({ header: f.label, key: f.key, width: 14 }));
    if (config.isWithoutHeader) {
      ws.spliceRows(1, 1);
    }
    // Empty filter → headers only (no 500)
    rows.forEach((row) => ws.addRow(row));
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename=payroll-${monthYear}.xlsx`);
    await wb.xlsx.write(res);
    res.end();
  } catch (err) {
    next(err);
  }
};

export const downloadPayrollExcelFullStructure = async (req, res, next) => {
  try {
    const { monthYear, department, staffId, paymentStatus } = req.body || {};
    if (!monthYear) {
      return res.status(400).json({ success: false, message: 'monthYear is required.' });
    }
    const rows = await buildExportRows(req.hotelId, {
      monthYear, department, staffId, paymentStatus
    });
    const earningTypes = [...new Set(rows.flatMap((r) => (r.earnings || []).map((e) => e.type)))];
    const deductionTypes = [...new Set(rows.flatMap((r) => (r.deductions || []).map((d) => d.type)))];

    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Full Payroll');
    const baseHeaders = [
      'Employee ID', 'Name', 'Month', 'Present', 'Leave', 'LOP', 'Week Off', 'Holiday',
      'Gross', 'Basic', 'Allowances', ...earningTypes.map((t) => `Earning:${t}`),
      'Leave Deduction', 'PF', 'ESI', 'Profession Tax',
      ...deductionTypes.map((t) => `Deduction:${t}`),
      'Advance', 'Net Salary', 'Payment Status', 'Account Name', 'Account No', 'IFSC'
    ];
    ws.addRow(baseHeaders);

    for (const r of rows) {
      const earnMap = Object.fromEntries((r.earnings || []).map((e) => [e.type, e.amount]));
      const dedMap = Object.fromEntries((r.deductions || []).map((d) => [d.type, d.amount]));
      ws.addRow([
        r.employeeId, r.name, r.monthYear, r.present, r.leave, r.lop, r.weekOff, r.holiday,
        r.grossSalary, r.basicSalary, r.allowanceSalary,
        ...earningTypes.map((t) => earnMap[t] || 0),
        r.leaveDeduction, r.pf, r.esi, r.professionTax,
        ...deductionTypes.map((t) => dedMap[t] || 0),
        r.advancePayment, r.netSalary, r.paymentStatus, r.accountName, r.accountNo, r.IFSC
      ]);
    }

    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename=payroll-full-${monthYear}.xlsx`);
    await wb.xlsx.write(res);
    res.end();
  } catch (err) {
    next(err);
  }
};

export const downloadPayslip = async (req, res, next) => {
  try {
    const { staffId, monthYear } = req.query;
    if (!staffId || !monthYear) {
      return res.status(400).json({ success: false, message: 'staffId and monthYear are required.' });
    }

    const isAdmin = [ROLES.HOTEL_ADMIN, ROLES.SUPER_ADMIN].includes(req.user.role);
    if (!isAdmin) {
      const ownProfile = await StaffProfile.findOne({
        hotelId: req.hotelId,
        userId: req.user._id
      });
      if (!ownProfile || String(ownProfile._id) !== String(staffId)) {
        return res.status(403).json({
          success: false,
          message: 'You can only download your own payslip.'
        });
      }
    }

    const period = await getPeriodConfig(req.hotelId, monthYear);
    const config = await GlobalConfiguration.findOne({ hotelId: req.hotelId });
    const wf = period?.workflowStatus || 'draft';
    const allowedForStaff = ['approved', 'paid', 'processing'].includes(wf);
    if (!isAdmin && !allowedForStaff) {
      return res.status(403).json({
        success: false,
        message: 'Payslip is not available until payroll is approved.'
      });
    }
    if (isAdmin && wf === 'draft' && config?.allowDraftPayslipView === false) {
      // Admin can still view by default unless explicitly disabled — allow
    }

    const record = await MonthlyPayroll.findOne({
      hotelId: req.hotelId,
      staffId,
      monthYear,
      isPeriodConfig: false
    })
      .populate('staffId')
      .populate('userId', 'name email phone');

    if (!record) {
      return res.status(404).json({ success: false, message: 'Payslip not found. Run payroll first.' });
    }

    const hotel = await Hotel.findById(req.hotelId);
    const monthEnd = dayjs(`${monthYear}-01`).endOf('month').toDate();
    const salaries = await StaffSalary.find({ hotelId: req.hotelId, staffId, isActive: true }).lean();
    const salary = pickEffectiveSalary(salaries, staffId, monthEnd);
    const templatePath = path.join(__dirname, '../../templates/payslip.ejs');

    const html = await ejs.renderFile(templatePath, {
      hotel,
      record: record.toObject(),
      staff: record.staffId,
      user: record.userId,
      bank: salary?.bank || {},
      monthLabel: dayjs(`${monthYear}-01`).format('MMMM YYYY')
    });

    const browser = await puppeteer.launch({
      headless: true,
      args: ['--no-sandbox', '--disable-setuid-sandbox']
    });
    try {
      const page = await browser.newPage();
      await page.setContent(html, { waitUntil: 'networkidle0' });
      const pdf = await page.pdf({ format: 'A4', printBackground: true });
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename=payslip-${record.staffId?.employeeId || staffId}-${monthYear}.pdf`
      );
      res.send(Buffer.from(pdf));
    } finally {
      await browser.close();
    }
  } catch (err) {
    next(err);
  }
};

export const getDashboardPayroll = async (req, res, next) => {
  try {
    const six = await getPreviousSixMonthData(req.hotelId);
    const prevMonth = dayjs().subtract(1, 'month').format('YYYY-MM');
    const cutoff = await getCutoffStatus(req.hotelId, prevMonth, 'payroll');
    const records = await MonthlyPayroll.find({
      hotelId: req.hotelId,
      monthYear: prevMonth,
      isPeriodConfig: false
    });
    const profiles = await StaffProfile.countDocuments({
      hotelId: req.hotelId,
      status: { $nin: ['terminated', 'inactive'] }
    });

    const start = dayjs(`${prevMonth}-01`).startOf('month');
    const attRows = await SalaryAttendance.find({
      hotelId: req.hotelId,
      attendanceDate: { $gte: start.toDate(), $lte: start.endOf('month').toDate() }
    });
    const present = attRows.filter((r) => r.status === 'P').length;
    const absent = attRows.filter((r) => r.status === 'L' || r.status === 'A').length;
    const leave = attRows.filter((r) => ['EL', 'PL', 'SL', 'CL'].includes(r.status)).length;

    res.json({
      success: true,
      data: {
        kpis: {
          activeStaff: profiles,
          lastMonthNet: records.reduce((s, r) => s + (r.netSalary || 0), 0),
          lastMonthGross: records.reduce((s, r) => s + (r.grossSalary || 0), 0),
          lastMonthStaffPaid: records.length,
          previewMonth: prevMonth
        },
        sixMonthExpense: six,
        attendanceChart: { monthYear: prevMonth, present, absent, leave },
        cutoff,
        preview: records.slice(0, 10)
      }
    });
  } catch (err) {
    next(err);
  }
};
