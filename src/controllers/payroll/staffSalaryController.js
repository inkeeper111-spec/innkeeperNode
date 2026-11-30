import path from 'path';
import fs from 'fs';
import ExcelJS from 'exceljs';
import { StaffSalary } from '../../models/StaffSalary.js';
import { StaffProfile } from '../../models/StaffProfile.js';
import { StaffTaxConfig } from '../../models/StaffTaxConfig.js';
import { StaffBulkUploadsLog } from '../../models/StaffBulkUploadsLog.js';
import { MonthlyPayroll } from '../../models/MonthlyPayroll.js';
import { validateBasicPercent } from '../../services/payroll/payrollFormulas.js';

const NEGATIVE_FIELDS = ['salary', 'basic', 'allowances', 'overtimeRate'];

function validateAmounts(body) {
  for (const f of NEGATIVE_FIELDS) {
    if (body[f] !== undefined && Number(body[f]) < 0) {
      return `Negative ${f} is not allowed.`;
    }
  }
  for (const list of ['earnings', 'deductions']) {
    for (const item of body[list] || []) {
      if (Number(item.amount) < 0) {
        return `Negative amount in ${list} (${item.type || 'item'}) is not allowed.`;
      }
    }
  }
  return null;
}

function validateBasicRule(taxConfig, salary, basic) {
  const sal = Number(salary) || 0;
  const bas = Number(basic) || 0;
  if (sal > 0 && bas <= 0) {
    return { ok: false, message: 'Basic must be greater than 0 when salary is greater than 0.' };
  }
  return validateBasicPercent(taxConfig, salary, basic);
}

function normalizeEarnings(earnings) {
  if (!Array.isArray(earnings)) return [];
  return earnings.map((e) => ({
    type: String(e.type || '').trim(),
    amount: Number(e.amount) || 0,
    monthYear: e.monthYear || '',
    metadata: e.metadata
  })).filter((e) => e.type);
}

