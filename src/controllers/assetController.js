import mongoose from 'mongoose';
import {
  AssetCategory,
  Asset,
  AssetAssignment,
  AssetHistory,
  MaintenanceTicket,
  MaintenanceExpense,
  Room
} from '../models/index.js';
import { ASSET_STATUSES, ASSET_CONDITIONS } from '../models/Asset.js';
import { ROLES } from '../config/constants.js';
import { logAudit } from '../services/auditService.js';

const DEFAULT_ASSET_CATEGORIES = [
  { name: 'Electronics', slug: 'electronics', description: 'Televisions, phones, set-top boxes, sound systems' },
  { name: 'Furniture', slug: 'furniture', description: 'Beds, wardrobes, desks, chairs, sofas, tables' },
  { name: 'Electrical Equipment', slug: 'electrical_equipment', description: 'Air conditioners, mini refrigerators, geysers, fans, kettles' },
  { name: 'Plumbing Equipment', slug: 'plumbing_equipment', description: 'Pumps, water heaters, fixtures, sanitary fittings' },
  { name: 'Kitchen Equipment', slug: 'kitchen_equipment', description: 'Ovens, chillers, stoves, dishwashers, exhaust hoods' },
  { name: 'Safety Equipment', slug: 'safety_equipment', description: 'Fire extinguishers, smoke detectors, safes, CCTV cameras' },
  { name: 'Other Assets', slug: 'other_assets', description: 'Miscellaneous fixed hotel assets' }
];

const isAdminRole = (role) => [ROLES.SUPER_ADMIN, ROLES.HOTEL_ADMIN].includes(role);

const ensureDefaultAssetCategories = async (hotelId, userId = null) => {
  const count = await AssetCategory.countDocuments({ hotelId });
  if (count > 0) return;
  const ops = DEFAULT_ASSET_CATEGORIES.map((cat) => ({
    updateOne: {
      filter: { hotelId, slug: cat.slug },
      update: {
        $setOnInsert: {
          hotelId,
          name: cat.name,
          slug: cat.slug,
          description: cat.description,
          isDefault: true,
          isActive: true,
          createdBy: userId,
          updatedBy: userId
        }
      },
      upsert: true
    }
  }));
  await AssetCategory.bulkWrite(ops, { ordered: false });
};

const generateNextAssetCode = async (hotelId) => {
  const latest = await Asset.findOne({ hotelId, assetCode: /^AST-\d+$/ })
    .sort({ assetCode: -1 })
    .select('assetCode')
    .lean();
  const lastNum = latest ? parseInt(latest.assetCode.replace('AST-', ''), 10) || 0 : 0;
  return `AST-${String(lastNum + 1).padStart(4, '0')}`;
};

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

// ──────────────────────────────────────────────────────────────
// 1. ASSET CATEGORIES
// ──────────────────────────────────────────────────────────────
export const getAssetCategories = async (req, res, next) => {
  try {
    await ensureDefaultAssetCategories(req.hotelId, req.user._id);
    const filter = { hotelId: req.hotelId };
    if (req.query.includeInactive !== 'true') filter.isActive = true;
    const categories = await AssetCategory.find(filter).sort({ name: 1 }).lean();
    res.json({ success: true, data: categories });
  } catch (err) {
    next(err);
  }
};

export const createAssetCategory = async (req, res, next) => {
  try {
    if (!isAdminRole(req.user.role)) {
      return res.status(403).json({ success: false, message: 'Only administrators can create asset categories.' });
    }
    const name = String(req.body.name || '').trim();
    if (!name) return res.status(400).json({ success: false, message: 'Category name is required.' });
    const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
    const exists = await AssetCategory.findOne({ hotelId: req.hotelId, slug });
    if (exists) return res.status(409).json({ success: false, message: 'Asset category already exists.' });

    const cat = await AssetCategory.create({
      hotelId: req.hotelId,
      name,
      slug,
      description: String(req.body.description || '').trim(),
      isActive: req.body.isActive !== false,
      createdBy: req.user._id,
      updatedBy: req.user._id
    });
    res.status(201).json({ success: true, message: 'Asset category created.', data: cat });
  } catch (err) {
    next(err);
  }
};

export const updateAssetCategory = async (req, res, next) => {
  try {
    if (!isAdminRole(req.user.role)) {
      return res.status(403).json({ success: false, message: 'Only administrators can update asset categories.' });
    }
    const cat = await AssetCategory.findOne({ _id: req.params.id, hotelId: req.hotelId });
    if (!cat) return res.status(404).json({ success: false, message: 'Asset category not found.' });
    if (req.body.name !== undefined) {
      const name = String(req.body.name || '').trim();
      if (!name) return res.status(400).json({ success: false, message: 'Category name cannot be empty.' });
      cat.name = name;
      cat.slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
    }
    if (req.body.description !== undefined) cat.description = String(req.body.description || '').trim();
    if (req.body.isActive !== undefined) cat.isActive = Boolean(req.body.isActive);
    cat.updatedBy = req.user._id;
    await cat.save();
    res.json({ success: true, message: 'Asset category updated.', data: cat });
  } catch (err) {
    next(err);
  }
};

