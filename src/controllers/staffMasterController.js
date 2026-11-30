import { StaffDepartment, StaffDesignation, StaffProfile } from '../models/index.js';
import { logAudit } from '../services/auditService.js';

const trim = (value) => (typeof value === 'string' ? value.trim() : '');
const toKey = (value) => trim(value).toLocaleLowerCase();
const toCode = (value) => toKey(value).replace(/\s+/g, '_').replace(/[^a-z0-9_-]/g, '');

// ─── Departments ──────────────────────────────────────────────────────────────

export const listDepartments = async (req, res, next) => {
  try {
    const includeInactive = req.query.includeInactive === 'true';
    const filter = { hotelId: req.hotelId };
    if (!includeInactive) filter.isActive = true;
    const departments = await StaffDepartment.find(filter).sort({ name: 1 });
    res.json({ success: true, data: departments });
  } catch (err) {
    next(err);
  }
};

export const createDepartment = async (req, res, next) => {
  try {
    const name = trim(req.body.name);
    if (!name) {
      return res.status(400).json({ success: false, message: 'Department name is required.' });
    }

    const department = await StaffDepartment.create({
      hotelId: req.hotelId,
      name,
      nameKey: toKey(name),
      code: toCode(req.body.code || name) || toCode(name),
      isActive: req.body.isActive !== false
    });

    await logAudit({
      hotelId: req.hotelId,
      action: 'STAFF_DEPARTMENT_CREATED',
      entity: 'StaffDepartment',
      entityId: department._id,
      details: { name: department.name, code: department.code },
      req
    });

    res.status(201).json({ success: true, message: 'Department created.', data: department });
  } catch (err) {
    if (err.code === 11000) {
      return res.status(409).json({ success: false, message: 'A department with this name already exists.' });
    }
    next(err);
  }
};

export const updateDepartment = async (req, res, next) => {
  try {
    const department = await StaffDepartment.findOne({ _id: req.params.id, hotelId: req.hotelId });
    if (!department) {
      return res.status(404).json({ success: false, message: 'Department not found.' });
    }

    if (req.body.name !== undefined) {
      const name = trim(req.body.name);
      if (!name) {
        return res.status(400).json({ success: false, message: 'Department name is required.' });
      }
      department.name = name;
      department.nameKey = toKey(name);
    }
    if (req.body.code !== undefined && trim(req.body.code)) {
      department.code = toCode(req.body.code);
    }
    if (req.body.isActive !== undefined) {
      department.isActive = req.body.isActive === true || req.body.isActive === 'true';
    }

    await department.save();

    await logAudit({
      hotelId: req.hotelId,
      action: 'STAFF_DEPARTMENT_UPDATED',
      entity: 'StaffDepartment',
      entityId: department._id,
      details: { name: department.name, code: department.code, isActive: department.isActive },
      req
    });

    res.json({ success: true, message: 'Department updated.', data: department });
  } catch (err) {
    if (err.code === 11000) {
      return res.status(409).json({ success: false, message: 'A department with this name already exists.' });
    }
    next(err);
  }
};

export const deleteDepartment = async (req, res, next) => {
  try {
    const department = await StaffDepartment.findOne({ _id: req.params.id, hotelId: req.hotelId });
    if (!department) {
      return res.status(404).json({ success: false, message: 'Department not found.' });
    }

    const assigned = await StaffProfile.exists({
      hotelId: req.hotelId,
      $or: [
        { department: department.code },
        { department: department.name },
        { department: department.nameKey }
      ]
    });
    if (assigned) {
      return res.status(409).json({
        success: false,
        message: 'Cannot delete department assigned to staff. Reassign staff first.'
      });
    }

    await StaffDepartment.deleteOne({ _id: department._id });

    await logAudit({
      hotelId: req.hotelId,
      action: 'STAFF_DEPARTMENT_DELETED',
      entity: 'StaffDepartment',
      entityId: department._id,
      details: { name: department.name, code: department.code },
      req
    });

    res.json({ success: true, message: 'Department deleted.' });
  } catch (err) {
    next(err);
  }
};

// ─── Designations ─────────────────────────────────────────────────────────────

