import mongoose from 'mongoose';
import {
  RoomInspection,
  HousekeepingTask,
  Room,
  RoomInventory,
  RoomInventoryItem,
  RoomInventoryTransaction,
  Asset,
  AssetHistory,
  MaintenanceTicket,
  MaintenanceLog
} from '../models/index.js';
import { HOUSEKEEPING_STATUS, MAINTENANCE_STATUS, PRIORITY, ROOM_STATUS, ROLES } from '../config/constants.js';
import { generateReference } from '../utils/reference.js';
import { notifyRoles } from '../services/notificationService.js';

const isSupervisor = (role) => [ROLES.SUPER_ADMIN, ROLES.HOTEL_ADMIN, ROLES.RECEPTIONIST].includes(role);

export const getInspections = async (req, res, next) => {
  try {
    const { roomId, status } = req.query;
    const filter = { hotelId: req.hotelId };
    if (roomId && roomId !== 'all') filter.roomId = roomId;
    if (status && status !== 'all') filter.status = status;

    const inspections = await RoomInspection.find(filter)
      .populate('roomId', 'roomNumber floor roomStatus housekeepingStatus')
      .populate('inspectedBy', 'name role')
      .populate('verifiedBy', 'name')
      .populate('housekeepingTaskId', 'status taskType priority')
      .sort({ createdAt: -1 })
      .lean();

    res.json({ success: true, data: inspections });
  } catch (err) {
    next(err);
  }
};

export const getInspectionContextForTask = async (req, res, next) => {
  try {
    const task = await HousekeepingTask.findOne({ _id: req.params.taskId, hotelId: req.hotelId })
      .populate('roomId', 'roomNumber floor roomStatus housekeepingStatus roomTypeId');
    if (!task) return res.status(404).json({ success: false, message: 'Housekeeping task not found.' });

    const roomId = task.roomId?._id || task.roomId;
    const [existingInspection, roomInventory, roomAssets] = await Promise.all([
      RoomInspection.findOne({ hotelId: req.hotelId, housekeepingTaskId: task._id })
        .populate('inspectedBy', 'name')
        .populate('verifiedBy', 'name')
        .lean(),
      RoomInventory.find({ hotelId: req.hotelId, roomId })
        .populate('itemId', 'itemName itemCode categoryName baseUnit currentStock')
        .lean(),
      Asset.find({ hotelId: req.hotelId, assignedRoomId: roomId })
        .populate('categoryId', 'name')
        .lean()
    ]);

    res.json({
      success: true,
      data: {
        task,
        inspection: existingInspection,
        roomInventory,
        roomAssets
      }
    });
  } catch (err) {
    next(err);
  }
};