// ──────────────────────────────────────────────────────────────
// 2. ASSET REGISTRATION & CRUD
// ──────────────────────────────────────────────────────────────
export const getAssets = async (req, res, next) => {
  try {
    await ensureDefaultAssetCategories(req.hotelId, req.user._id);
    const { search, categoryId, status, condition, roomId, floor } = req.query;
    const page = Math.max(1, parseInt(req.query.page, 10) || 1);
    const limit = Math.min(200, Math.max(1, parseInt(req.query.limit, 10) || 50));
    const skip = (page - 1) * limit;

    const filter = { hotelId: req.hotelId };
    if (categoryId && categoryId !== 'all') filter.categoryId = categoryId;
    if (status && status !== 'all') filter.status = status;
    if (condition && condition !== 'all') filter.currentCondition = condition;
    if (roomId && roomId !== 'all') filter.assignedRoomId = roomId === 'unassigned' ? null : roomId;
    if (floor && floor !== 'all') filter.assignedFloor = floor;
    if (search && search.trim()) {
      const rx = new RegExp(search.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
      filter.$or = [
        { assetCode: rx },
        { name: rx },
        { brand: rx },
        { modelNumber: rx },
        { serialNumber: rx },
        { supplier: rx }
      ];
    }

    const [assets, total] = await Promise.all([
      Asset.find(filter)
        .populate('categoryId', 'name slug')
        .populate('assignedRoomId', 'roomNumber floor roomStatus')
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .lean(),
      Asset.countDocuments(filter)
    ]);

    res.json({
      success: true,
      data: assets,
      pagination: { page, limit, total, pages: Math.ceil(total / limit) || 1 }
    });
  } catch (err) {
    next(err);
  }
};

export const getAssetDetail = async (req, res, next) => {
  try {
    const asset = await Asset.findOne({ _id: req.params.id, hotelId: req.hotelId })
      .populate('categoryId', 'name slug')
      .populate('assignedRoomId', 'roomNumber floor roomStatus')
      .populate('vendorId', 'name phone email')
      .lean();
    if (!asset) return res.status(404).json({ success: false, message: 'Asset not found.' });

    const [assignments, history, tickets, expenses] = await Promise.all([
      AssetAssignment.find({ hotelId: req.hotelId, assetId: asset._id })
        .populate('roomId', 'roomNumber floor')
        .populate('assignedBy', 'name')
        .populate('unassignedBy', 'name')
        .sort({ assignedAt: -1 })
        .lean(),
      AssetHistory.find({ hotelId: req.hotelId, assetId: asset._id })
        .populate('performedBy', 'name role')
        .populate('roomId', 'roomNumber')
        .populate('fromRoomId', 'roomNumber')
        .populate('toRoomId', 'roomNumber')
        .sort({ eventDate: -1 })
        .lean(),
      MaintenanceTicket.find({ hotelId: req.hotelId, assetId: asset._id })
        .populate('assignedTechnician', 'name')
        .sort({ createdAt: -1 })
        .lean(),
      MaintenanceExpense.find({ hotelId: req.hotelId, assetId: asset._id })
        .populate('recordedBy', 'name')
        .sort({ expenseDate: -1 })
        .lean()
    ]);

    res.json({
      success: true,
      data: { asset, assignments, history, tickets, expenses }
    });
  } catch (err) {
    next(err);
  }
};

export const createAsset = async (req, res, next) => {
  try {
    if (!isAdminRole(req.user.role)) {
      return res.status(403).json({ success: false, message: 'Only administrators can register assets.' });
    }
    const {
      name,
      assetCode: requestedAssetCode,
      categoryId,
      brand = '',
      modelNumber = '',
      serialNumber = '',
      purchaseDate = null,
      purchaseCost = 0,
      supplier = '',
      vendorId = null,
      warrantyStartDate = null,
      warrantyExpiryDate = null,
      expectedUsefulLifeMonths = null,
      currentCondition = 'good',
      assetLocation = 'Main Store',
      assignedFloor = '',
      assignedRoomId = null,
      status = 'active',
      notes = ''
    } = req.body;

    if (!name || !String(name).trim()) {
      return res.status(400).json({ success: false, message: 'Asset name is required.' });
    }
    if (!categoryId) {
      return res.status(400).json({ success: false, message: 'Asset category is required.' });
    }
    const category = await AssetCategory.findOne({ _id: categoryId, hotelId: req.hotelId });
    if (!category) return res.status(404).json({ success: false, message: 'Asset category not found.' });

    if (!ASSET_STATUSES.includes(status)) {
      return res.status(400).json({ success: false, message: 'Invalid asset status.' });
    }
    if (!ASSET_CONDITIONS.includes(currentCondition)) {
      return res.status(400).json({ success: false, message: 'Invalid asset condition.' });
    }
    const cost = Number(purchaseCost || 0);
    if (!Number.isFinite(cost) || cost < 0) {
      return res.status(400).json({ success: false, message: 'Purchase cost must be a valid non-negative number.' });
    }
    if (warrantyExpiryDate && purchaseDate && new Date(warrantyExpiryDate) < new Date(purchaseDate)) {
      return res.status(400).json({ success: false, message: 'Warranty expiry date cannot be before purchase date.' });
    }
    if (warrantyExpiryDate && warrantyStartDate && new Date(warrantyExpiryDate) < new Date(warrantyStartDate)) {
      return res.status(400).json({ success: false, message: 'Warranty expiry date cannot be before warranty start date.' });
    }

    const cleanSerial = String(serialNumber || '').trim();
    if (cleanSerial) {
      const dupSerial = await Asset.findOne({ hotelId: req.hotelId, serialNumber: cleanSerial }).select('_id').lean();
      if (dupSerial) {
        return res.status(409).json({ success: false, message: `An asset with serial number ${cleanSerial} already exists.` });
      }
    }

    let room = null;
    if (assignedRoomId) {
      room = await Room.findOne({ _id: assignedRoomId, hotelId: req.hotelId });
      if (!room) return res.status(404).json({ success: false, message: 'Assigned room not found in this hotel.' });
    }

    const uploadedFiles = Array.isArray(req.files) ? req.files : (req.file ? [req.file] : []);
    const attachments = uploadedFiles.map((f) => ({
      filename: f.filename,
      originalName: f.originalname,
      url: `/uploads/operations/${f.filename}`,
      mimeType: f.mimetype
    }));

    let assetCode;
    if (requestedAssetCode && String(requestedAssetCode).trim()) {
      assetCode = String(requestedAssetCode).trim().toUpperCase();
      const dupCode = await Asset.findOne({ hotelId: req.hotelId, assetCode }).select('_id').lean();
      if (dupCode) {
        return res.status(409).json({ success: false, message: `Asset ID ${assetCode} already exists.` });
      }
    } else {
      assetCode = await generateNextAssetCode(req.hotelId);
    }
    const asset = await Asset.create({
      hotelId: req.hotelId,
      propertyId: room?.propertyId || req.propertyId || null,
      assetCode,
      name: String(name).trim(),
      categoryId: category._id,
      categoryName: category.name,
      brand: String(brand || '').trim(),
      modelNumber: String(modelNumber || '').trim(),
      serialNumber: String(serialNumber || '').trim(),
      purchaseDate: purchaseDate || null,
      purchaseCost: cost,
      supplier: String(supplier || '').trim(),
      vendorId: vendorId || null,
      warrantyStartDate: warrantyStartDate || null,
      warrantyExpiryDate: warrantyExpiryDate || null,
      expectedUsefulLifeMonths: expectedUsefulLifeMonths === '' || expectedUsefulLifeMonths === null ? null : Number(expectedUsefulLifeMonths),
      currentCondition,
      assetLocation: room ? `Room ${room.roomNumber}` : String(assetLocation || 'Main Store').trim(),
      assignedFloor: room ? String(room.floor || '') : String(assignedFloor || '').trim(),
      assignedRoomId: room?._id || null,
      attachments,
      status,
      notes: String(notes || '').trim(),
      createdBy: req.user._id,
      updatedBy: req.user._id
    });

    await AssetHistory.create({
      hotelId: req.hotelId,
      assetId: asset._id,
      eventType: 'registered',
      newValue: { assetCode: asset.assetCode, status: asset.status, condition: asset.currentCondition },
      roomId: room?._id || null,
      notes: 'Asset registered in system',
      performedBy: req.user._id
    });

    if (room) {
      await AssetAssignment.create({
        hotelId: req.hotelId,
        propertyId: room.propertyId || req.propertyId || null,
        assetId: asset._id,
        roomId: room._id,
        roomNumberSnapshot: room.roomNumber,
        floorSnapshot: String(room.floor || ''),
        assignedBy: req.user._id,
        conditionAtAssignment: currentCondition,
        reason: 'Initial room assignment on registration',
        isActive: true
      });
      await AssetHistory.create({
        hotelId: req.hotelId,
        assetId: asset._id,
        eventType: 'assigned',
        toRoomId: room._id,
        roomId: room._id,
        newValue: { roomNumber: room.roomNumber, floor: room.floor },
        notes: `Initially assigned to Room ${room.roomNumber}`,
        performedBy: req.user._id
      });
    }

    await logAudit({
      hotelId: req.hotelId,
      action: 'REGISTER_ASSET',
      entity: 'Asset',
      entityId: asset._id,
      details: { assetCode: asset.assetCode, name: asset.name },
      req
    });

    res.status(201).json({ success: true, message: `Asset ${asset.assetCode} registered.`, data: asset });
  } catch (err) {
    next(err);
  }
};

export const updateAsset = async (req, res, next) => {
  try {
    if (!isAdminRole(req.user.role) && req.user.role !== ROLES.MAINTENANCE_STAFF) {
      return res.status(403).json({ success: false, message: 'You do not have permission to update assets.' });
    }
    const asset = await Asset.findOne({ _id: req.params.id, hotelId: req.hotelId });
    if (!asset) return res.status(404).json({ success: false, message: 'Asset not found.' });

    const prevStatus = asset.status;
    const prevCondition = asset.currentCondition;

    if (isAdminRole(req.user.role)) {
      const adminFields = [
        'name', 'brand', 'modelNumber', 'serialNumber', 'purchaseDate',
        'purchaseCost', 'supplier', 'vendorId', 'warrantyStartDate',
        'warrantyExpiryDate', 'expectedUsefulLifeMonths', 'assetLocation', 'notes'
      ];
      for (const f of adminFields) {
        if (req.body[f] !== undefined) {
          asset[f] = req.body[f] === '' && ['purchaseDate', 'warrantyStartDate', 'warrantyExpiryDate', 'expectedUsefulLifeMonths', 'vendorId'].includes(f)
            ? null
            : req.body[f];
        }
      }
      if (req.body.categoryId && String(req.body.categoryId) !== String(asset.categoryId)) {
        const cat = await AssetCategory.findOne({ _id: req.body.categoryId, hotelId: req.hotelId });
        if (!cat) return res.status(404).json({ success: false, message: 'Asset category not found.' });
        asset.categoryId = cat._id;
        asset.categoryName = cat.name;
      }
    }

    if (req.body.currentCondition && ASSET_CONDITIONS.includes(req.body.currentCondition)) {
      asset.currentCondition = req.body.currentCondition;
    }
    if (req.body.status !== undefined) {
      if (!ASSET_STATUSES.includes(req.body.status)) {
        return res.status(400).json({ success: false, message: 'Invalid asset status.' });
      }
      if (prevStatus === 'disposed' && req.body.status !== 'disposed') {
        return res.status(409).json({ success: false, message: 'Disposed assets cannot be reactivated.' });
      }
      if (prevStatus === 'retired' && req.body.status !== 'retired' && !isAdminRole(req.user.role)) {
        return res.status(403).json({ success: false, message: 'Only administrators can reactivate a retired asset.' });
      }
      asset.status = req.body.status;
    }

    const uploadedFiles = Array.isArray(req.files) ? req.files : (req.file ? [req.file] : []);
    if (uploadedFiles.length) {
      for (const f of uploadedFiles) {
        asset.attachments.push({
          filename: f.filename,
          originalName: f.originalname,
          url: `/uploads/operations/${f.filename}`,
          mimeType: f.mimetype
        });
      }
    }

    if (['retired', 'disposed'].includes(asset.status) && !['retired', 'disposed'].includes(prevStatus)) {
      asset.disposalInfo = {
        disposedAt: new Date(),
        disposalMethod: String(req.body.disposalMethod || '').trim(),
        disposalReason: String(req.body.disposalReason || req.body.notes || '').trim(),
        salvageValue: Number(req.body.salvageValue || 0),
        disposedBy: req.user._id
      };
      // Unassign from active room if retired/disposed
      if (asset.assignedRoomId) {
        await AssetAssignment.updateMany(
          { hotelId: req.hotelId, assetId: asset._id, isActive: true },
          {
            $set: {
              isActive: false,
              unassignedAt: new Date(),
              unassignedBy: req.user._id,
              conditionAtUnassignment: asset.currentCondition,
              reason: `Asset ${asset.status}`
            }
          }
        );
        asset.assignedRoomId = null;
        asset.assignedFloor = '';
      }
    }

    asset.updatedBy = req.user._id;
    await asset.save();

    if (prevCondition !== asset.currentCondition) {
      await AssetHistory.create({
        hotelId: req.hotelId,
        assetId: asset._id,
        eventType: 'condition_changed',
        previousValue: prevCondition,
        newValue: asset.currentCondition,
        roomId: asset.assignedRoomId,
        notes: String(req.body.conditionNotes || req.body.notes || `Condition updated from ${prevCondition} to ${asset.currentCondition}`).trim(),
        performedBy: req.user._id
      });
    }
    if (prevStatus !== asset.status) {
      const eventType = asset.status === 'retired' ? 'retired' : asset.status === 'disposed' ? 'disposed' : 'status_changed';
      await AssetHistory.create({
        hotelId: req.hotelId,
        assetId: asset._id,
        eventType,
        previousValue: prevStatus,
        newValue: asset.status,
        roomId: asset.assignedRoomId,
        notes: String(req.body.disposalReason || req.body.notes || `Status updated from ${prevStatus} to ${asset.status}`).trim(),
        performedBy: req.user._id
      });
    }

    res.json({ success: true, message: 'Asset updated.', data: asset });
  } catch (err) {
    next(err);
  }
};

// ──────────────────────────────────────────────────────────────
// 3. ROOM-WISE ASSET ASSIGNMENT / TRANSFER / UNASSIGN
// ──────────────────────────────────────────────────────────────
export const assignAssetToRoom = async (req, res, next) => {
  try {
    if (!isAdminRole(req.user.role)) {
      return res.status(403).json({ success: false, message: 'Only administrators can assign assets to rooms.' });
    }
    const { roomId, reason = '', condition } = req.body;
    if (!roomId) return res.status(400).json({ success: false, message: 'Target room is required.' });

    const [asset, room] = await Promise.all([
      Asset.findOne({ _id: req.params.id, hotelId: req.hotelId }),
      Room.findOne({ _id: roomId, hotelId: req.hotelId })
    ]);
    if (!asset) return res.status(404).json({ success: false, message: 'Asset not found.' });
    if (!room) return res.status(404).json({ success: false, message: 'Room not found in this hotel.' });
    if (['retired', 'disposed'].includes(asset.status)) {
      return res.status(409).json({ success: false, message: `Cannot assign a ${asset.status} asset to a room.` });
    }

    const activeAssignment = await AssetAssignment.findOne({
      hotelId: req.hotelId,
      assetId: asset._id,
      isActive: true
    }).populate('roomId', 'roomNumber');
    if (activeAssignment) {
      return res.status(409).json({
        success: false,
        message: `Asset ${asset.assetCode} is already actively assigned to Room ${activeAssignment.roomId?.roomNumber || activeAssignment.roomNumberSnapshot}. Use Transfer instead.`
      });
    }

    const assignedCondition = condition && ASSET_CONDITIONS.includes(condition) ? condition : asset.currentCondition;
    const assignment = await AssetAssignment.create({
      hotelId: req.hotelId,
      propertyId: room.propertyId || req.propertyId || null,
      assetId: asset._id,
      roomId: room._id,
      roomNumberSnapshot: room.roomNumber,
      floorSnapshot: String(room.floor || ''),
      assignedBy: req.user._id,
      conditionAtAssignment: assignedCondition,
      reason: String(reason || 'Assigned to room').trim(),
      isActive: true
    });

    asset.assignedRoomId = room._id;
    asset.assignedFloor = String(room.floor || '');
    asset.assetLocation = `Room ${room.roomNumber}`;
    asset.currentCondition = assignedCondition;
    if (asset.status === 'transferred') asset.status = 'active';
    asset.updatedBy = req.user._id;
    await asset.save();

    await AssetHistory.create({
      hotelId: req.hotelId,
      assetId: asset._id,
      eventType: 'assigned',
      roomId: room._id,
      toRoomId: room._id,
      newValue: { roomNumber: room.roomNumber, floor: room.floor, condition: assignedCondition },
      notes: String(reason || `Assigned to Room ${room.roomNumber}`).trim(),
      performedBy: req.user._id
    });

    res.json({ success: true, message: `Asset ${asset.assetCode} assigned to Room ${room.roomNumber}.`, data: { asset, assignment } });
  } catch (err) {
    next(err);
  }
};

export const deleteAsset = async (req, res, next) => {
  try {
    if (!isAdminRole(req.user.role)) {
      return res.status(403).json({ success: false, message: 'Only administrators can delete assets.' });
    }
    const asset = await Asset.findOne({ _id: req.params.id, hotelId: req.hotelId });
    if (!asset) return res.status(404).json({ success: false, message: 'Asset not found.' });

    const [ticketCount, historyCount] = await Promise.all([
      MaintenanceTicket.countDocuments({ hotelId: req.hotelId, assetId: asset._id }),
      AssetHistory.countDocuments({ hotelId: req.hotelId, assetId: asset._id })
    ]);

    if (ticketCount > 0 || historyCount > 1) {
      return res.status(409).json({
        success: false,
        message: 'Assets with maintenance or lifecycle history cannot be permanently deleted. Mark the asset as Retired or Disposed instead.'
      });
    }

    await AssetHistory.deleteMany({ hotelId: req.hotelId, assetId: asset._id });
    await AssetAssignment.deleteMany({ hotelId: req.hotelId, assetId: asset._id });
    await Asset.deleteOne({ _id: asset._id, hotelId: req.hotelId });
    res.json({ success: true, message: 'Asset deleted.' });
  } catch (err) {
    next(err);
  }
};

export const transferAsset = async (req, res, next) => {
  try {
    if (!isAdminRole(req.user.role)) {
      return res.status(403).json({ success: false, message: 'Only administrators can transfer assets.' });
    }
    const { targetRoomId, reason = '', condition } = req.body;
    if (!targetRoomId) return res.status(400).json({ success: false, message: 'Destination room is required.' });

    const [asset, targetRoom] = await Promise.all([
      Asset.findOne({ _id: req.params.id, hotelId: req.hotelId }),
      Room.findOne({ _id: targetRoomId, hotelId: req.hotelId })
    ]);
    if (!asset) return res.status(404).json({ success: false, message: 'Asset not found.' });
    if (!targetRoom) return res.status(404).json({ success: false, message: 'Destination room not found.' });
    if (['retired', 'disposed', 'under_maintenance'].includes(asset.status)) {
      return res.status(409).json({ success: false, message: `Cannot transfer an asset with status "${asset.status}".` });
    }
    if (asset.assignedRoomId && String(asset.assignedRoomId) === String(targetRoom._id)) {
      return res.status(400).json({ success: false, message: 'Asset is already assigned to this room.' });
    }

    const nextCondition = condition && ASSET_CONDITIONS.includes(condition) ? condition : asset.currentCondition;
    let newAssignment;
    let previousRoomId = asset.assignedRoomId;

    const session = await mongoose.startSession();
    try {
      await session.withTransaction(async () => {
        const active = await AssetAssignment.findOne({
          hotelId: req.hotelId,
          assetId: asset._id,
          isActive: true
        }).session(session);

        if (active) {
          previousRoomId = active.roomId;
          active.isActive = false;
          active.unassignedAt = new Date();
          active.unassignedBy = req.user._id;
          active.conditionAtUnassignment = nextCondition;
          active.reason = String(reason || `Transferred to Room ${targetRoom.roomNumber}`).trim();
          await active.save({ session });
        }

        const [created] = await AssetAssignment.create([{
          hotelId: req.hotelId,
          propertyId: targetRoom.propertyId || req.propertyId || null,
          assetId: asset._id,
          roomId: targetRoom._id,
          roomNumberSnapshot: targetRoom.roomNumber,
          floorSnapshot: String(targetRoom.floor || ''),
          assignedBy: req.user._id,
          conditionAtAssignment: nextCondition,
          reason: String(reason || 'Transferred between rooms').trim(),
          isActive: true
        }], { session });
        newAssignment = created;

        asset.assignedRoomId = targetRoom._id;
        asset.assignedFloor = String(targetRoom.floor || '');
        asset.assetLocation = `Room ${targetRoom.roomNumber}`;
        asset.currentCondition = nextCondition;
        asset.updatedBy = req.user._id;
        await asset.save({ session });

        await AssetHistory.create([{
          hotelId: req.hotelId,
          assetId: asset._id,
          eventType: 'transferred',
          fromRoomId: previousRoomId || null,
          toRoomId: targetRoom._id,
          roomId: targetRoom._id,
          previousValue: previousRoomId ? { roomId: previousRoomId } : null,
          newValue: { roomNumber: targetRoom.roomNumber, floor: targetRoom.floor },
          notes: String(reason || `Transferred to Room ${targetRoom.roomNumber}`).trim(),
          performedBy: req.user._id
        }], { session });
      });
    } finally {
      await session.endSession();
    }

    res.json({
      success: true,
      message: `Asset ${asset.assetCode} transferred to Room ${targetRoom.roomNumber}.`,
      data: { asset, assignment: newAssignment }
    });
  } catch (err) {
    next(err);
  }
};

export const unassignAsset = async (req, res, next) => {
  try {
    if (!isAdminRole(req.user.role)) {
      return res.status(403).json({ success: false, message: 'Only administrators can unassign assets.' });
    }
    const { reason = '', location = 'Main Store', condition } = req.body;
    const asset = await Asset.findOne({ _id: req.params.id, hotelId: req.hotelId });
    if (!asset) return res.status(404).json({ success: false, message: 'Asset not found.' });

    const active = await AssetAssignment.findOne({
      hotelId: req.hotelId,
      assetId: asset._id,
      isActive: true
    });
    if (!active) {
      return res.status(409).json({ success: false, message: 'Asset is not currently assigned to any room.' });
    }

    const nextCondition = condition && ASSET_CONDITIONS.includes(condition) ? condition : asset.currentCondition;
    active.isActive = false;
    active.unassignedAt = new Date();
    active.unassignedBy = req.user._id;
    active.conditionAtUnassignment = nextCondition;
    active.reason = String(reason || 'Unassigned from room').trim();
    await active.save();

    const prevRoomId = active.roomId;
    asset.assignedRoomId = null;
    asset.assignedFloor = '';
    asset.assetLocation = String(location || 'Main Store').trim();
    asset.currentCondition = nextCondition;
    asset.updatedBy = req.user._id;
    await asset.save();

    await AssetHistory.create({
      hotelId: req.hotelId,
      assetId: asset._id,
      eventType: 'unassigned',
      fromRoomId: prevRoomId,
      previousValue: { roomNumber: active.roomNumberSnapshot },
      newValue: { location: asset.assetLocation },
      notes: String(reason || `Unassigned from Room ${active.roomNumberSnapshot}`).trim(),
      performedBy: req.user._id
    });

    res.json({ success: true, message: `Asset ${asset.assetCode} unassigned.`, data: asset });
  } catch (err) {
    next(err);
  }
};

export const getRoomAssets = async (req, res, next) => {
  try {
    const room = await Room.findOne({ _id: req.params.roomId, hotelId: req.hotelId })
      .populate('roomTypeId', 'name code')
      .lean();
    if (!room) return res.status(404).json({ success: false, message: 'Room not found in this hotel.' });

    const assets = await Asset.find({ hotelId: req.hotelId, assignedRoomId: room._id })
      .populate('categoryId', 'name slug')
      .sort({ assetCode: 1 })
      .lean();
    res.json({ success: true, data: { room, assets } });
  } catch (err) {
    next(err);
  }
};

// ──────────────────────────────────────────────────────────────
// 4. ASSET DASHBOARD & REPORTS
// ──────────────────────────────────────────────────────────────
export const getAssetDashboard = async (req, res, next) => {
  try {
    await ensureDefaultAssetCategories(req.hotelId, req.user._id);
    const now = new Date();
    const soonDate = new Date(now.getTime() + 60 * 24 * 60 * 60 * 1000);

    const [assets, expensesAgg] = await Promise.all([
      Asset.find({ hotelId: req.hotelId })
        .populate('assignedRoomId', 'roomNumber floor')
        .populate('categoryId', 'name')
        .lean(),
      MaintenanceExpense.aggregate([
        { $match: { hotelId: new mongoose.Types.ObjectId(req.hotelId), assetId: { $ne: null } } },
        { $group: { _id: null, total: { $sum: '$totalExpense' } } }
      ])
    ]);

    const summary = {
      totalAssets: assets.length,
      activeAssets: assets.filter((a) => a.status === 'active').length,
      underMaintenance: assets.filter((a) => a.status === 'under_maintenance').length,
      damagedAssets: assets.filter((a) => a.status === 'damaged' || a.currentCondition === 'damaged').length,
      warrantyExpiringSoon: assets.filter((a) => a.warrantyExpiryDate && new Date(a.warrantyExpiryDate) >= now && new Date(a.warrantyExpiryDate) <= soonDate).length,
      retiredAssets: assets.filter((a) => ['retired', 'disposed'].includes(a.status)).length,
      totalPurchaseCost: Math.round(assets.reduce((sum, a) => sum + Number(a.purchaseCost || 0), 0) * 100) / 100,
      totalMaintenanceExpenditure: Math.round((expensesAgg[0]?.total || 0) * 100) / 100
    };

    const roomMap = new Map();
    const categoryMap = new Map();
    for (const asset of assets) {
      const catName = asset.categoryId?.name || asset.categoryName || 'Uncategorized';
      categoryMap.set(catName, (categoryMap.get(catName) || 0) + 1);

      const roomKey = asset.assignedRoomId ? `Room ${asset.assignedRoomId.roomNumber}` : 'Unassigned / Store';
      const current = roomMap.get(roomKey) || { room: roomKey, floor: asset.assignedRoomId?.floor || '-', count: 0, value: 0 };
      current.count += 1;
      current.value += Number(asset.purchaseCost || 0);
      roomMap.set(roomKey, current);
    }

    res.json({
      success: true,
      data: {
        summary,
        roomDistribution: [...roomMap.values()].sort((a, b) => b.count - a.count),
        categoryDistribution: [...categoryMap.entries()].map(([name, count]) => ({ name, count }))
      }
    });
  } catch (err) {
    next(err);
  }
};

export const getAssetReports = async (req, res, next) => {
  try {
    const { type = 'register', categoryId, roomId, floor, startDate, endDate, format } = req.query;
    const filter = { hotelId: req.hotelId };
    if (categoryId && categoryId !== 'all') filter.categoryId = categoryId;
    if (roomId && roomId !== 'all') filter.assignedRoomId = roomId;
    if (floor && floor !== 'all') filter.assignedFloor = floor;

    let headers = [];
    let rows = [];

    if (type === 'transfers') {
      const txFilter = { hotelId: req.hotelId };
      if (startDate || endDate) {
        txFilter.assignedAt = {};
        if (startDate) txFilter.assignedAt.$gte = new Date(startDate);
        if (endDate) txFilter.assignedAt.$lte = new Date(`${endDate}T23:59:59.999Z`);
      }
      const assignments = await AssetAssignment.find(txFilter)
        .populate('assetId', 'assetCode name categoryName')
        .populate('roomId', 'roomNumber floor')
        .populate('assignedBy', 'name')
        .sort({ assignedAt: -1 })
        .limit(1000)
        .lean();

      headers = ['Asset ID', 'Asset Name', 'Room', 'Floor', 'Assigned At', 'Unassigned At', 'Condition', 'Assigned By', 'Active', 'Reason'];
      rows = assignments.map((a) => ({
        assetCode: a.assetId?.assetCode || '',
        assetName: a.assetId?.name || '',
        roomNumber: a.roomId?.roomNumber || a.roomNumberSnapshot,
        floor: a.roomId?.floor || a.floorSnapshot,
        assignedAt: a.assignedAt,
        unassignedAt: a.unassignedAt || '',
        condition: a.conditionAtAssignment,
        assignedBy: a.assignedBy?.name || '',
        isActive: a.isActive ? 'Yes' : 'No',
        reason: a.reason || ''
      }));
    } else if (type === 'lifecycle') {
      const hFilter = { hotelId: req.hotelId };
      if (startDate || endDate) {
        hFilter.eventDate = {};
        if (startDate) hFilter.eventDate.$gte = new Date(startDate);
        if (endDate) hFilter.eventDate.$lte = new Date(`${endDate}T23:59:59.999Z`);
      }
      const history = await AssetHistory.find(hFilter)
        .populate('assetId', 'assetCode name')
        .populate('roomId', 'roomNumber')
        .populate('performedBy', 'name')
        .sort({ eventDate: -1 })
        .limit(1000)
        .lean();

      headers = ['Date', 'Asset ID', 'Asset Name', 'Event', 'Room', 'Cost', 'Performed By', 'Notes'];
      rows = history.map((h) => ({
        eventDate: h.eventDate,
        assetCode: h.assetId?.assetCode || '',
        assetName: h.assetId?.name || '',
        eventType: h.eventType,
        roomNumber: h.roomId?.roomNumber || '-',
        cost: h.cost || 0,
        performedBy: h.performedBy?.name || '',
        notes: h.notes || ''
      }));
    } else {
      if (type === 'warranty_expiry') {
        const soon = new Date(Date.now() + 90 * 24 * 60 * 60 * 1000);
        filter.warrantyExpiryDate = { $ne: null, $lte: soon };
      } else if (type === 'room_wise') {
        filter.assignedRoomId = filter.assignedRoomId || { $ne: null };
      }
      const assets = await Asset.find(filter)
        .populate('categoryId', 'name')
        .populate('assignedRoomId', 'roomNumber floor')
        .sort({ assetCode: 1 })
        .lean();

      headers = ['Asset ID', 'Name', 'Category', 'Brand / Model', 'Serial No', 'Room', 'Floor', 'Condition', 'Status', 'Purchase Cost', 'Repair Spend', 'Warranty Expiry'];
      rows = assets.map((a) => ({
        assetCode: a.assetCode,
        name: a.name,
        category: a.categoryId?.name || a.categoryName,
        brandModel: [a.brand, a.modelNumber].filter(Boolean).join(' / '),
        serialNumber: a.serialNumber || '',
        roomNumber: a.assignedRoomId?.roomNumber || 'Unassigned',
        floor: a.assignedRoomId?.floor || a.assignedFloor || '-',
        condition: a.currentCondition,
        status: a.status,
        purchaseCost: a.purchaseCost || 0,
        totalRepairExpenditure: a.totalRepairExpenditure || 0,
        warrantyExpiryDate: a.warrantyExpiryDate || ''
      }));
    }

    if (format === 'csv') {
      const csv = toCsv(headers, rows.map((r) => Object.values(r)));
      res.setHeader('Content-Type', 'text/csv');
      res.setHeader('Content-Disposition', `attachment; filename="asset-${type}-report.csv"`);
      return res.send(csv);
    }

    res.json({ success: true, data: { type, headers, rows, total: rows.length } });
  } catch (err) {
    next(err);
  }
};