export const listDesignations = async (req, res, next) => {
  try {
    const includeInactive = req.query.includeInactive === 'true';
    const filter = { hotelId: req.hotelId };
    if (!includeInactive) filter.isActive = true;
    if (req.query.departmentId) filter.departmentId = req.query.departmentId;
    const designations = await StaffDesignation.find(filter)
      .populate('departmentId', 'name code')
      .sort({ name: 1 });
    res.json({ success: true, data: designations });
  } catch (err) {
    next(err);
  }
};

export const createDesignation = async (req, res, next) => {
  try {
    const name = trim(req.body.name);
    if (!name) {
      return res.status(400).json({ success: false, message: 'Designation name is required.' });
    }

    let departmentId = req.body.departmentId || null;
    if (departmentId) {
      const dept = await StaffDepartment.findOne({ _id: departmentId, hotelId: req.hotelId });
      if (!dept) {
        return res.status(400).json({ success: false, message: 'Department not found for this designation.' });
      }
    }

    const designation = await StaffDesignation.create({
      hotelId: req.hotelId,
      departmentId,
      name,
      nameKey: toKey(name),
      code: toCode(req.body.code || name) || toCode(name),
      isActive: req.body.isActive !== false
    });

    await logAudit({
      hotelId: req.hotelId,
      action: 'STAFF_DESIGNATION_CREATED',
      entity: 'StaffDesignation',
      entityId: designation._id,
      details: { name: designation.name, code: designation.code, departmentId },
      req
    });

    res.status(201).json({ success: true, message: 'Designation created.', data: designation });
  } catch (err) {
    if (err.code === 11000) {
      return res.status(409).json({ success: false, message: 'A designation with this name already exists.' });
    }
    next(err);
  }
};

export const updateDesignation = async (req, res, next) => {
  try {
    const designation = await StaffDesignation.findOne({ _id: req.params.id, hotelId: req.hotelId });
    if (!designation) {
      return res.status(404).json({ success: false, message: 'Designation not found.' });
    }

    if (req.body.name !== undefined) {
      const name = trim(req.body.name);
      if (!name) {
        return res.status(400).json({ success: false, message: 'Designation name is required.' });
      }
      designation.name = name;
      designation.nameKey = toKey(name);
    }
    if (req.body.code !== undefined && trim(req.body.code)) {
      designation.code = toCode(req.body.code);
    }
    if (req.body.departmentId !== undefined) {
      if (req.body.departmentId) {
        const dept = await StaffDepartment.findOne({ _id: req.body.departmentId, hotelId: req.hotelId });
        if (!dept) {
          return res.status(400).json({ success: false, message: 'Department not found for this designation.' });
        }
        designation.departmentId = dept._id;
      } else {
        designation.departmentId = null;
      }
    }
    if (req.body.isActive !== undefined) {
      designation.isActive = req.body.isActive === true || req.body.isActive === 'true';
    }

    await designation.save();

    await logAudit({
      hotelId: req.hotelId,
      action: 'STAFF_DESIGNATION_UPDATED',
      entity: 'StaffDesignation',
      entityId: designation._id,
      details: { name: designation.name, code: designation.code, isActive: designation.isActive },
      req
    });

    res.json({ success: true, message: 'Designation updated.', data: designation });
  } catch (err) {
    if (err.code === 11000) {
      return res.status(409).json({ success: false, message: 'A designation with this name already exists.' });
    }
    next(err);
  }
};

export const deleteDesignation = async (req, res, next) => {
  try {
    const designation = await StaffDesignation.findOne({ _id: req.params.id, hotelId: req.hotelId });
    if (!designation) {
      return res.status(404).json({ success: false, message: 'Designation not found.' });
    }

    const assigned = await StaffProfile.exists({
      hotelId: req.hotelId,
      $or: [
        { designation: designation.name },
        { designation: designation.code }
      ]
    });
    if (assigned) {
      return res.status(409).json({
        success: false,
        message: 'Cannot delete designation assigned to staff. Reassign staff first.'
      });
    }

    await StaffDesignation.deleteOne({ _id: designation._id });

    await logAudit({
      hotelId: req.hotelId,
      action: 'STAFF_DESIGNATION_DELETED',
      entity: 'StaffDesignation',
      entityId: designation._id,
      details: { name: designation.name, code: designation.code },
      req
    });

    res.json({ success: true, message: 'Designation deleted.' });
  } catch (err) {
    next(err);
  }
};