export const submitRoomInspection = async (req, res, next) => {
  try {
    if (![ROLES.SUPER_ADMIN, ROLES.HOTEL_ADMIN, ROLES.HOUSEKEEPING_STAFF, ROLES.RECEPTIONIST].includes(req.user.role)) {
      return res.status(403).json({ success: false, message: 'You are not authorized to perform room inspections.' });
    }
    const {
      housekeepingTaskId = null,
      roomId,
      inspectionType = 'checkout',
      checklist = {},
      inventoryChecks = [],
      assetChecks = [],
      remarks = '',
      submitForVerification = true
    } = req.body;

    const parsedChecklist = typeof checklist === 'string' ? JSON.parse(checklist) : checklist;
    const parsedInvChecks = typeof inventoryChecks === 'string' ? JSON.parse(inventoryChecks) : inventoryChecks;
    const parsedAssetChecks = typeof assetChecks === 'string' ? JSON.parse(assetChecks) : assetChecks;

    const isSubmitting = submitForVerification === true || submitForVerification === 'true';
    if (isSubmitting) {
      const requiredChecks = ['toiletriesVerified', 'linenVerified', 'waterBottlesVerified'];
      const missingChecks = requiredChecks.filter((key) => !parsedChecklist?.[key]);
      if (missingChecks.length > 0) {
        return res.status(400).json({
          success: false,
          message: 'Complete all mandatory room inspection checklist items before submitting.'
        });
      }
    }

    let task = null;
    let targetRoomId = roomId;
    if (housekeepingTaskId) {
      task = await HousekeepingTask.findOne({ _id: housekeepingTaskId, hotelId: req.hotelId });
      if (!task) return res.status(404).json({ success: false, message: 'Housekeeping task not found.' });
      targetRoomId = task.roomId;

      const existingSubmitted = await RoomInspection.findOne({
        hotelId: req.hotelId,
        housekeepingTaskId: task._id,
        status: { $in: ['submitted', 'verified'] }
      }).select('_id').lean();
      if (existingSubmitted) {
        return res.status(409).json({
          success: false,
          message: 'An inspection has already been submitted for this housekeeping task.'
        });
      }
    }

    const room = await Room.findOne({ _id: targetRoomId, hotelId: req.hotelId });
    if (!room) return res.status(404).json({ success: false, message: 'Room not found in this hotel.' });

    const uploadedFiles = Array.isArray(req.files) ? req.files : (req.file ? [req.file] : []);
    const attachments = uploadedFiles.map((f) => `/uploads/operations/${f.filename}`);

    let inspection;
    const createdTickets = [];

    const session = await mongoose.startSession();
    try {
      await session.withTransaction(async () => {
        const normalizedInvChecks = [];
        for (const entry of parsedInvChecks) {
          if (!entry.itemId) continue;
          const alloc = await RoomInventory.findOne({
            hotelId: req.hotelId,
            roomId: room._id,
            itemId: entry.itemId
          }).session(session);
          const masterItem = await RoomInventoryItem.findOne({
            _id: entry.itemId,
            hotelId: req.hotelId
          }).session(session);
          if (!masterItem) continue;

          const consumed = Math.max(0, Number(entry.consumedQuantity || 0));
          const damaged = Math.max(0, Number(entry.damagedQuantity || 0));
          const missing = Math.max(0, Number(entry.missingQuantity || 0));
          const replenished = Math.max(0, Number(entry.replenishedQuantity || 0));

          let prevAvail = alloc ? alloc.availableQuantity : 0;
          let currentAvail = prevAvail;

          if (alloc) {
            // Apply consumption, damage, missing
            const totalDeduction = consumed + damaged + missing;
            if (totalDeduction > currentAvail) {
              const err = new Error(`Consumed + damaged + missing (${totalDeduction}) exceeds available room quantity (${currentAvail}) for ${masterItem.itemName}.`);
              err.statusCode = 400;
              throw err;
            }
            if (consumed > 0) {
              const next = currentAvail - consumed;
              alloc.consumedQuantity += consumed;
              await RoomInventoryTransaction.create([{
                hotelId: req.hotelId,
                propertyId: room.propertyId || req.propertyId || null,
                roomId: room._id,
                itemId: masterItem._id,
                transactionType: 'consumption',
                quantity: consumed,
                previousQuantity: currentAvail,
                updatedQuantity: next,
                reason: entry.notes || 'Recorded during housekeeping checkout inspection',
                staffId: req.user._id,
                referenceType: 'inspection'
              }], { session });
              currentAvail = next;
            }
            if (damaged > 0) {
              const next = currentAvail - damaged;
              alloc.damagedQuantity += damaged;
              await RoomInventoryTransaction.create([{
                hotelId: req.hotelId,
                propertyId: room.propertyId || req.propertyId || null,
                roomId: room._id,
                itemId: masterItem._id,
                transactionType: 'damage',
                quantity: damaged,
                previousQuantity: currentAvail,
                updatedQuantity: next,
                reason: entry.notes || 'Damaged item reported during checkout inspection',
                staffId: req.user._id,
                referenceType: 'inspection'
              }], { session });
              currentAvail = next;
            }
            if (missing > 0) {
              const next = currentAvail - missing;
              alloc.missingQuantity += missing;
              await RoomInventoryTransaction.create([{
                hotelId: req.hotelId,
                propertyId: room.propertyId || req.propertyId || null,
                roomId: room._id,
                itemId: masterItem._id,
                transactionType: 'missing',
                quantity: missing,
                previousQuantity: currentAvail,
                updatedQuantity: next,
                reason: entry.notes || 'Missing item reported during checkout inspection',
                staffId: req.user._id,
                referenceType: 'inspection'
              }], { session });
              currentAvail = next;
            }
            if (replenished > 0) {
              if (masterItem.currentStock < replenished) {
                const err = new Error(`Insufficient central stock to replenish ${replenished} ${masterItem.baseUnit} of ${masterItem.itemName}.`);
                err.statusCode = 400;
                throw err;
              }
              masterItem.currentStock -= replenished;
              await masterItem.save({ session });
              const next = currentAvail + replenished;
              alloc.lastReplenishedAt = new Date();
              await RoomInventoryTransaction.create([{
                hotelId: req.hotelId,
                propertyId: room.propertyId || req.propertyId || null,
                roomId: room._id,
                itemId: masterItem._id,
                transactionType: 'stock_replenishment',
                quantity: replenished,
                previousQuantity: currentAvail,
                updatedQuantity: next,
                reason: entry.notes || 'Replenished during housekeeping inspection',
                staffId: req.user._id,
                referenceType: 'inspection'
              }], { session });
              currentAvail = next;
            }
            alloc.availableQuantity = currentAvail;
            alloc.updatedBy = req.user._id;
            await alloc.save({ session });
          }

          normalizedInvChecks.push({
            itemId: masterItem._id,
            itemName: masterItem.itemName,
            standardQuantity: alloc?.standardQuantity || 0,
            previousAvailable: prevAvail,
            verifiedAvailable: currentAvail,
            consumedQuantity: consumed,
            damagedQuantity: damaged,
            missingQuantity: missing,
            replenishedQuantity: replenished,
            notes: String(entry.notes || '').trim()
          });
        }

        const normalizedAssetChecks = [];
        for (const aEntry of parsedAssetChecks) {
          if (!aEntry.assetId) continue;
          const asset = await Asset.findOne({ _id: aEntry.assetId, hotelId: req.hotelId }).session(session);
          if (!asset) continue;

          const isDamaged = Boolean(aEntry.isDamaged || aEntry.condition === 'damaged' || aEntry.condition === 'non_functional');
          let ticketId = null;

          if (aEntry.condition && aEntry.condition !== asset.currentCondition) {
            asset.currentCondition = aEntry.condition;
          }
          if (isDamaged) {
            asset.status = 'damaged';
          }
          asset.updatedBy = req.user._id;
          await asset.save({ session });

          if (isDamaged && aEntry.createMaintenanceTicket !== false) {
            const ticketNumber = generateReference('MNT');
            const [ticket] = await MaintenanceTicket.create([{
              hotelId: req.hotelId,
              propertyId: room.propertyId || req.propertyId,
              ticketNumber,
              roomId: room._id,
              roomNumber: room.roomNumber,
              floor: room.floor || '',
              assetId: asset._id,
              equipmentName: asset.name,
              issueTitle: `Damaged ${asset.name} (${asset.assetCode}) in Room ${room.roomNumber}`,
              category: 'general_maintenance',
              issueDescription: aEntry.damageNotes || `Asset ${asset.assetCode} reported damaged during housekeeping inspection.`,
              priority: PRIORITY.HIGH,
              status: MAINTENANCE_STATUS.OPEN,
              reportedBy: req.user._id
            }], { session });
            ticketId = ticket._id;
            createdTickets.push(ticket);

            await MaintenanceLog.create([{
              hotelId: req.hotelId,
              ticketId: ticket._id,
              action: 'created',
              previousStatus: '',
              newStatus: MAINTENANCE_STATUS.OPEN,
              notes: 'Auto-created from housekeeping room inspection',
              performedBy: req.user._id
            }], { session });
          }

          await AssetHistory.create([{
            hotelId: req.hotelId,
            assetId: asset._id,
            eventType: 'inspection',
            newValue: { condition: asset.currentCondition, isDamaged },
            roomId: room._id,
            relatedTicketId: ticketId,
            notes: aEntry.damageNotes || `Inspected in Room ${room.roomNumber}`,
            performedBy: req.user._id
          }], { session });

          normalizedAssetChecks.push({
            assetId: asset._id,
            assetCode: asset.assetCode,
            assetName: asset.name,
            condition: asset.currentCondition,
            isDamaged,
            damageNotes: String(aEntry.damageNotes || '').trim(),
            createMaintenanceTicket: Boolean(ticketId),
            maintenanceTicketId: ticketId
          });
        }

        const nextInspectionStatus = submitForVerification ? 'submitted' : 'in_progress';
        const [created] = await RoomInspection.create([{
          hotelId: req.hotelId,
          propertyId: room.propertyId || req.propertyId || null,
          housekeepingTaskId: task?._id || null,
          roomId: room._id,
          reservationId: task?.reservationId || null,
          inspectionType,
          status: nextInspectionStatus,
          checklist: parsedChecklist,
          inventoryChecks: normalizedInvChecks,
          assetChecks: normalizedAssetChecks,
          attachments,
          remarks: String(remarks || '').trim(),
          inspectedBy: req.user._id,
          submittedAt: submitForVerification ? new Date() : null
        }], { session });
        inspection = created;

        if (task) {
          task.inspectionId = inspection._id;
          if (normalizedAssetChecks.some((a) => a.isDamaged) || normalizedInvChecks.some((i) => i.damagedQuantity > 0 || i.missingQuantity > 0)) {
            task.damageReported = true;
            task.damageDescription = remarks || 'Damaged or missing items reported during inspection.';
          }
          await task.save({ session });
        }
      });
    } finally {
      await session.endSession();
    }

    if (submitForVerification) {
      await notifyRoles({
        hotelId: req.hotelId,
        roles: [ROLES.HOTEL_ADMIN, ROLES.RECEPTIONIST],
        title: 'Room inspection submitted for verification',
        message: `Housekeeping inspection for Room ${room.roomNumber} is ready for supervisor verification.`,
        module: 'housekeeping',
        eventType: 'room_inspection_submitted',
        relatedRecordId: inspection._id,
        link: '/housekeeping',
        eventId: `room-inspection-submitted:${inspection._id}`
      }).catch(() => {});
    }

    res.status(201).json({
      success: true,
      message: submitForVerification
        ? 'Room inspection submitted for supervisor verification.'
        : 'Room inspection draft saved.',
      data: { inspection, createdTickets }
    });
  } catch (err) {
    next(err);
  }
};

