import mongoose from 'mongoose';
import {
  MaintenanceTicket,
  MaintenanceLog,
  MaintenanceExpense,
  PreventiveMaintenanceSchedule,
  Asset,
  AssetHistory,
  RoomInventoryItem,
  RoomInventoryTransaction,
  Room,
  Reservation,
  User
} from '../models/index.js';
import { MAINTENANCE_STATUS, PRIORITY, ROOM_STATUS, RESERVATION_STATUS, ROLES } from '../config/constants.js';
import { generateReference } from '../utils/reference.js';
import { notifyRoles, notifyUsers } from '../services/notificationService.js';
import { logAudit } from '../services/auditService.js';
import { notifyJobRejection } from '../services/jobAssignmentService.js';

const isAdminOrManager = (role) => [ROLES.SUPER_ADMIN, ROLES.HOTEL_ADMIN, ROLES.RECEPTIONIST].includes(role);
const isAdminOnly = (role) => [ROLES.SUPER_ADMIN, ROLES.HOTEL_ADMIN].includes(role);

const toCsv = (headers, rows) => {
  const escape = (val) => {
    const str = val === null || val === undefined ? '' : String(val);
    return /[",\n\r]/.test(str) ? `"${str.replace(/"/g, '""')}"` : str;
  };
  return [
    headers.map(escape).join(','),
    ...rows.map((row) => row.map(escape).join(','))
  ].join('\n');
};

const canMarkRoomOutOfService = async (hotelId, room) => {
  if (!room) return { allowed: false, reason: 'Room not found.' };
  if (room.roomStatus === ROOM_STATUS.OCCUPIED) {
    return { allowed: false, reason: `Room ${room.roomNumber} is currently occupied and cannot be marked out of service automatically.` };
  }
  const activeRes = await Reservation.findOne({
    hotelId,
    'rooms.roomId': room._id,
    status: RESERVATION_STATUS.CHECKED_IN
  }).select('_id bookingReference').lean();
  if (activeRes) {
    return { allowed: false, reason: `Room ${room.roomNumber} has an active checked-in reservation (${activeRes.bookingReference}).` };
  }
  return { allowed: true };
};

const restoreRoomIfEligible = async (hotelId, roomId, excludeTicketId) => {
  if (!roomId) return false;
  const otherBlocking = await MaintenanceTicket.countDocuments({
    hotelId,
    roomId,
    _id: { $ne: excludeTicketId },
    takesRoomOutOfService: true,
    status: { $nin: [MAINTENANCE_STATUS.COMPLETED, MAINTENANCE_STATUS.RESOLVED, MAINTENANCE_STATUS.CLOSED, MAINTENANCE_STATUS.REJECTED] }
  });
  if (otherBlocking > 0) return false;

  const room = await Room.findOne({ _id: roomId, hotelId });
  if (!room) return false;
  const activeCheckedIn = await Reservation.findOne({
    hotelId,
    'rooms.roomId': room._id,
    status: RESERVATION_STATUS.CHECKED_IN
  }).select('_id').lean();
  if (activeCheckedIn) return false;

  if (room.roomStatus === ROOM_STATUS.OUT_OF_SERVICE) {
    room.roomStatus = ROOM_STATUS.AVAILABLE;
  }
  room.maintenanceStatus = 'normal';
  await room.save();
  return true;
};

// ──────────────────────────────────────────────────────────────
// 1. TICKETS LIST, DETAIL, CREATE, UPDATE
// ──────────────────────────────────────────────────────────────
export const getTickets = async (req, res, next) => {
  try {
    const { status, priority, category, roomId, floor, assetId, technicianId, search } = req.query;
    const filter = { hotelId: req.hotelId };
    if (req.user.role === ROLES.MAINTENANCE_STAFF) filter.assignedTechnician = req.user._id;

    if (status && status !== 'all') filter.status = status;
    if (priority && priority !== 'all') filter.priority = priority;
    if (category && category !== 'all') filter.category = category;
    if (roomId && roomId !== 'all') filter.roomId = roomId;
    if (floor && floor !== 'all') filter.floor = floor;
    if (assetId && assetId !== 'all') filter.assetId = assetId;
    if (technicianId && technicianId !== 'all') filter.assignedTechnician = technicianId;
    if (search && search.trim()) {
      const rx = new RegExp(search.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
      filter.$or = [
        { ticketNumber: rx },
        { issueTitle: rx },
        { issueDescription: rx },
        { roomNumber: rx },
        { equipmentName: rx }
      ];
    }

    const tickets = await MaintenanceTicket.find(filter)
      .populate('roomId', 'roomNumber floor roomStatus maintenanceStatus')
      .populate('assetId', 'assetCode name categoryName status currentCondition')
      .populate('reportedBy', 'name role')
      .populate('assignedTechnician', 'name email')
      .populate('verifiedBy', 'name')
      .sort({ createdAt: -1 });

    res.json({ success: true, data: tickets });
  } catch (err) {
    next(err);
  }
};

export const getTicketDetail = async (req, res, next) => {
  try {
    const ticket = await MaintenanceTicket.findOne({ _id: req.params.id, hotelId: req.hotelId })
      .populate('roomId', 'roomNumber floor roomStatus maintenanceStatus')
      .populate('assetId', 'assetCode name categoryName brand modelNumber status currentCondition')
      .populate('reportedBy', 'name role')
      .populate('assignedTechnician', 'name email')
      .populate('verifiedBy', 'name');
    if (!ticket) return res.status(404).json({ success: false, message: 'Ticket not found.' });

    const [logs, expenses] = await Promise.all([
      MaintenanceLog.find({ hotelId: req.hotelId, ticketId: ticket._id })
        .populate('performedBy', 'name role')
        .sort({ createdAt: -1 })
        .lean(),
      MaintenanceExpense.find({ hotelId: req.hotelId, ticketId: ticket._id })
        .populate('inventoryItemId', 'itemCode itemName baseUnit')
        .populate('recordedBy', 'name')
        .sort({ expenseDate: -1 })
        .lean()
    ]);

    res.json({ success: true, data: { ticket, logs, expenses } });
  } catch (err) {
    next(err);
  }
};

export const createTicket = async (req, res, next) => {
  try {
    const {
      roomId,
      assetId,
      equipmentName,
      issueTitle = '',
      category = 'general_maintenance',
      issueDescription,
      priority = PRIORITY.MEDIUM,
      assignedTechnician,
      targetCompletionDate = null,
      estimatedCost = 0,
      takesRoomOutOfService = false,
      roomOutOfOrderReason = '',
      roomOutOfServiceMode = '',
      requiresRoom = false,
      idempotencyKey = ''
    } = req.body;

    const cleanIdemKey = String(idempotencyKey || req.headers['idempotency-key'] || '').trim();
    if (cleanIdemKey) {
      const existing = await MaintenanceTicket.findOne({ hotelId: req.hotelId, idempotencyKey: cleanIdemKey }).lean();
      if (existing) {
        return res.status(409).json({
          success: false,
          message: 'Duplicate maintenance ticket submission detected.',
          data: existing
        });
      }
    }

    if (!issueDescription || !String(issueDescription).trim()) {
      return res.status(400).json({ success: false, message: 'Issue description is required.' });
    }
    if (!Object.values(PRIORITY).includes(priority)) {
      return res.status(400).json({ success: false, message: `Invalid priority "${priority}". Allowed values: ${Object.values(PRIORITY).join(', ')}.` });
    }
    if ((requiresRoom === true || requiresRoom === 'true' || takesRoomOutOfService === true || takesRoomOutOfService === 'true') && !roomId && !assetId) {
      return res.status(400).json({ success: false, message: 'A valid room or assigned asset is required for room-level maintenance.' });
    }
    if (assignedTechnician && !isAdminOrManager(req.user.role)) {
      return res.status(403).json({ success: false, message: 'Only hotel operations can assign a maintenance ticket.' });
    }

    const markOutOfService = Boolean(
      takesRoomOutOfService === true || takesRoomOutOfService === 'true' || priority === PRIORITY.CRITICAL
    );
    if (markOutOfService && roomId && !isAdminOrManager(req.user.role) && priority !== PRIORITY.CRITICAL) {
      return res.status(403).json({ success: false, message: 'Only authorized hotel operations can mark a room Out of Service.' });
    }

    let roomNumber = '';
    let floor = String(req.body.floor || '').trim();
    let roomDoc = null;
    if (roomId) {
      roomDoc = await Room.findOne({ _id: roomId, hotelId: req.hotelId });
      if (!roomDoc) {
        return res.status(404).json({ success: false, message: 'Room not found in this hotel.' });
      }
      roomNumber = roomDoc.roomNumber;
      if (!floor) floor = String(roomDoc.floor || '');
      if (markOutOfService) {
        const check = await canMarkRoomOutOfService(req.hotelId, roomDoc);
        if (check.allowed) {
          roomDoc.roomStatus = ROOM_STATUS.OUT_OF_SERVICE;
          roomDoc.maintenanceStatus = roomOutOfServiceMode === 'out_of_service' ? 'under_maintenance' : 'out_of_order';
          await roomDoc.save();
        }
      }
    }

    let assetDoc = null;
    if (assetId) {
      assetDoc = await Asset.findOne({ _id: assetId, hotelId: req.hotelId });
      if (!assetDoc) {
        return res.status(404).json({ success: false, message: 'Asset not found in this hotel.' });
      }
      if (!roomDoc && assetDoc.assignedRoomId) {
        roomDoc = await Room.findOne({ _id: assetDoc.assignedRoomId, hotelId: req.hotelId });
        if (roomDoc) {
          roomNumber = roomDoc.roomNumber;
          if (!floor) floor = String(roomDoc.floor || '');
        }
      }
    }

    let technician = null;
    if (assignedTechnician) {
      technician = await User.findOne({
        _id: assignedTechnician,
        hotelId: req.hotelId,
        isActive: true,
        role: ROLES.MAINTENANCE_STAFF
      }).select('_id name');
      if (!technician) {
        return res.status(400).json({ success: false, message: 'Choose an active maintenance employee from this hotel.' });
      }
    }

    const uploadedFiles = Array.isArray(req.files) ? req.files : (req.file ? [req.file] : []);
    const attachments = uploadedFiles.map((f) => `/uploads/operations/${f.filename}`);

    const ticketNumber = generateReference('MNT');
    const assignedAt = technician ? new Date() : null;
    const initialStatus = technician ? MAINTENANCE_STATUS.ASSIGNED : MAINTENANCE_STATUS.OPEN;

    const ticket = await MaintenanceTicket.create({
      hotelId: req.hotelId,
      propertyId: roomDoc?.propertyId || req.propertyId,
      ticketNumber,
      roomId: roomDoc?._id || null,
      roomNumber,
      floor,
      assetId: assetDoc?._id || null,
      equipmentName: equipmentName || assetDoc?.name || '',
      issueTitle: String(issueTitle || equipmentName || category).trim(),
      category,
      issueDescription: String(issueDescription).trim(),
      priority,
      status: initialStatus,
      reportedBy: req.user._id,
      assignedTechnician: technician?._id || null,
      assignedBy: technician ? req.user._id : null,
      assignedAt,
      targetCompletionDate: targetCompletionDate || null,
      attachments,
      assignmentStatus: 'pending',
      assignmentHistory: technician ? [{
        action: 'assigned',
        actorId: req.user._id,
        assignedTo: technician._id,
        timestamp: assignedAt
      }] : [],
      estimatedCost: Number(estimatedCost || 0),
      takesRoomOutOfService: markOutOfService,
      roomOutOfOrderReason: String(roomOutOfOrderReason || '').trim(),
      roomOutOfServiceMode: markOutOfService ? (roomOutOfServiceMode || 'out_of_order') : '',
      ...(cleanIdemKey ? { idempotencyKey: cleanIdemKey } : {})
    });

    await MaintenanceLog.create({
      hotelId: req.hotelId,
      ticketId: ticket._id,
      action: 'created',
      previousStatus: '',
      newStatus: initialStatus,
      notes: `Ticket created${assetDoc ? ` for asset ${assetDoc.assetCode}` : ''}${roomNumber ? ` in Room ${roomNumber}` : ''}`,
      performedBy: req.user._id
    });

    if (assetDoc && assetDoc.status === 'active') {
      assetDoc.status = 'under_maintenance';
      assetDoc.updatedBy = req.user._id;
      await assetDoc.save();
      await AssetHistory.create({
        hotelId: req.hotelId,
        assetId: assetDoc._id,
        eventType: 'maintenance_started',
        previousValue: 'active',
        newValue: 'under_maintenance',
        roomId: roomDoc?._id || null,
        relatedTicketId: ticket._id,
        notes: `Maintenance ticket ${ticket.ticketNumber}: ${ticket.issueDescription}`,
        performedBy: req.user._id
      });
    }

    await notifyRoles({
      hotelId: req.hotelId,
      roles: [ROLES.HOTEL_ADMIN],
      title: priority === PRIORITY.CRITICAL ? 'Urgent maintenance request' : 'Maintenance request created',
      message: `${priority === PRIORITY.CRITICAL ? 'Urgent ' : ''}maintenance ticket ${ticket.ticketNumber} requires attention.`,
      module: 'maintenance',
      eventType: 'maintenance_ticket_created',
      relatedRecordId: ticket._id,
      priority: priority === PRIORITY.CRITICAL ? 'critical' : priority === PRIORITY.HIGH ? 'high' : 'medium',
      link: '/maintenance',
      eventId: `maintenance-created-admin:${ticket._id}`
    });

    if (ticket.assignedTechnician) {
      await notifyUsers({
        hotelId: req.hotelId,
        userIds: [ticket.assignedTechnician],
        roles: [ROLES.MAINTENANCE_STAFF],
        title: 'Maintenance request assigned',
        message: `Maintenance ticket ${ticket.ticketNumber} has been assigned to you.`,
        module: 'maintenance',
        eventType: 'maintenance_ticket_assigned',
        relatedRecordId: ticket._id,
        priority: priority === PRIORITY.CRITICAL ? 'critical' : priority === PRIORITY.HIGH ? 'high' : 'medium',
        link: '/maintenance',
        eventId: `maintenance-assigned:${ticket._id}`
      });
      await logAudit({
        hotelId: req.hotelId,
        action: 'ASSIGN_MAINTENANCE_TICKET',
        entity: 'MaintenanceTicket',
        entityId: ticket._id,
        details: { assignedTo: String(technician._id), assignedAt },
        req
      });
    }

    res.status(201).json({
      success: true,
      message: 'Maintenance ticket created.',
      data: ticket
    });
  } catch (err) {
    next(err);
  }
};

export const updateTicket = async (req, res, next) => {
  try {
    const {
      status,
      assignedTechnician,
      targetCompletionDate,
      actualCost,
      materialsUsed,
      resolutionNotes,
      takesRoomOutOfService,
      roomOutOfOrderReason
    } = req.body;

    const ticket = await MaintenanceTicket.findOne({ _id: req.params.id, hotelId: req.hotelId });
    if (!ticket) {
      return res.status(404).json({ success: false, message: 'Ticket not found.' });
    }

    const isManager = isAdminOrManager(req.user.role);
    if (!isManager && String(ticket.assignedTechnician) !== String(req.user._id)) {
      return res.status(403).json({ success: false, message: 'Only the assigned technician or hotel operations can update this ticket.' });
    }
    if (assignedTechnician && !isManager) {
      return res.status(403).json({ success: false, message: 'Only hotel operations can assign or reassign a technician.' });
    }
    if (status && !Object.values(MAINTENANCE_STATUS).includes(status)) {
      return res.status(400).json({ success: false, message: 'Invalid maintenance ticket status.' });
    }
    if (status === MAINTENANCE_STATUS.IN_PROGRESS && !isManager && ticket.assignmentStatus !== 'accepted') {
      return res.status(409).json({ success: false, message: 'Accept the assigned ticket before starting work.' });
    }

    const previousTechnician = ticket.assignedTechnician ? String(ticket.assignedTechnician) : '';
    const isReassignmentOfRejectedTicket = ticket.status === MAINTENANCE_STATUS.REJECTED
      && isManager
      && assignedTechnician
      && String(assignedTechnician) !== previousTechnician;

    if (
      [MAINTENANCE_STATUS.RESOLVED, MAINTENANCE_STATUS.CLOSED, MAINTENANCE_STATUS.COMPLETED].includes(ticket.status)
      || (ticket.status === MAINTENANCE_STATUS.REJECTED && !isReassignmentOfRejectedTicket)
    ) {
      return res.status(409).json({
        success: false,
        message: 'Finalized maintenance tickets cannot be changed without authorized reopening.'
      });
    }

    const previousStatus = ticket.status;
    let technician = null;
    if (assignedTechnician && String(assignedTechnician) !== previousTechnician) {
      technician = await User.findOne({
        _id: assignedTechnician,
        hotelId: req.hotelId,
        isActive: true,
        role: ROLES.MAINTENANCE_STAFF
      }).select('_id name');
      if (!technician) {
        return res.status(400).json({ success: false, message: 'Choose an active maintenance employee from this hotel.' });
      }
      const assignedAt = new Date();
      ticket.assignmentHistory.push({
        action: previousTechnician ? 'reassigned' : 'assigned',
        actorId: req.user._id,
        assignedTo: technician._id,
        previousAssignee: ticket.assignedTechnician || null,
        timestamp: assignedAt
      });
      ticket.assignedTechnician = technician._id;
      ticket.assignedBy = req.user._id;
      ticket.assignedAt = assignedAt;
      ticket.assignmentStatus = 'pending';
      ticket.acceptedBy = undefined;
      ticket.acceptedAt = undefined;
      if (ticket.status === MAINTENANCE_STATUS.REJECTED || ticket.status === MAINTENANCE_STATUS.OPEN) {
        ticket.status = MAINTENANCE_STATUS.ASSIGNED;
      }
    }

    if (status && !isReassignmentOfRejectedTicket) {
      // Only managers/admins can mark directly completed; technicians move to pending_verification
      if (status === MAINTENANCE_STATUS.COMPLETED && !isManager) {
        return res.status(403).json({
          success: false,
          message: 'Submit the ticket for Pending Verification; a manager must verify completion.'
        });
      }
      if ([MAINTENANCE_STATUS.COMPLETED, MAINTENANCE_STATUS.PENDING_VERIFICATION].includes(status)) {
        const hasNotes = Boolean(String(resolutionNotes ?? ticket.resolutionNotes ?? '').trim());
        const workLogCount = await MaintenanceLog.countDocuments({
          hotelId: req.hotelId,
          ticketId: ticket._id,
          action: 'work_log'
        });
        if (!hasNotes && workLogCount === 0) {
          return res.status(400).json({
            success: false,
            message: 'Repair details (work log or resolution notes) are required before completing or submitting a ticket for verification.'
          });
        }
      }
      if (
        status === MAINTENANCE_STATUS.CLOSED
        && (ticket.priority === PRIORITY.CRITICAL || ticket.takesRoomOutOfService)
        && !ticket.verifiedBy
      ) {
        return res.status(409).json({
          success: false,
          message: 'Critical or Out-of-Service maintenance tickets must be verified before closing.'
        });
      }
      ticket.status = status;
    }

    if (targetCompletionDate !== undefined && isManager) {
      ticket.targetCompletionDate = targetCompletionDate || null;
    }
    if (actualCost !== undefined) ticket.actualCost = Number(actualCost);
    if (materialsUsed !== undefined) ticket.materialsUsed = materialsUsed;
    if (resolutionNotes !== undefined) ticket.resolutionNotes = resolutionNotes;

    if (takesRoomOutOfService !== undefined && isManager && ticket.roomId) {
      const flag = Boolean(takesRoomOutOfService);
      if (flag && !ticket.takesRoomOutOfService) {
        const room = await Room.findOne({ _id: ticket.roomId, hotelId: req.hotelId });
        const check = await canMarkRoomOutOfService(req.hotelId, room);
        if (!check.allowed) {
          return res.status(409).json({ success: false, message: check.reason });
        }
        room.roomStatus = ROOM_STATUS.OUT_OF_SERVICE;
        room.maintenanceStatus = 'out_of_order';
        await room.save();
        ticket.takesRoomOutOfService = true;
        if (roomOutOfOrderReason) ticket.roomOutOfOrderReason = String(roomOutOfOrderReason).trim();
      }
    }

    if (status === MAINTENANCE_STATUS.RESOLVED && !ticket.resolvedAt) {
      ticket.resolvedAt = new Date();
    }
    if (status === MAINTENANCE_STATUS.COMPLETED) {
      ticket.completedAt = new Date();
      ticket.verifiedBy = req.user._id;
      ticket.verifiedAt = new Date();
    }

    if (status === MAINTENANCE_STATUS.CLOSED || status === MAINTENANCE_STATUS.COMPLETED) {
      if (status === MAINTENANCE_STATUS.CLOSED) ticket.closedAt = new Date();
      if (ticket.roomId && ticket.takesRoomOutOfService) {
        await restoreRoomIfEligible(req.hotelId, ticket.roomId, ticket._id);
      }
      if (ticket.assetId) {
        const asset = await Asset.findOne({ _id: ticket.assetId, hotelId: req.hotelId });
        if (asset && asset.status === 'under_maintenance') {
          asset.status = 'active';
          asset.updatedBy = req.user._id;
          await asset.save();
          await AssetHistory.create({
            hotelId: req.hotelId,
            assetId: asset._id,
            eventType: 'maintenance_completed',
            previousValue: 'under_maintenance',
            newValue: 'active',
            roomId: ticket.roomId || null,
            relatedTicketId: ticket._id,
            cost: ticket.totalExpense || ticket.actualCost || 0,
            notes: `Maintenance ticket ${ticket.ticketNumber} ${status}`,
            performedBy: req.user._id
          });
        }
      }
    }

    await ticket.save();

    if (previousStatus !== ticket.status || technician) {
      await MaintenanceLog.create({
        hotelId: req.hotelId,
        ticketId: ticket._id,
        action: technician ? (previousTechnician ? 'reassigned' : 'assigned') : 'status_changed',
        previousStatus,
        newStatus: ticket.status,
        notes: resolutionNotes || (technician ? `Assigned to ${technician.name}` : `Status changed from ${previousStatus} to ${ticket.status}`),
        performedBy: req.user._id
      });
    }

    if (status || assignedTechnician) {
      const eventType = status ? `maintenance_${status}` : 'maintenance_ticket_reassigned';
      if (assignedTechnician && String(assignedTechnician) !== previousTechnician) {
        await notifyUsers({
          hotelId: req.hotelId,
          userIds: [technician._id],
          roles: [ROLES.MAINTENANCE_STAFF],
          title: 'Maintenance request assigned',
          message: `Maintenance ticket ${ticket.ticketNumber} has been assigned to you.`,
          module: 'maintenance',
          eventType: 'maintenance_ticket_assigned',
          relatedRecordId: ticket._id,
          priority: ticket.priority === PRIORITY.CRITICAL ? 'critical' : 'high',
          link: '/maintenance',
          eventId: `maintenance-reassigned:${ticket._id}:${ticket.assignedAt.getTime()}`
        });
        await logAudit({
          hotelId: req.hotelId,
          action: 'REASSIGN_MAINTENANCE_TICKET',
          entity: 'MaintenanceTicket',
          entityId: ticket._id,
          details: {
            previousAssignee: previousTechnician,
            assignedTo: String(technician._id),
            assignedAt: ticket.assignedAt
          },
          req
        });
      }
      await notifyRoles({
        hotelId: req.hotelId,
        roles: [ROLES.HOTEL_ADMIN],
        title: 'Maintenance ticket updated',
        message: `Maintenance ticket ${ticket.ticketNumber} is now ${ticket.status}.`,
        module: 'maintenance',
        eventType,
        relatedRecordId: ticket._id,
        priority: ticket.priority === PRIORITY.CRITICAL ? 'critical' : 'medium',
        link: '/maintenance',
        eventId: `maintenance-update:${ticket._id}:${ticket.updatedAt?.getTime?.() || Date.now()}`
      });
    }

    res.json({
      success: true,
      message: `Ticket updated. Status: ${ticket.status}.`,
      data: ticket
    });
  } catch (err) {
    next(err);
  }
};

// ──────────────────────────────────────────────────────────────
// 2. VERIFY & REOPEN WORKFLOW
// ──────────────────────────────────────────────────────────────
export const verifyTicket = async (req, res, next) => {
  try {
    if (!isAdminOrManager(req.user.role)) {
      return res.status(403).json({ success: false, message: 'Only authorized managers can verify maintenance completion.' });
    }
    const { approved = true, verificationNotes = '', restoreRoom = true } = req.body;
    const ticket = await MaintenanceTicket.findOne({ _id: req.params.id, hotelId: req.hotelId });
    if (!ticket) return res.status(404).json({ success: false, message: 'Ticket not found.' });

    if (![MAINTENANCE_STATUS.PENDING_VERIFICATION, MAINTENANCE_STATUS.RESOLVED].includes(ticket.status)) {
      return res.status(409).json({ success: false, message: 'Only tickets pending verification can be verified.' });
    }

    const prevStatus = ticket.status;
    if (approved) {
      ticket.status = MAINTENANCE_STATUS.COMPLETED;
      ticket.verifiedBy = req.user._id;
      ticket.verifiedAt = new Date();
      ticket.completedAt = new Date();
      ticket.verificationNotes = String(verificationNotes || '').trim();
      await ticket.save();

      if (restoreRoom && ticket.roomId && ticket.takesRoomOutOfService) {
        await restoreRoomIfEligible(req.hotelId, ticket.roomId, ticket._id);
      }
      if (ticket.assetId) {
        const asset = await Asset.findOne({ _id: ticket.assetId, hotelId: req.hotelId });
        if (asset && asset.status === 'under_maintenance') {
          asset.status = 'active';
          asset.updatedBy = req.user._id;
          await asset.save();
          await AssetHistory.create({
            hotelId: req.hotelId,
            assetId: asset._id,
            eventType: 'maintenance_completed',
            previousValue: 'under_maintenance',
            newValue: 'active',
            roomId: ticket.roomId || null,
            relatedTicketId: ticket._id,
            cost: ticket.totalExpense || ticket.actualCost || 0,
            notes: `Verified completion of ticket ${ticket.ticketNumber}`,
            performedBy: req.user._id
          });
        }
      }

      await MaintenanceLog.create({
        hotelId: req.hotelId,
        ticketId: ticket._id,
        action: 'verified',
        previousStatus: prevStatus,
        newStatus: MAINTENANCE_STATUS.COMPLETED,
        notes: verificationNotes || 'Completion verified and approved.',
        performedBy: req.user._id
      });

      return res.json({ success: true, message: 'Maintenance ticket verified and completed.', data: ticket });
    } else {
      const reason = String(verificationNotes || '').trim();
      if (!reason) {
        return res.status(400).json({ success: false, message: 'Provide a reason when rejecting verification.' });
      }
      ticket.status = MAINTENANCE_STATUS.IN_PROGRESS;
      ticket.reopenCount = (ticket.reopenCount || 0) + 1;
      ticket.reopenReason = reason;
      await ticket.save();

      await MaintenanceLog.create({
        hotelId: req.hotelId,
        ticketId: ticket._id,
        action: 'reopened',
        previousStatus: prevStatus,
        newStatus: MAINTENANCE_STATUS.IN_PROGRESS,
        notes: `Verification failed: ${reason}`,
        performedBy: req.user._id
      });

      return res.json({ success: true, message: 'Ticket verification failed and reopened to In Progress.', data: ticket });
    }
  } catch (err) {
    next(err);
  }
};

export const reopenTicket = async (req, res, next) => {
  try {
    if (!isAdminOnly(req.user.role)) {
      return res.status(403).json({ success: false, message: 'Only administrators can reopen completed tickets.' });
    }
    const reason = String(req.body.reason || '').trim();
    if (!reason) return res.status(400).json({ success: false, message: 'A reason is required to reopen a ticket.' });

    const ticket = await MaintenanceTicket.findOne({ _id: req.params.id, hotelId: req.hotelId });
    if (!ticket) return res.status(404).json({ success: false, message: 'Ticket not found.' });

    if (![MAINTENANCE_STATUS.COMPLETED, MAINTENANCE_STATUS.RESOLVED, MAINTENANCE_STATUS.CLOSED].includes(ticket.status)) {
      return res.status(409).json({ success: false, message: 'Only completed or closed tickets can be reopened.' });
    }

    const prevStatus = ticket.status;
    ticket.status = ticket.assignedTechnician ? MAINTENANCE_STATUS.IN_PROGRESS : MAINTENANCE_STATUS.OPEN;
    ticket.reopenCount = (ticket.reopenCount || 0) + 1;
    ticket.reopenReason = reason;
    ticket.completedAt = undefined;
    ticket.closedAt = undefined;
    await ticket.save();

    await MaintenanceLog.create({
      hotelId: req.hotelId,
      ticketId: ticket._id,
      action: 'reopened',
      previousStatus: prevStatus,
      newStatus: ticket.status,
      notes: reason,
      performedBy: req.user._id
    });

    res.json({ success: true, message: 'Maintenance ticket reopened.', data: ticket });
  } catch (err) {
    next(err);
  }
};

// ──────────────────────────────────────────────────────────────
// 3. WORK LOGS & MAINTENANCE EXPENSES (WITH INVENTORY DEDUCTION)
// ──────────────────────────────────────────────────────────────
export const addWorkLog = async (req, res, next) => {
  try {
    const ticket = await MaintenanceTicket.findOne({ _id: req.params.id, hotelId: req.hotelId });
    if (!ticket) return res.status(404).json({ success: false, message: 'Ticket not found.' });

    const isManager = isAdminOrManager(req.user.role);
    if (!isManager && String(ticket.assignedTechnician) !== String(req.user._id)) {
      return res.status(403).json({ success: false, message: 'Only the assigned technician or operations can log work.' });
    }
    if ([MAINTENANCE_STATUS.COMPLETED, MAINTENANCE_STATUS.CLOSED].includes(ticket.status)) {
      return res.status(409).json({ success: false, message: 'Completed tickets cannot be edited without reopening.' });
    }

    const {
      diagnosis = '',
      workPerformed = '',
      sparePartsUsed = [],
      labourCharges = 0,
      additionalExpenses = 0,
      completionNotes = '',
      timeSpentMinutes = 0,
      completionDate = null,
      submitForVerification = false
    } = req.body;

    const parsedParts = typeof sparePartsUsed === 'string'
      ? (() => { try { return JSON.parse(sparePartsUsed); } catch { return []; } })()
      : (Array.isArray(sparePartsUsed) ? sparePartsUsed : []);

    const labourNum = Number(labourCharges || 0);
    const additionalNum = Number(additionalExpenses || 0);
    const timeNum = Number(timeSpentMinutes || 0);
    if (!Number.isFinite(labourNum) || labourNum < 0) {
      return res.status(400).json({ success: false, message: 'Labour charges must be a non-negative number.' });
    }
    if (!Number.isFinite(additionalNum) || additionalNum < 0) {
      return res.status(400).json({ success: false, message: 'Additional expenses must be a non-negative number.' });
    }
    if (!Number.isFinite(timeNum) || timeNum < 0) {
      return res.status(400).json({ success: false, message: 'Time spent must be a non-negative number.' });
    }
    for (const part of parsedParts) {
      const pQty = Number(part?.quantity ?? 1);
      if (!Number.isFinite(pQty) || pQty <= 0) {
        return res.status(400).json({ success: false, message: 'Spare part quantity must be greater than zero.' });
      }
    }
    if (completionDate) {
      const compDt = new Date(completionDate);
      if (Number.isNaN(compDt.getTime())) {
        return res.status(400).json({ success: false, message: 'Invalid completion date.' });
      }
      if (ticket.createdAt && compDt < new Date(ticket.createdAt)) {
        return res.status(400).json({ success: false, message: 'Completion date cannot be earlier than ticket creation date.' });
      }
    }

    const beforeFiles = req.files?.beforeImages || [];
    const afterFiles = req.files?.afterImages || [];
    const beforeImages = beforeFiles.map((f) => `/uploads/operations/${f.filename}`);
    const afterImages = afterFiles.map((f) => `/uploads/operations/${f.filename}`);

    const prevStatus = ticket.status;
    let newStatus = ticket.status;
    if (submitForVerification === true || submitForVerification === 'true') {
      newStatus = MAINTENANCE_STATUS.PENDING_VERIFICATION;
      ticket.status = newStatus;
      if (completionNotes) ticket.resolutionNotes = completionNotes;
      await ticket.save();
    }

    const log = await MaintenanceLog.create({
      hotelId: req.hotelId,
      ticketId: ticket._id,
      action: 'work_log',
      previousStatus: prevStatus,
      newStatus,
      diagnosis: String(diagnosis || '').trim(),
      workPerformed: String(workPerformed || '').trim(),
      sparePartsUsed: parsedParts,
      labourCharges: labourNum,
      additionalExpenses: additionalNum,
      beforeImages,
      afterImages,
      completionNotes: String(completionNotes || '').trim(),
      timeSpentMinutes: timeNum,
      completionDate: completionDate || null,
      performedBy: req.user._id
    });

    res.status(201).json({ success: true, message: 'Maintenance work log recorded.', data: { log, ticket } });
  } catch (err) {
    next(err);
  }
};

export const deleteTicketBlocked = async (req, res) => {
  return res.status(403).json({
    success: false,
    message: 'Maintenance tickets cannot be permanently deleted to preserve audit and repair history.'
  });
};

export const recordExpense = async (req, res, next) => {
  try {
    const ticket = await MaintenanceTicket.findOne({ _id: req.params.id, hotelId: req.hotelId });
    if (!ticket) return res.status(404).json({ success: false, message: 'Ticket not found.' });

    const isManager = isAdminOrManager(req.user.role);
    if (!isManager && String(ticket.assignedTechnician) !== String(req.user._id)) {
      return res.status(403).json({ success: false, message: 'Only the assigned technician or operations can record maintenance expenses.' });
    }

    const {
      expenseCategory = 'spare_parts',
      sparePart = '',
      inventoryItemId = null,
      quantity = 0,
      unitPrice = 0,
      labourCost = req.body.labourCharges ?? 0,
      otherExpenses = req.body.otherCharges ?? 0,
      vendorDetails = req.body.vendorName ?? '',
      notes = ''
    } = req.body;

    const qty = Number(quantity || 0);
    const price = Number(unitPrice || 0);
    const labour = Number(labourCost || 0);
    const other = Number(otherExpenses || 0);
    if (qty < 0 || price < 0 || labour < 0 || other < 0) {
      return res.status(400).json({ success: false, message: 'Expense amounts and quantity cannot be negative.' });
    }

    const invoiceAttachment = req.file ? `/uploads/operations/${req.file.filename}` : '';

    let createdExpense;
    const session = await mongoose.startSession();
    try {
      await session.withTransaction(async () => {
        let invTxId = null;
        let resolvedSparePart = String(sparePart || '').trim();
        let resolvedUnitPrice = price;

        if (inventoryItemId && qty > 0) {
          const item = await RoomInventoryItem.findOne({ _id: inventoryItemId, hotelId: req.hotelId }).session(session);
          if (!item) {
            const err = new Error('Selected inventory spare part not found in this hotel.');
            err.statusCode = 404;
            throw err;
          }
          if (item.currentStock < qty) {
            const err = new Error(`Insufficient inventory stock for ${item.itemName}. Available: ${item.currentStock}`);
            err.statusCode = 400;
            throw err;
          }
          const prevStock = item.currentStock;
          item.currentStock = Math.round((prevStock - qty) * 1000) / 1000;
          await item.save({ session });

          if (!resolvedSparePart) resolvedSparePart = `${item.itemName} (${item.itemCode})`;
          if (!resolvedUnitPrice) resolvedUnitPrice = item.unitPurchasePrice || 0;

          const [invTx] = await RoomInventoryTransaction.create([{
            hotelId: req.hotelId,
            propertyId: ticket.propertyId || req.propertyId || null,
            roomId: ticket.roomId || null,
            itemId: item._id,
            transactionType: 'maintenance_spare_part',
            quantity: qty,
            previousQuantity: prevStock,
            updatedQuantity: item.currentStock,
            reason: `Used as spare part for maintenance ticket ${ticket.ticketNumber}`,
            staffId: req.user._id,
            referenceType: 'maintenance',
            referenceId: ticket._id
          }], { session });
          invTxId = invTx._id;
        }

        const totalExpense = Math.round(((qty * resolvedUnitPrice) + labour + other) * 100) / 100;

        const [exp] = await MaintenanceExpense.create([{
          hotelId: req.hotelId,
          propertyId: ticket.propertyId || req.propertyId || null,
          ticketId: ticket._id,
          assetId: ticket.assetId || null,
          roomId: ticket.roomId || null,
          expenseCategory,
          sparePart: resolvedSparePart,
          inventoryItemId: inventoryItemId || null,
          inventoryTransactionId: invTxId,
          quantity: qty,
          unitPrice: resolvedUnitPrice,
          labourCost: labour,
          otherExpenses: other,
          totalExpense,
          vendorDetails: String(vendorDetails || '').trim(),
          invoiceAttachment,
          notes: String(notes || '').trim(),
          recordedBy: req.user._id
        }], { session });
        createdExpense = exp;

        ticket.totalExpense = Math.round(((ticket.totalExpense || 0) + totalExpense) * 100) / 100;
        ticket.actualCost = ticket.totalExpense;
        await ticket.save({ session });

        if (ticket.assetId) {
          const asset = await Asset.findOne({ _id: ticket.assetId, hotelId: req.hotelId }).session(session);
          if (asset) {
            asset.totalRepairExpenditure = Math.round(((asset.totalRepairExpenditure || 0) + totalExpense) * 100) / 100;
            await asset.save({ session });
            await AssetHistory.create([{
              hotelId: req.hotelId,
              assetId: asset._id,
              eventType: 'repair_expense',
              roomId: ticket.roomId || null,
              relatedTicketId: ticket._id,
              cost: totalExpense,
              notes: `Maintenance expense (${expenseCategory}): ${resolvedSparePart || notes || ticket.ticketNumber}`,
              performedBy: req.user._id
            }], { session });
          }
        }

        await MaintenanceLog.create([{
          hotelId: req.hotelId,
          ticketId: ticket._id,
          action: 'expense_recorded',
          previousStatus: ticket.status,
          newStatus: ticket.status,
          labourCharges: labour,
          additionalExpenses: other,
          notes: `Recorded expense of ${totalExpense}${resolvedSparePart ? ` (${resolvedSparePart} x ${qty})` : ''}`,
          performedBy: req.user._id
        }], { session });
      });
    } finally {
      await session.endSession();
    }

    res.status(201).json({
      success: true,
      message: 'Maintenance expense recorded.',
      data: createdExpense
    });
  } catch (err) {
    next(err);
  }
};

export const getExpenses = async (req, res, next) => {
  try {
    const { ticketId, assetId, roomId, startDate, endDate } = req.query;
    const filter = { hotelId: req.hotelId };
    if (ticketId) filter.ticketId = ticketId;
    if (assetId) filter.assetId = assetId;
    if (roomId) filter.roomId = roomId;
    if (startDate || endDate) {
      filter.expenseDate = {};
      if (startDate) filter.expenseDate.$gte = new Date(startDate);
      if (endDate) filter.expenseDate.$lte = new Date(`${endDate}T23:59:59.999Z`);
    }

    const expenses = await MaintenanceExpense.find(filter)
      .populate('ticketId', 'ticketNumber issueTitle status')
      .populate('assetId', 'assetCode name')
      .populate('roomId', 'roomNumber floor')
      .populate('inventoryItemId', 'itemCode itemName baseUnit')
      .populate('recordedBy', 'name')
      .sort({ expenseDate: -1 })
      .lean();

    const totalExpenditure = Math.round(expenses.reduce((s, e) => s + Number(e.totalExpense || 0), 0) * 100) / 100;
    res.json({ success: true, data: expenses, totalExpenditure });
  } catch (err) {
    next(err);
  }
};

// ──────────────────────────────────────────────────────────────
// 4. TECHNICIAN WORKLOAD & ASSIGNMENT ACCEPT/REJECT
// ──────────────────────────────────────────────────────────────
export const getTechnicianWorkload = async (req, res, next) => {
  try {
    const technicians = await User.find({
      hotelId: req.hotelId,
      role: ROLES.MAINTENANCE_STAFF,
      isActive: true
    }).select('_id name email phone').lean();

    const tickets = await MaintenanceTicket.find({
      hotelId: req.hotelId,
      assignedTechnician: { $ne: null }
    }).select('assignedTechnician status priority targetCompletionDate').lean();

    const now = new Date();
    const workload = technicians.map((tech) => {
      const assigned = tickets.filter((t) => String(t.assignedTechnician) === String(tech._id));
      const completed = assigned.filter((t) => [MAINTENANCE_STATUS.COMPLETED, MAINTENANCE_STATUS.RESOLVED, MAINTENANCE_STATUS.CLOSED].includes(t.status)).length;
      const pending = assigned.filter((t) => ![MAINTENANCE_STATUS.COMPLETED, MAINTENANCE_STATUS.RESOLVED, MAINTENANCE_STATUS.CLOSED, MAINTENANCE_STATUS.REJECTED].includes(t.status)).length;
      const inProgress = assigned.filter((t) => t.status === MAINTENANCE_STATUS.IN_PROGRESS).length;
      const overdue = assigned.filter((t) => (
        t.targetCompletionDate
        && new Date(t.targetCompletionDate) < now
        && ![MAINTENANCE_STATUS.COMPLETED, MAINTENANCE_STATUS.RESOLVED, MAINTENANCE_STATUS.CLOSED].includes(t.status)
      )).length;
      return {
        ...tech,
        totalAssigned: assigned.length,
        pending,
        inProgress,
        completed,
        overdue
      };
    });

    res.json({ success: true, data: workload });
  } catch (err) {
    next(err);
  }
};

const assignmentPendingFilter = {
  $or: [{ assignmentStatus: 'pending' }, { assignmentStatus: { $exists: false } }]
};

const canManageAssignment = (ticket, user) =>
  String(ticket.assignedTechnician?._id || ticket.assignedTechnician) === String(user._id)
  || isAdminOrManager(user.role);

export const acceptTicketAssignment = async (req, res, next) => {
  try {
    const ticket = await MaintenanceTicket.findOne({ _id: req.params.id, hotelId: req.hotelId });
    if (!ticket) return res.status(404).json({ success: false, message: 'Ticket not found.' });
    if (!ticket.assignedTechnician || !canManageAssignment(ticket, req.user)) {
      return res.status(403).json({ success: false, message: 'Only the assigned technician or hotel operations can accept this ticket.' });
    }

    const acceptedAt = new Date();
    const updatedTicket = await MaintenanceTicket.findOneAndUpdate({
      _id: ticket._id,
      hotelId: req.hotelId,
      assignedTechnician: ticket.assignedTechnician,
      ...assignmentPendingFilter,
      status: { $nin: [MAINTENANCE_STATUS.RESOLVED, MAINTENANCE_STATUS.CLOSED, MAINTENANCE_STATUS.COMPLETED, MAINTENANCE_STATUS.REJECTED] }
    }, {
      $set: { assignmentStatus: 'accepted', acceptedBy: req.user._id, acceptedAt },
      $push: {
        assignmentHistory: {
          action: 'accepted',
          actorId: req.user._id,
          assignedTo: ticket.assignedTechnician,
          timestamp: acceptedAt
        }
      }
    }, { new: true, runValidators: true });

    if (!updatedTicket) {
      return res.status(409).json({ success: false, message: 'This ticket has already been accepted, rejected, or completed.' });
    }
    await MaintenanceLog.create({
      hotelId: req.hotelId,
      ticketId: updatedTicket._id,
      action: 'accepted',
      previousStatus: updatedTicket.status,
      newStatus: updatedTicket.status,
      notes: 'Assignment accepted by technician',
      performedBy: req.user._id
    });
    await logAudit({
      hotelId: req.hotelId,
      action: 'ACCEPT_MAINTENANCE_TICKET',
      entity: 'MaintenanceTicket',
      entityId: updatedTicket._id,
      req
    });
    res.json({ success: true, message: 'Ticket assignment accepted.', data: updatedTicket });
  } catch (err) {
    next(err);
  }
};

export const rejectTicketAssignment = async (req, res, next) => {
  try {
    const reason = typeof req.body.reason === 'string' ? req.body.reason.trim() : '';
    if (!reason) return res.status(400).json({ success: false, message: 'A rejection reason is required.' });

    const ticket = await MaintenanceTicket.findOne({ _id: req.params.id, hotelId: req.hotelId })
      .populate('assignedTechnician', 'name');
    if (!ticket) return res.status(404).json({ success: false, message: 'Ticket not found.' });
    if (!ticket.assignedTechnician || !canManageAssignment(ticket, req.user)) {
      return res.status(403).json({ success: false, message: 'Only the assigned technician or hotel operations can reject this ticket.' });
    }

    const rejectedAt = new Date();
    const updatedTicket = await MaintenanceTicket.findOneAndUpdate({
      _id: ticket._id,
      hotelId: req.hotelId,
      assignedTechnician: ticket.assignedTechnician._id,
      ...assignmentPendingFilter,
      status: { $nin: [MAINTENANCE_STATUS.RESOLVED, MAINTENANCE_STATUS.CLOSED, MAINTENANCE_STATUS.COMPLETED, MAINTENANCE_STATUS.REJECTED] }
    }, {
      $set: {
        status: MAINTENANCE_STATUS.REJECTED,
        assignmentStatus: 'rejected',
        rejectionReason: reason,
        rejectedBy: req.user._id,
        rejectedAt
      },
      $push: {
        assignmentHistory: {
          action: 'rejected',
          actorId: req.user._id,
          assignedTo: ticket.assignedTechnician._id,
          timestamp: rejectedAt,
          reason
        }
      }
    }, { new: true, runValidators: true });
    if (!updatedTicket) {
      return res.status(409).json({ success: false, message: 'Only pending, unfinished assignments can be rejected.' });
    }

    await MaintenanceLog.create({
      hotelId: req.hotelId,
      ticketId: ticket._id,
      action: 'rejected',
      previousStatus: ticket.status,
      newStatus: MAINTENANCE_STATUS.REJECTED,
      notes: reason,
      performedBy: req.user._id
    });

    await notifyJobRejection({
      hotelId: req.hotelId,
      jobId: ticket._id,
      jobReference: ticket.ticketNumber,
      jobTitle: ticket.issueDescription,
      assignedTo: ticket.assignedTechnician._id,
      assignedBy: ticket.assignedBy,
      assigneeName: ticket.assignedTechnician.name,
      actorId: req.user._id,
      reason,
      rejectedAt,
      module: 'maintenance',
      eventType: 'maintenance_ticket_rejected',
      link: '/maintenance'
    });
    await logAudit({
      hotelId: req.hotelId,
      action: 'REJECT_MAINTENANCE_TICKET',
      entity: 'MaintenanceTicket',
      entityId: ticket._id,
      details: { reason, assignedTo: String(ticket.assignedTechnician._id), rejectedAt },
      req
    });
    res.json({ success: true, message: 'Ticket rejected and the assigned team has been notified.', data: updatedTicket });
  } catch (err) {
    next(err);
  }
};

// ──────────────────────────────────────────────────────────────
// 5. PREVENTIVE MAINTENANCE SCHEDULING
// ──────────────────────────────────────────────────────────────
export const getPreventiveSchedules = async (req, res, next) => {
  try {
    const { status = 'all' } = req.query;
    const filter = { hotelId: req.hotelId };
    if (status === 'active') filter.isActive = true;
    else if (status === 'inactive') filter.isActive = false;

    const schedules = await PreventiveMaintenanceSchedule.find(filter)
      .populate('assetId', 'assetCode name')
      .populate('roomId', 'roomNumber floor')
      .populate('assignedTechnician', 'name')
      .sort({ nextDueDate: 1 })
      .lean();

    const now = new Date();
    const enriched = schedules.map((s) => {
      const due = new Date(s.nextDueDate);
      const daysUntilDue = Math.ceil((due - now) / (1000 * 60 * 60 * 24));
      return {
        ...s,
        isOverdue: s.isActive && due < now,
        isDueSoon: s.isActive && due >= now && daysUntilDue <= (s.reminderDaysBefore || 3),
        daysUntilDue
      };
    });

    res.json({ success: true, data: enriched });
  } catch (err) {
    next(err);
  }
};

export const createPreventiveSchedule = async (req, res, next) => {
  try {
    if (!isAdminOrManager(req.user.role)) {
      return res.status(403).json({ success: false, message: 'Only administrators can create preventive maintenance schedules.' });
    }
    const {
      title,
      description = '',
      category = 'general_maintenance',
      assetId = null,
      roomId = null,
      frequencyDays = 30,
      reminderDaysBefore = 3,
      nextDueDate,
      assignedTechnician = null,
      priority = PRIORITY.MEDIUM
    } = req.body;

    if (!title || !String(title).trim()) {
      return res.status(400).json({ success: false, message: 'Schedule title is required.' });
    }
    const freq = Number(frequencyDays);
    if (!Number.isFinite(freq) || freq < 1) {
      return res.status(400).json({ success: false, message: 'Frequency (days) must be at least 1.' });
    }

    let due;
    if (nextDueDate !== undefined && nextDueDate !== null && nextDueDate !== '') {
      due = new Date(nextDueDate);
      if (Number.isNaN(due.getTime())) {
        return res.status(400).json({ success: false, message: 'Invalid next due date.' });
      }
    } else {
      due = new Date(Date.now() + freq * 24 * 60 * 60 * 1000);
    }

    if (assetId) {
      const asset = await Asset.findOne({ _id: assetId, hotelId: req.hotelId }).select('status').lean();
      if (!asset) return res.status(404).json({ success: false, message: 'Asset not found in this hotel.' });
      if (['retired', 'disposed'].includes(asset.status)) {
        return res.status(409).json({ success: false, message: `Cannot schedule preventive maintenance for a ${asset.status} asset.` });
      }
    }

    const schedule = await PreventiveMaintenanceSchedule.create({
      hotelId: req.hotelId,
      propertyId: req.propertyId || null,
      title: String(title).trim(),
      description: String(description || '').trim(),
      category,
      assetId: assetId || null,
      roomId: roomId || null,
      frequencyDays: freq,
      reminderDaysBefore: Number(reminderDaysBefore || 3),
      nextDueDate: due,
      assignedTechnician: assignedTechnician || null,
      priority,
      isActive: true,
      createdBy: req.user._id,
      updatedBy: req.user._id
    });

    res.status(201).json({ success: true, message: 'Preventive maintenance schedule created.', data: schedule });
  } catch (err) {
    next(err);
  }
};

export const updatePreventiveSchedule = async (req, res, next) => {
  try {
    if (!isAdminOrManager(req.user.role)) {
      return res.status(403).json({ success: false, message: 'Only administrators can update preventive schedules.' });
    }
    const schedule = await PreventiveMaintenanceSchedule.findOne({ _id: req.params.id, hotelId: req.hotelId });
    if (!schedule) return res.status(404).json({ success: false, message: 'Preventive schedule not found.' });

    if (req.body.frequencyDays !== undefined) {
      const fNum = Number(req.body.frequencyDays);
      if (!Number.isFinite(fNum) || fNum < 1) {
        return res.status(400).json({ success: false, message: 'Frequency (days) must be at least 1.' });
      }
    }
    if (req.body.nextDueDate !== undefined && req.body.nextDueDate !== null && req.body.nextDueDate !== '') {
      const d = new Date(req.body.nextDueDate);
      if (Number.isNaN(d.getTime())) {
        return res.status(400).json({ success: false, message: 'Invalid next due date.' });
      }
    }
    if (req.body.assetId) {
      const asset = await Asset.findOne({ _id: req.body.assetId, hotelId: req.hotelId }).select('status').lean();
      if (!asset) return res.status(404).json({ success: false, message: 'Asset not found in this hotel.' });
      if (['retired', 'disposed'].includes(asset.status)) {
        return res.status(409).json({ success: false, message: `Cannot schedule preventive maintenance for a ${asset.status} asset.` });
      }
    }

    const fields = ['title', 'description', 'category', 'assetId', 'roomId', 'frequencyDays', 'reminderDaysBefore', 'nextDueDate', 'assignedTechnician', 'priority', 'isActive'];
    for (const f of fields) {
      if (req.body[f] !== undefined) {
        schedule[f] = req.body[f] === '' && ['assetId', 'roomId', 'assignedTechnician'].includes(f) ? null : req.body[f];
      }
    }
    schedule.updatedBy = req.user._id;
    await schedule.save();
    res.json({ success: true, message: 'Preventive schedule updated.', data: schedule });
  } catch (err) {
    next(err);
  }
};

export const completePreventiveSchedule = async (req, res, next) => {
  try {
    const schedule = await PreventiveMaintenanceSchedule.findOne({ _id: req.params.id, hotelId: req.hotelId });
    if (!schedule) return res.status(404).json({ success: false, message: 'Preventive schedule not found.' });

    const { notes = '', cost = 0, ticketId = null } = req.body;
    const cleanNotes = String(notes || '').trim();
    if (!cleanNotes) {
      return res.status(400).json({ success: false, message: 'Work log notes are required to complete preventive maintenance.' });
    }
    const costNum = Number(cost || 0);
    if (!Number.isFinite(costNum) || costNum < 0) {
      return res.status(400).json({ success: false, message: 'Cost must be a non-negative number.' });
    }

    const now = new Date();
    schedule.completedHistory.push({
      completedAt: now,
      completedBy: req.user._id,
      ticketId: ticketId || null,
      notes: cleanNotes,
      cost: costNum
    });
    schedule.lastCompletedDate = now;
    schedule.nextDueDate = new Date(now.getTime() + schedule.frequencyDays * 24 * 60 * 60 * 1000);
    schedule.updatedBy = req.user._id;
    await schedule.save();

    res.json({ success: true, message: 'Preventive maintenance logged and next due date scheduled.', data: schedule });
  } catch (err) {
    next(err);
  }
};

export const generatePreventiveTicket = async (req, res, next) => {
  try {
    if (!isAdminOrManager(req.user.role)) {
      return res.status(403).json({ success: false, message: 'Only authorized managers can generate preventive tasks.' });
    }
    const schedule = await PreventiveMaintenanceSchedule.findOne({ _id: req.params.id, hotelId: req.hotelId })
      .populate('roomId', 'roomNumber floor propertyId')
      .populate('assetId', 'name assetCode status');
    if (!schedule) return res.status(404).json({ success: false, message: 'Preventive schedule not found.' });
    if (schedule.assetId && ['retired', 'disposed'].includes(schedule.assetId.status)) {
      return res.status(409).json({ success: false, message: `Cannot generate preventive ticket for a ${schedule.assetId.status} asset.` });
    }

    const existingOpen = await MaintenanceTicket.findOne({
      hotelId: req.hotelId,
      preventiveScheduleId: schedule._id,
      status: { $nin: [MAINTENANCE_STATUS.COMPLETED, MAINTENANCE_STATUS.RESOLVED, MAINTENANCE_STATUS.CLOSED, MAINTENANCE_STATUS.REJECTED] }
    }).select('_id ticketNumber').lean();
    if (existingOpen) {
      return res.status(409).json({
        success: false,
        message: `An active preventive maintenance ticket (${existingOpen.ticketNumber}) already exists for this schedule.`,
        data: existingOpen
      });
    }

    const ticketNumber = generateReference('PMN');
    const assignedAt = schedule.assignedTechnician ? new Date() : null;
    const ticket = await MaintenanceTicket.create({
      hotelId: req.hotelId,
      propertyId: schedule.roomId?.propertyId || req.propertyId,
      ticketNumber,
      roomId: schedule.roomId?._id || null,
      roomNumber: schedule.roomId?.roomNumber || '',
      floor: schedule.roomId?.floor || '',
      assetId: schedule.assetId?._id || null,
      equipmentName: schedule.assetId?.name || schedule.title,
      issueTitle: `[PM] ${schedule.title}`,
      category: ['electrical', 'plumbing', 'air_conditioning', 'hvac', 'furniture', 'electronics', 'painting', 'cleaning', 'general_maintenance'].includes(schedule.category)
        ? schedule.category
        : 'general_maintenance',
      issueDescription: schedule.description || `Scheduled preventive maintenance: ${schedule.title}`,
      priority: schedule.priority,
      status: schedule.assignedTechnician ? MAINTENANCE_STATUS.ASSIGNED : MAINTENANCE_STATUS.OPEN,
      reportedBy: req.user._id,
      assignedTechnician: schedule.assignedTechnician || null,
      assignedBy: schedule.assignedTechnician ? req.user._id : null,
      assignedAt,
      targetCompletionDate: schedule.nextDueDate,
      preventiveScheduleId: schedule._id
    });

    await MaintenanceLog.create({
      hotelId: req.hotelId,
      ticketId: ticket._id,
      action: 'created',
      previousStatus: '',
      newStatus: ticket.status,
      notes: `Generated from preventive maintenance schedule "${schedule.title}"`,
      performedBy: req.user._id
    });

    res.status(201).json({ success: true, message: `Preventive ticket ${ticketNumber} generated.`, data: ticket });
  } catch (err) {
    next(err);
  }
};

export const sendPreventiveReminders = async (req, res, next) => {
  try {
    if (!isAdminOrManager(req.user.role)) {
      return res.status(403).json({ success: false, message: 'Only administrators can trigger preventive maintenance reminders.' });
    }
    const schedules = await PreventiveMaintenanceSchedule.find({ hotelId: req.hotelId, isActive: true }).lean();
    const now = new Date();
    const dueList = [];

    for (const s of schedules) {
      const due = new Date(s.nextDueDate);
      const daysUntilDue = Math.ceil((due - now) / (1000 * 60 * 60 * 24));
      const isOverdue = due < now;
      const isDueSoon = !isOverdue && daysUntilDue <= (s.reminderDaysBefore || 3);
      if (isOverdue || isDueSoon) {
        dueList.push({ scheduleId: s._id, title: s.title, nextDueDate: s.nextDueDate, isOverdue, daysUntilDue });
        await notifyRoles({
          hotelId: req.hotelId,
          roles: [ROLES.HOTEL_ADMIN],
          title: isOverdue ? 'Preventive Maintenance Overdue' : 'Preventive Maintenance Due Soon',
          message: `Schedule "${s.title}" is ${isOverdue ? 'overdue' : `due in ${daysUntilDue} day(s)`}.`,
          module: 'maintenance',
          eventType: 'preventive_maintenance_reminder',
          relatedRecordId: s._id,
          priority: isOverdue ? 'high' : 'medium',
          link: '/maintenance',
          eventId: `pm-reminder-admin:${s._id}:${now.toISOString().slice(0, 10)}`
        });
        if (s.assignedTechnician) {
          await notifyUsers({
            hotelId: req.hotelId,
            userIds: [s.assignedTechnician],
            roles: [ROLES.MAINTENANCE_STAFF],
            title: isOverdue ? 'Preventive Maintenance Overdue' : 'Preventive Maintenance Due Soon',
            message: `Assigned schedule "${s.title}" is ${isOverdue ? 'overdue' : `due in ${daysUntilDue} day(s)`}.`,
            module: 'maintenance',
            eventType: 'preventive_maintenance_reminder',
            relatedRecordId: s._id,
            priority: isOverdue ? 'high' : 'medium',
            link: '/maintenance',
            eventId: `pm-reminder-tech:${s._id}:${now.toISOString().slice(0, 10)}`
          });
        }
      }
    }

    res.json({
      success: true,
      message: `Sent reminders for ${dueList.length} preventive maintenance schedule(s).`,
      data: { remindersSent: dueList.length, schedules: dueList }
    });
  } catch (err) {
    next(err);
  }
};

// ──────────────────────────────────────────────────────────────
// 6. MAINTENANCE REPORTS & CSV EXPORT
// ──────────────────────────────────────────────────────────────
export const getMaintenanceReports = async (req, res, next) => {
  try {
    const { type = 'open', roomId, floor, category, startDate, endDate, format } = req.query;
    const dateFilter = {};
    if (startDate) dateFilter.$gte = new Date(startDate);
    if (endDate) dateFilter.$lte = new Date(`${endDate}T23:59:59.999Z`);

    let headers = [];
    let rows = [];

    if (type === 'technician_performance') {
      const techs = await User.find({ hotelId: req.hotelId, role: ROLES.MAINTENANCE_STAFF }).select('_id name email').lean();
      const tFilter = { hotelId: req.hotelId, assignedTechnician: { $ne: null } };
      if (Object.keys(dateFilter).length) tFilter.createdAt = dateFilter;
      const tickets = await MaintenanceTicket.find(tFilter).lean();
      headers = ['Technician', 'Email', 'Total Assigned', 'Completed', 'Pending', 'Overdue', 'Total Cost'];
      const now = new Date();
      rows = techs.map((tech) => {
        const list = tickets.filter((t) => String(t.assignedTechnician) === String(tech._id));
        const completed = list.filter((t) => [MAINTENANCE_STATUS.COMPLETED, MAINTENANCE_STATUS.RESOLVED, MAINTENANCE_STATUS.CLOSED].includes(t.status)).length;
        const pending = list.filter((t) => ![MAINTENANCE_STATUS.COMPLETED, MAINTENANCE_STATUS.RESOLVED, MAINTENANCE_STATUS.CLOSED, MAINTENANCE_STATUS.REJECTED].includes(t.status)).length;
        const overdue = list.filter((t) => t.targetCompletionDate && new Date(t.targetCompletionDate) < now && ![MAINTENANCE_STATUS.COMPLETED, MAINTENANCE_STATUS.RESOLVED, MAINTENANCE_STATUS.CLOSED].includes(t.status)).length;
        const totalCost = Math.round(list.reduce((s, t) => s + Number(t.totalExpense || t.actualCost || 0), 0) * 100) / 100;
        return { name: tech.name, email: tech.email, totalAssigned: list.length, completed, pending, overdue, totalCost };
      });
    } else if (type === 'expenditure') {
      const eFilter = { hotelId: req.hotelId };
      if (roomId && roomId !== 'all') eFilter.roomId = roomId;
      if (Object.keys(dateFilter).length) eFilter.expenseDate = dateFilter;
      const exps = await MaintenanceExpense.find(eFilter)
        .populate('ticketId', 'ticketNumber issueTitle category')
        .populate('assetId', 'assetCode name')
        .populate('roomId', 'roomNumber floor')
        .populate('recordedBy', 'name')
        .sort({ expenseDate: -1 })
        .lean();
      headers = ['Date', 'Ticket', 'Room', 'Asset', 'Category', 'Spare Part', 'Qty', 'Unit Price', 'Labour', 'Other', 'Total Expense', 'Vendor'];
      rows = exps.map((e) => ({
        date: e.expenseDate,
        ticketNumber: e.ticketId?.ticketNumber || '',
        roomNumber: e.roomId?.roomNumber || '-',
        asset: e.assetId ? `${e.assetId.assetCode} - ${e.assetId.name}` : '-',
        expenseCategory: e.expenseCategory,
        sparePart: e.sparePart || '-',
        quantity: e.quantity,
        unitPrice: e.unitPrice,
        labourCost: e.labourCost,
        otherExpenses: e.otherExpenses,
        totalExpense: e.totalExpense,
        vendorDetails: e.vendorDetails || '-'
      }));
    } else if (type === 'preventive_schedule') {
      const schedules = await PreventiveMaintenanceSchedule.find({ hotelId: req.hotelId })
        .populate('assetId', 'assetCode name')
        .populate('roomId', 'roomNumber floor')
        .populate('assignedTechnician', 'name')
        .sort({ nextDueDate: 1 })
        .lean();
      const now = new Date();
      headers = ['Title', 'Category', 'Room', 'Asset', 'Frequency (Days)', 'Next Due', 'Last Completed', 'Technician', 'Status'];
      rows = schedules.map((s) => ({
        title: s.title,
        category: s.category,
        roomNumber: s.roomId?.roomNumber || '-',
        asset: s.assetId ? `${s.assetId.assetCode} - ${s.assetId.name}` : '-',
        frequencyDays: s.frequencyDays,
        nextDueDate: s.nextDueDate,
        lastCompletedDate: s.lastCompletedDate || '-',
        technician: s.assignedTechnician?.name || 'Unassigned',
        status: !s.isActive ? 'Inactive' : new Date(s.nextDueDate) < now ? 'Overdue' : 'Scheduled'
      }));
    } else {
      const tFilter = { hotelId: req.hotelId };
      if (roomId && roomId !== 'all') tFilter.roomId = roomId;
      if (floor && floor !== 'all') tFilter.floor = floor;
      if (category && category !== 'all') tFilter.category = category;
      if (Object.keys(dateFilter).length) tFilter.createdAt = dateFilter;

      if (type === 'open') {
        tFilter.status = { $nin: [MAINTENANCE_STATUS.COMPLETED, MAINTENANCE_STATUS.RESOLVED, MAINTENANCE_STATUS.CLOSED, MAINTENANCE_STATUS.REJECTED] };
      } else if (type === 'completed') {
        tFilter.status = { $in: [MAINTENANCE_STATUS.COMPLETED, MAINTENANCE_STATUS.RESOLVED, MAINTENANCE_STATUS.CLOSED] };
      } else if (type === 'overdue') {
        tFilter.targetCompletionDate = { $lt: new Date() };
        tFilter.status = { $nin: [MAINTENANCE_STATUS.COMPLETED, MAINTENANCE_STATUS.RESOLVED, MAINTENANCE_STATUS.CLOSED] };
      } else if (type === 'asset_history') {
        tFilter.assetId = { $ne: null };
      } else if (type === 'room_history') {
        tFilter.roomId = tFilter.roomId || { $ne: null };
      }

      const tickets = await MaintenanceTicket.find(tFilter)
        .populate('roomId', 'roomNumber floor')
        .populate('assetId', 'assetCode name')
        .populate('assignedTechnician', 'name')
        .populate('reportedBy', 'name')
        .sort({ createdAt: -1 })
        .lean();

      headers = ['Ticket ID', 'Created', 'Room', 'Floor', 'Asset', 'Category', 'Title', 'Priority', 'Status', 'Technician', 'Target Date', 'Total Expense'];
      rows = tickets.map((t) => ({
        ticketNumber: t.ticketNumber,
        createdAt: t.createdAt,
        roomNumber: t.roomId?.roomNumber || t.roomNumber || '-',
        floor: t.roomId?.floor || t.floor || '-',
        asset: t.assetId ? `${t.assetId.assetCode} - ${t.assetId.name}` : '-',
        category: t.category,
        issueTitle: t.issueTitle || t.issueDescription,
        priority: t.priority,
        status: t.status,
        technician: t.assignedTechnician?.name || 'Unassigned',
        targetCompletionDate: t.targetCompletionDate || '-',
        totalExpense: t.totalExpense || t.actualCost || 0
      }));
    }

    if (format === 'csv') {
      const csv = toCsv(headers, rows.map((r) => Object.values(r)));
      res.setHeader('Content-Type', 'text/csv');
      res.setHeader('Content-Disposition', `attachment; filename="maintenance-${type}-report.csv"`);
      return res.send(csv);
    }

    res.json({ success: true, data: { type, headers, rows, total: rows.length } });
  } catch (err) {
    next(err);
  }
};