export const getStaffSalaryData = async (req, res, next) => {
  try {
    const { staffId, activeOnly } = req.body || req.query || {};
    const filter = { hotelId: req.hotelId };
    if (staffId) filter.staffId = staffId;
    if (activeOnly !== false && activeOnly !== 'false') filter.isActive = true;

    const data = await StaffSalary.find(filter)
      .populate('staffId')
      .populate('userId', 'name email phone')
      .populate('weekOff')
      .sort({ effectiveFrom: -1, updatedAt: -1 });

    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
};

export const addStaffSalary = async (req, res, next) => {
  try {
    const {
      staffId, employee, wages, salary, basic, allowances, earnings, deductions,
      bank, pfEligible, pfNo, esiEligible, esiNo, UANNo, weekOff, isActive,
      overtimeRate, effectiveFrom
    } = req.body;

    const resolvedStaffId = staffId || employee;
    if (!resolvedStaffId) {
      return res.status(400).json({ success: false, message: 'staffId (employee) is required.' });
    }
    if (salary === undefined || salary === null || salary === '') {
      return res.status(400).json({ success: false, message: 'salary is required.' });
    }

    const amountErr = validateAmounts(req.body);
    if (amountErr) {
      return res.status(400).json({ success: false, message: amountErr });
    }

    const profile = await StaffProfile.findOne({ _id: resolvedStaffId, hotelId: req.hotelId });
    if (!profile) {
      return res.status(404).json({ success: false, message: 'Staff profile not found.' });
    }

    const taxConfig = await StaffTaxConfig.findOne({ hotelId: req.hotelId });
    const basicCheck = validateBasicRule(taxConfig, salary, basic ?? 0);
    if (!basicCheck.ok) {
      return res.status(400).json({ success: false, message: basicCheck.message });
    }

    const effDate = effectiveFrom ? new Date(effectiveFrom) : new Date(0);

    const doc = await StaffSalary.create({
      hotelId: req.hotelId,
      staffId: resolvedStaffId,
      userId: profile.userId,
      wages: wages || 'M',
      salary: Number(salary),
      basic: Number(basic) || 0,
      allowances: Number(allowances) || 0,
      overtimeRate: Number(overtimeRate) || 0,
      earnings: normalizeEarnings(earnings),
      deductions: deductions || [],
      bank: bank || {},
      pfEligible: pfEligible || 'N',
      pfNo: pfNo || '',
      esiEligible: esiEligible || 'N',
      esiNo: esiNo || '',
      UANNo: UANNo || '',
      weekOff: weekOff || null,
      effectiveFrom: effDate,
      isActive: isActive !== false
    });

    await StaffProfile.findByIdAndUpdate(resolvedStaffId, {
      salary: Number(salary),
      basicSalary: Number(basic) || 0,
      allowances: Number(allowances) || 0
    });

    res.status(201).json({ success: true, message: 'Staff salary created.', data: doc });
  } catch (err) {
    if (err.code === 11000) {
      return res.status(400).json({
        success: false,
        message: 'Salary already exists for this staff and effective date. Use update or a new effectiveFrom.'
      });
    }
    next(err);
  }
};

export const updateStaffSalary = async (req, res, next) => {
  try {
    const existing = await StaffSalary.findOne({
      $or: [
        { _id: req.params.id, hotelId: req.hotelId },
        { staffId: req.body.staffId || req.body.employee, hotelId: req.hotelId, isActive: true }
      ]
    }).sort({ effectiveFrom: -1 });

    if (!existing) {
      return res.status(404).json({ success: false, message: 'Staff salary not found.' });
    }

    const amountErr = validateAmounts(req.body);
    if (amountErr) {
      return res.status(400).json({ success: false, message: amountErr });
    }

    // New effective date → create a new version instead of mutating history
    if (req.body.effectiveFrom) {
      const newEff = new Date(req.body.effectiveFrom);
      if (newEff.getTime() !== new Date(existing.effectiveFrom || 0).getTime()) {
        const salary = req.body.salary !== undefined ? Number(req.body.salary) : existing.salary;
        const basic = req.body.basic !== undefined ? Number(req.body.basic) : existing.basic;
        const taxConfig = await StaffTaxConfig.findOne({ hotelId: req.hotelId });
        const basicCheck = validateBasicRule(taxConfig, salary, basic);
        if (!basicCheck.ok) {
          return res.status(400).json({ success: false, message: basicCheck.message });
        }

        const version = await StaffSalary.create({
          hotelId: req.hotelId,
          staffId: existing.staffId,
          userId: existing.userId,
          wages: req.body.wages || existing.wages,
          salary,
          basic,
          allowances: req.body.allowances !== undefined ? Number(req.body.allowances) : existing.allowances,
          overtimeRate: req.body.overtimeRate !== undefined ? Number(req.body.overtimeRate) : existing.overtimeRate,
          earnings: req.body.earnings !== undefined ? normalizeEarnings(req.body.earnings) : existing.earnings,
          deductions: req.body.deductions !== undefined ? req.body.deductions : existing.deductions,
          bank: req.body.bank !== undefined ? req.body.bank : existing.bank,
          pfEligible: req.body.pfEligible || existing.pfEligible,
          pfNo: req.body.pfNo !== undefined ? req.body.pfNo : existing.pfNo,
          esiEligible: req.body.esiEligible || existing.esiEligible,
          esiNo: req.body.esiNo !== undefined ? req.body.esiNo : existing.esiNo,
          UANNo: req.body.UANNo !== undefined ? req.body.UANNo : existing.UANNo,
          weekOff: req.body.weekOff !== undefined ? req.body.weekOff : existing.weekOff,
          effectiveFrom: newEff,
          isActive: true
        });

        await StaffProfile.findByIdAndUpdate(existing.staffId, {
          salary: version.salary,
          basicSalary: version.basic,
          allowances: version.allowances
        });

        return res.json({ success: true, message: 'Staff salary version created.', data: version });
      }
    }

    const salary = req.body.salary !== undefined ? Number(req.body.salary) : existing.salary;
    const basic = req.body.basic !== undefined ? Number(req.body.basic) : existing.basic;
    const taxConfig = await StaffTaxConfig.findOne({ hotelId: req.hotelId });
    const basicCheck = validateBasicRule(taxConfig, salary, basic);
    if (!basicCheck.ok) {
      return res.status(400).json({ success: false, message: basicCheck.message });
    }

    const fields = [
      'wages', 'salary', 'basic', 'allowances', 'overtimeRate', 'earnings', 'deductions',
      'bank', 'pfEligible', 'pfNo', 'esiEligible', 'esiNo', 'UANNo', 'weekOff', 'isActive', 'effectiveFrom'
    ];
    for (const f of fields) {
      if (req.body[f] !== undefined) {
        if (f === 'earnings') existing[f] = normalizeEarnings(req.body[f]);
        else if (f === 'overtimeRate' || f === 'salary' || f === 'basic' || f === 'allowances') {
          existing[f] = Number(req.body[f]) || 0;
        } else {
          existing[f] = req.body[f];
        }
      }
    }
    await existing.save();

    await StaffProfile.findByIdAndUpdate(existing.staffId, {
      salary: existing.salary,
      basicSalary: existing.basic,
      allowances: existing.allowances
    });

    res.json({ success: true, message: 'Staff salary updated.', data: existing });
  } catch (err) {
    if (err.code === 11000) {
      return res.status(400).json({
        success: false,
        message: 'Salary already exists for this staff and effective date.'
      });
    }
    next(err);
  }
};

export const deleteStaffSalary = async (req, res, next) => {
  try {
    const existing = await StaffSalary.findOne({ _id: req.params.id, hotelId: req.hotelId });
    if (!existing) {
      return res.status(404).json({ success: false, message: 'Staff salary not found.' });
    }

    const hasPayroll = await MonthlyPayroll.exists({
      hotelId: req.hotelId,
      staffId: existing.staffId,
      isPeriodConfig: false
    });

    if (hasPayroll) {
      existing.isActive = false;
      await existing.save();
      return res.json({
        success: true,
        message: 'Salary structure deactivated. Historical payroll preserved; hard delete blocked.',
        data: existing,
        softDeleted: true
      });
    }

    await StaffSalary.deleteOne({ _id: existing._id });
    res.json({ success: true, message: 'Staff salary deleted.', softDeleted: false });
  } catch (err) {
    next(err);
  }
};

export const exportStaffTemplate = async (req, res, next) => {
  try {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('StaffSalary');
    ws.columns = [
      { header: 'employeeId', key: 'employeeId', width: 15 },
      { header: 'wages', key: 'wages', width: 8 },
      { header: 'salary', key: 'salary', width: 12 },
      { header: 'basic', key: 'basic', width: 12 },
      { header: 'allowances', key: 'allowances', width: 12 },
      { header: 'overtimeRate', key: 'overtimeRate', width: 14 },
      { header: 'pfEligible', key: 'pfEligible', width: 12 },
      { header: 'esiEligible', key: 'esiEligible', width: 12 },
      { header: 'pfNo', key: 'pfNo', width: 15 },
      { header: 'esiNo', key: 'esiNo', width: 15 },
      { header: 'UANNo', key: 'UANNo', width: 18 },
      { header: 'accountName', key: 'accountName', width: 20 },
      { header: 'accountNo', key: 'accountNo', width: 18 },
      { header: 'IFSC', key: 'IFSC', width: 14 }
    ];
    ws.addRow({
      employeeId: 'EMP001',
      wages: 'M',
      salary: 25000,
      basic: 15000,
      allowances: 5000,
      overtimeRate: 200,
      pfEligible: 'Y',
      esiEligible: 'N'
    });
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', 'attachment; filename=staff-salary-template.xlsx');
    await wb.xlsx.write(res);
    res.end();
  } catch (err) {
    next(err);
  }
};

export const uploadStaffSalaryExcel = async (req, res, next) => {
  try {
    if (!req.file) {
      return res.status(400).json({ success: false, message: 'Excel file is required.' });
    }
    const taxConfig = await StaffTaxConfig.findOne({ hotelId: req.hotelId });
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(req.file.buffer);
    const ws = wb.worksheets[0];
    let successCount = 0;
    let failCount = 0;
    const errors = [];

    const headerRow = ws.getRow(1);
    const headers = {};
    headerRow.eachCell((cell, col) => {
      headers[String(cell.value || '').trim()] = col;
    });

    for (let rowNumber = 2; rowNumber <= ws.rowCount; rowNumber += 1) {
      const row = ws.getRow(rowNumber);
      const employeeId = String(row.getCell(headers.employeeId || 1).value || '').trim();
      if (!employeeId) continue;
      try {
        const profile = await StaffProfile.findOne({ hotelId: req.hotelId, employeeId });
        if (!profile) throw new Error(`Unknown employeeId ${employeeId}`);
        const salary = Number(row.getCell(headers.salary || 3).value) || 0;
        const basic = Number(row.getCell(headers.basic || 4).value) || 0;
        const check = validateBasicRule(taxConfig, salary, basic);
        if (!check.ok) throw new Error(check.message);

        const payload = {
          hotelId: req.hotelId,
          staffId: profile._id,
          userId: profile.userId,
          wages: String(row.getCell(headers.wages || 2).value || 'M').toUpperCase().startsWith('D') ? 'D' : 'M',
          salary,
          basic,
          allowances: Number(row.getCell(headers.allowances || 5).value) || 0,
          overtimeRate: Number(row.getCell(headers.overtimeRate || 6).value) || 0,
          pfEligible: String(row.getCell(headers.pfEligible || 7).value || 'N').toUpperCase().startsWith('Y') ? 'Y' : 'N',
          esiEligible: String(row.getCell(headers.esiEligible || 8).value || 'N').toUpperCase().startsWith('Y') ? 'Y' : 'N',
          pfNo: String(row.getCell(headers.pfNo || 9).value || ''),
          esiNo: String(row.getCell(headers.esiNo || 10).value || ''),
          UANNo: String(row.getCell(headers.UANNo || 11).value || ''),
          bank: {
            accountName: String(row.getCell(headers.accountName || 12).value || ''),
            accountNo: String(row.getCell(headers.accountNo || 13).value || ''),
            IFSC: String(row.getCell(headers.IFSC || 14).value || '')
          },
          effectiveFrom: new Date(0),
          isActive: true
        };

        await StaffSalary.findOneAndUpdate(
          { hotelId: req.hotelId, staffId: profile._id, effectiveFrom: new Date(0) },
          payload,
          { upsert: true, new: true }
        );
        await StaffProfile.findByIdAndUpdate(profile._id, {
          salary, basicSalary: basic, allowances: payload.allowances
        });
        successCount += 1;
      } catch (e) {
        failCount += 1;
        errors.push(`Row ${rowNumber}: ${e.message}`);
      }
    }

    const uploadStatus = failCount === 0 ? 'S' : successCount === 0 ? 'F' : 'PS';
    const uploadDir = path.join(process.cwd(), 'uploads', 'payroll');
    fs.mkdirSync(uploadDir, { recursive: true });
    const filePath = path.join(uploadDir, `staff_${Date.now()}_${req.file.originalname}`);
    fs.writeFileSync(filePath, req.file.buffer);

    const log = await StaffBulkUploadsLog.create({
      hotelId: req.hotelId,
      uploadedBy: req.user._id,
      fileName: req.file.originalname,
      filePath,
      totalRows: successCount + failCount,
      successCount,
      failCount,
      uploadStatus,
      errors: errors.slice(0, 50)
    });

    res.json({
      success: true,
      message: `Upload ${uploadStatus === 'S' ? 'succeeded' : uploadStatus === 'PS' ? 'partially succeeded' : 'failed'}.`,
      data: log
    });
  } catch (err) {
    next(err);
  }
};

export const viewBulkUploadLogs = async (req, res, next) => {
  try {
    const data = await StaffBulkUploadsLog.find({ hotelId: req.hotelId })
      .sort({ createdAt: -1 })
      .limit(100);
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
};

export const getPayrollStaffData = async (req, res, next) => {
  try {
    const profiles = await StaffProfile.find({
      hotelId: req.hotelId,
      status: { $nin: ['terminated', 'inactive'] }
    }).populate('userId', 'name email phone role');
    const salaries = await StaffSalary.find({ hotelId: req.hotelId, isActive: true })
      .sort({ effectiveFrom: -1 });
    const byStaff = new Map();
    for (const s of salaries) {
      const key = String(s.staffId);
      if (!byStaff.has(key)) byStaff.set(key, s);
    }
    const data = profiles.map((p) => ({
      ...p.toObject(),
      staffSalary: byStaff.get(String(p._id)) || null
    }));
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
};