export const verifyRoomInspection = async (req, res, next) => {
  try {
    if (!isSupervisor(req.user.role)) {
      return res.status(403).json({ success: false, message: 'Only supervisors can verify room inspections.' });
    }
    const { approved = true, supervisorRemarks = '' } = req.body;
    const inspection = await RoomInspection.findOne({ _id: req.params.id, hotelId: req.hotelId });
    if (!inspection) return res.status(404).json({ success: false, message: 'Room inspection not found.' });

    inspection.status = approved ? 'verified' : 'rejected';
    inspection.supervisorRemarks = String(supervisorRemarks || '').trim();
    inspection.verifiedBy = req.user._id;
    inspection.verifiedAt = new Date();
    await inspection.save();

    if (approved && inspection.housekeepingTaskId) {
      const task = await HousekeepingTask.findOne({ _id: inspection.housekeepingTaskId, hotelId: req.hotelId });
      if (task && task.status !== HOUSEKEEPING_STATUS.INSPECTED) {
        task.status = HOUSEKEEPING_STATUS.INSPECTED;
        task.inspectedBy = req.user._id;
        task.inspectedAt = new Date();
        await task.save();

        const room = await Room.findOne({ _id: inspection.roomId, hotelId: req.hotelId });
        if (room) {
          const openCriticalMaintenance = await MaintenanceTicket.countDocuments({
            hotelId: req.hotelId,
            roomId: room._id,
            $or: [{ priority: PRIORITY.CRITICAL }, { takesRoomOutOfService: true }],
            status: { $nin: [MAINTENANCE_STATUS.COMPLETED, MAINTENANCE_STATUS.RESOLVED, MAINTENANCE_STATUS.CLOSED, MAINTENANCE_STATUS.REJECTED] }
          });
          room.housekeepingStatus = HOUSEKEEPING_STATUS.CLEAN;
          if (
            openCriticalMaintenance === 0
            && room.roomStatus !== ROOM_STATUS.OUT_OF_SERVICE
            && room.roomStatus !== ROOM_STATUS.OCCUPIED
            && room.roomStatus !== ROOM_STATUS.RESERVED
            && room.maintenanceStatus !== 'out_of_order'
          ) {
            room.roomStatus = ROOM_STATUS.AVAILABLE;
          }
          await room.save();
        }
      }
    }

    res.json({
      success: true,
      message: approved ? 'Inspection verified and room readiness updated.' : 'Inspection rejected for rework.',
      data: inspection
    });
  } catch (err) {
    next(err);
  }
};
