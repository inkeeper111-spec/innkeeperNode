import mongoose from 'mongoose';
import {
  RoomInventoryCategory,
  RoomInventoryItem,
  RoomInventoryTemplate,
  RoomInventory,
  RoomInventoryTransaction,
  Room,
  RoomType,
  Unit
} from '../models/index.js';
import { ROOM_INVENTORY_UNITS } from '../models/RoomInventoryItem.js';
import { ROLES } from '../config/constants.js';
import { logAudit } from '../services/auditService.js';
import { notifyRoles } from '../services/notificationService.js';

const DEFAULT_CATEGORIES = [
  { name: 'Toiletries', slug: 'toiletries', description: 'Soaps, shampoos, conditioners, dental & shaving kits' },
  { name: 'Guest Amenities', slug: 'guest_amenities', description: 'Slippers, robes, stationery, welcome kits' },
  { name: 'Linen', slug: 'linen', description: 'Bedsheets, pillow covers, bath & hand towels, duvets' },
  { name: 'Housekeeping Supplies', slug: 'housekeeping_supplies', description: 'Cleaning agents, tissues, trash liners' },
  { name: 'Beverages', slug: 'beverages', description: 'Water bottles, tea bags, coffee sachets, sugar' },
  { name: 'Minibar Items', slug: 'minibar_items', description: 'Snacks, soft drinks, juices, minibar consumables' },
  { name: 'Other Consumables', slug: 'other_consumables', description: 'Miscellaneous room consumables and spare items' }
];

const isAdminRole = (role) => [ROLES.SUPER_ADMIN, ROLES.HOTEL_ADMIN].includes(role);

const ensureDefaultCategories = async (hotelId, userId = null) => {
  const count = await RoomInventoryCategory.countDocuments({ hotelId });
  if (count > 0) return;
  const ops = DEFAULT_CATEGORIES.map((cat) => ({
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
  await RoomInventoryCategory.bulkWrite(ops, { ordered: false });
};

const generateNextItemCode = async (hotelId) => {
  const latest = await RoomInventoryItem.findOne({ hotelId, itemCode: /^RINV-\d+$/ })
    .sort({ itemCode: -1 })
    .select('itemCode')
    .lean();
  const lastNum = latest ? parseInt(latest.itemCode.replace('RINV-', ''), 10) || 0 : 0;
  return `RINV-${String(lastNum + 1).padStart(4, '0')}`;
};

const parsePagination = (query) => {
  const page = Math.max(1, parseInt(query.page, 10) || 1);
  const limit = Math.min(200, Math.max(1, parseInt(query.limit, 10) || 50));
  const skip = (page - 1) * limit;
  return { page, limit, skip };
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
// 1. CATEGORIES & UNITS
// ──────────────────────────────────────────────────────────────
export const getCategories = async (req, res, next) => {
  try {
    await ensureDefaultCategories(req.hotelId, req.user._id);
    const { includeInactive } = req.query;
    const filter = { hotelId: req.hotelId };
    if (includeInactive !== 'true') filter.isActive = true;
    const categories = await RoomInventoryCategory.find(filter).sort({ name: 1 }).lean();
    res.json({ success: true, data: categories });
  } catch (err) {
    next(err);
  }
};

export const createCategory = async (req, res, next) => {
  try {
    if (!isAdminRole(req.user.role)) {
      return res.status(403).json({ success: false, message: 'Only administrators can create inventory categories.' });
    }
    const name = String(req.body.name || '').trim();
    if (!name) {
      return res.status(400).json({ success: false, message: 'Category name is required.' });
    }
    const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
    const existing = await RoomInventoryCategory.findOne({ hotelId: req.hotelId, slug });
    if (existing) {
      return res.status(409).json({ success: false, message: 'A category with this name already exists.' });
    }
    const category = await RoomInventoryCategory.create({
      hotelId: req.hotelId,
      name,
      slug,
      description: String(req.body.description || '').trim(),
      isActive: req.body.isActive !== false,
      createdBy: req.user._id,
      updatedBy: req.user._id
    });
    res.status(201).json({ success: true, message: 'Category created.', data: category });
  } catch (err) {
    next(err);
  }
};

export const updateCategory = async (req, res, next) => {
  try {
    if (!isAdminRole(req.user.role)) {
      return res.status(403).json({ success: false, message: 'Only administrators can update inventory categories.' });
    }
    const category = await RoomInventoryCategory.findOne({ _id: req.params.id, hotelId: req.hotelId });
    if (!category) return res.status(404).json({ success: false, message: 'Category not found.' });

    if (req.body.name !== undefined) {
      const name = String(req.body.name || '').trim();
      if (!name) return res.status(400).json({ success: false, message: 'Category name cannot be empty.' });
      category.name = name;
      category.slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
    }
    if (req.body.description !== undefined) category.description = String(req.body.description || '').trim();
    if (req.body.isActive !== undefined) category.isActive = Boolean(req.body.isActive);
    category.updatedBy = req.user._id;
    await category.save();
    res.json({ success: true, message: 'Category updated.', data: category });
  } catch (err) {
    next(err);
  }
};

export const getUnits = async (req, res, next) => {
  try {
    const customUnits = await Unit.find({ hotelId: req.hotelId, isActive: true })
      .select('name symbol category conversionFactor')
      .sort({ name: 1 })
      .lean();
    const standardNames = ROOM_INVENTORY_UNITS;
    res.json({
      success: true,
      data: {
        standardUnits: standardNames,
        customUnits
      }
    });
  } catch (err) {
    next(err);
  }
};

// ──────────────────────────────────────────────────────────────
// 2. INVENTORY MASTER ITEMS
// ──────────────────────────────────────────────────────────────
export const getItems = async (req, res, next) => {
  try {
    await ensureDefaultCategories(req.hotelId, req.user._id);
    const { search, categoryId, status, lowStock } = req.query;
    const { page, limit, skip } = parsePagination(req.query);

    const filter = { hotelId: req.hotelId };
    if (categoryId && categoryId !== 'all') filter.categoryId = categoryId;
    if (status === 'active') filter.isActive = true;
    else if (status === 'inactive') filter.isActive = false;
    if (search && search.trim()) {
      const rx = new RegExp(search.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
      filter.$or = [{ itemName: rx }, { itemCode: rx }, { supplier: rx }, { description: rx }];
    }
    if (lowStock === 'true') {
      filter.$expr = { $lte: ['$currentStock', '$reorderLevel'] };
    }

    const [items, total] = await Promise.all([
      RoomInventoryItem.find(filter)
        .populate('categoryId', 'name slug')
        .populate('vendorId', 'name phone')
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .lean(),
      RoomInventoryItem.countDocuments(filter)
    ]);

    res.json({
      success: true,
      data: items,
      pagination: { page, limit, total, pages: Math.ceil(total / limit) || 1 }
    });
  } catch (err) {
    next(err);
  }
};

export const createItem = async (req, res, next) => {
  try {
    if (!isAdminRole(req.user.role)) {
      return res.status(403).json({ success: false, message: 'Only administrators can create inventory master items.' });
    }
    const {
      itemName,
      itemCode: requestedItemCode,
      categoryId,
      description = '',
      baseUnit = 'Pieces',
      purchaseUnit = baseUnit,
      unitConversion = 1,
      currentStock = 0,
      minStockLevel = 0,
      reorderLevel = 0,
      maxStockLevel = null,
      unitPurchasePrice = 0,
      supplier = '',
      vendorId = null,
      isActive = true
    } = req.body;

    if (!itemName || !String(itemName).trim()) {
      return res.status(400).json({ success: false, message: 'Item name is required.' });
    }
    if (!categoryId) {
      return res.status(400).json({ success: false, message: 'Category is required.' });
    }
    const category = await RoomInventoryCategory.findOne({ _id: categoryId, hotelId: req.hotelId });
    if (!category) {
      return res.status(404).json({ success: false, message: 'Inventory category not found in this hotel.' });
    }
    const conv = Number(unitConversion);
    if (!Number.isFinite(conv) || conv <= 0) {
      return res.status(400).json({ success: false, message: 'Unit conversion must be a valid number greater than 0.' });
    }
    const stock = Number(currentStock);
    const minLvl = Number(minStockLevel);
    const reorderLvl = Number(reorderLevel);
    const maxLvl = maxStockLevel === null || maxStockLevel === '' ? null : Number(maxStockLevel);
    const price = Number(unitPurchasePrice);
    if (
      !Number.isFinite(stock) || !Number.isFinite(minLvl) || !Number.isFinite(reorderLvl)
      || !Number.isFinite(price) || (maxLvl !== null && !Number.isFinite(maxLvl))
    ) {
      return res.status(400).json({ success: false, message: 'Stock levels and purchase price must be valid numbers.' });
    }
    if (stock < 0 || minLvl < 0 || reorderLvl < 0 || price < 0 || (maxLvl !== null && maxLvl < 0)) {
      return res.status(400).json({ success: false, message: 'Stock levels and purchase price cannot be negative.' });
    }
    if (maxLvl !== null && maxLvl < minLvl) {
      return res.status(400).json({ success: false, message: 'Maximum stock level cannot be less than minimum stock level.' });
    }

    let itemCode;
    if (requestedItemCode && String(requestedItemCode).trim()) {
      itemCode = String(requestedItemCode).trim().toUpperCase();
      const dup = await RoomInventoryItem.findOne({ hotelId: req.hotelId, itemCode }).select('_id').lean();
      if (dup) {
        return res.status(409).json({ success: false, message: `Inventory item code ${itemCode} already exists.` });
      }
    } else {
      itemCode = await generateNextItemCode(req.hotelId);
    }
    const item = await RoomInventoryItem.create({
      hotelId: req.hotelId,
      propertyId: req.propertyId || null,
      itemName: String(itemName).trim(),
      itemCode,
      categoryId: category._id,
      categoryName: category.name,
      description: String(description || '').trim(),
      baseUnit: String(baseUnit).trim(),
      purchaseUnit: String(purchaseUnit || baseUnit).trim(),
      unitConversion: conv,
      currentStock: stock,
      minStockLevel: minLvl,
      reorderLevel: reorderLvl,
      maxStockLevel: maxLvl,
      unitPurchasePrice: price,
      supplier: String(supplier || '').trim(),
      vendorId: vendorId || null,
      isActive: Boolean(isActive),
      createdBy: req.user._id,
      updatedBy: req.user._id
    });

    if (stock > 0) {
      await RoomInventoryTransaction.create({
        hotelId: req.hotelId,
        propertyId: req.propertyId || null,
        itemId: item._id,
        transactionType: 'initial_allocation',
        quantity: stock,
        previousQuantity: 0,
        updatedQuantity: stock,
        reason: 'Opening central stock on item creation',
        staffId: req.user._id,
        referenceType: 'stock_in',
        referenceId: item._id
      });
    }

    await logAudit({
      hotelId: req.hotelId,
      action: 'CREATE_ROOM_INVENTORY_ITEM',
      entity: 'RoomInventoryItem',
      entityId: item._id,
      details: { itemCode: item.itemCode, itemName: item.itemName },
      req
    });

    res.status(201).json({ success: true, message: 'Inventory item created.', data: item });
  } catch (err) {
    next(err);
  }
};

export const updateItem = async (req, res, next) => {
  try {
    if (!isAdminRole(req.user.role)) {
      return res.status(403).json({ success: false, message: 'Only administrators can update inventory master items.' });
    }
    const item = await RoomInventoryItem.findOne({ _id: req.params.id, hotelId: req.hotelId });
    if (!item) return res.status(404).json({ success: false, message: 'Inventory item not found.' });

    const fields = [
      'itemName', 'description', 'baseUnit', 'purchaseUnit',
      'unitConversion', 'minStockLevel', 'reorderLevel', 'maxStockLevel',
      'unitPurchasePrice', 'supplier', 'vendorId', 'isActive'
    ];
    for (const f of fields) {
      if (req.body[f] !== undefined) {
        if (['unitConversion', 'minStockLevel', 'reorderLevel', 'unitPurchasePrice'].includes(f)) {
          const v = Number(req.body[f]);
          if (!Number.isFinite(v) || v < 0 || (f === 'unitConversion' && v <= 0)) {
            return res.status(400).json({ success: false, message: `Invalid value for ${f}.` });
          }
          item[f] = v;
        } else if (f === 'maxStockLevel') {
          item.maxStockLevel = req.body[f] === null || req.body[f] === '' ? null : Number(req.body[f]);
        } else {
          item[f] = req.body[f];
        }
      }
    }

    if (req.body.categoryId && String(req.body.categoryId) !== String(item.categoryId)) {
      const cat = await RoomInventoryCategory.findOne({ _id: req.body.categoryId, hotelId: req.hotelId });
      if (!cat) return res.status(404).json({ success: false, message: 'Category not found.' });
      item.categoryId = cat._id;
      item.categoryName = cat.name;
    }

    item.updatedBy = req.user._id;
    await item.save();
    res.json({ success: true, message: 'Inventory item updated.', data: item });
  } catch (err) {
    next(err);
  }
};

export const receiveCentralStock = async (req, res, next) => {
  try {
    if (!isAdminRole(req.user.role)) {
      return res.status(403).json({ success: false, message: 'Only administrators can receive central stock.' });
    }
    const { quantity, unitMode = 'base', reason = 'Stock received' } = req.body;
    const qty = Number(quantity);
    if (!Number.isFinite(qty) || qty <= 0) {
      return res.status(400).json({ success: false, message: 'Quantity must be greater than 0.' });
    }
    const item = await RoomInventoryItem.findOne({ _id: req.params.id, hotelId: req.hotelId });
    if (!item) return res.status(404).json({ success: false, message: 'Inventory item not found.' });

    const baseQty = unitMode === 'purchase' ? qty * item.unitConversion : qty;
    const previousQuantity = item.currentStock;
    const updatedQuantity = Math.round((previousQuantity + baseQty) * 1000) / 1000;
    item.currentStock = updatedQuantity;
    item.updatedBy = req.user._id;
    await item.save();

    const tx = await RoomInventoryTransaction.create({
      hotelId: req.hotelId,
      propertyId: req.propertyId || null,
      itemId: item._id,
      transactionType: 'stock_replenishment',
      quantity: baseQty,
      previousQuantity,
      updatedQuantity,
      reason: String(reason || 'Central stock received').trim(),
      staffId: req.user._id,
      referenceType: 'stock_in',
      referenceId: item._id
    });

    res.json({ success: true, message: `Added ${baseQty} ${item.baseUnit} to central stock.`, data: { item, transaction: tx } });
  } catch (err) {
    next(err);
  }
};

export const deleteItem = async (req, res, next) => {
  try {
    if (!isAdminRole(req.user.role)) {
      return res.status(403).json({ success: false, message: 'Only administrators can delete inventory items.' });
    }
    const item = await RoomInventoryItem.findOne({ _id: req.params.id, hotelId: req.hotelId });
    if (!item) return res.status(404).json({ success: false, message: 'Inventory item not found.' });

    const txCount = await RoomInventoryTransaction.countDocuments({ hotelId: req.hotelId, itemId: item._id });
    if (txCount > 0) {
      item.isActive = false;
      item.updatedBy = req.user._id;
      await item.save();
      return res.json({
        success: true,
        deactivatedOnly: true,
        message: 'Item has historical transactions and was deactivated to preserve audit history.',
        data: item
      });
    }

    await RoomInventoryItem.deleteOne({ _id: item._id, hotelId: req.hotelId });
    res.json({ success: true, message: 'Inventory item deleted.' });
  } catch (err) {
    next(err);
  }
};

// ──────────────────────────────────────────────────────────────
// 3. ROOM INVENTORY TEMPLATES
// ──────────────────────────────────────────────────────────────
export const getTemplates = async (req, res, next) => {
  try {
    const templates = await RoomInventoryTemplate.find({ hotelId: req.hotelId })
      .populate('roomTypeId', 'name code basePrice')
      .populate('items.itemId', 'itemName itemCode baseUnit categoryName isActive')
      .populate('updatedBy', 'name')
      .sort({ updatedAt: -1 })
      .lean();
    res.json({ success: true, data: templates });
  } catch (err) {
    next(err);
  }
};

export const saveTemplate = async (req, res, next) => {
  try {
    if (!isAdminRole(req.user.role)) {
      return res.status(403).json({ success: false, message: 'Only administrators can manage room inventory templates.' });
    }
    const { roomTypeId, name, description = '', items = [], changeNotes = '' } = req.body;
    if (!roomTypeId) return res.status(400).json({ success: false, message: 'Room category is required.' });
    const roomType = await RoomType.findOne({ _id: roomTypeId, hotelId: req.hotelId });
    if (!roomType) return res.status(404).json({ success: false, message: 'Room category not found in this hotel.' });

    if (!Array.isArray(items) || items.length === 0) {
      return res.status(400).json({ success: false, message: 'Add at least one inventory item to the template.' });
    }

    const itemIds = items.map((i) => i.itemId);
    const validItems = await RoomInventoryItem.find({ _id: { $in: itemIds }, hotelId: req.hotelId }).lean();
    const itemMap = new Map(validItems.map((i) => [String(i._id), i]));

    const normalizedItems = [];
    const seen = new Set();
    for (const entry of items) {
      const idStr = String(entry.itemId || '');
      const master = itemMap.get(idStr);
      if (!master) {
        return res.status(400).json({ success: false, message: 'One or more template items do not belong to this hotel.' });
      }
      if (seen.has(idStr)) continue;
      seen.add(idStr);
      const qty = Number(entry.standardQuantity);
      if (!Number.isFinite(qty) || qty < 0) {
        return res.status(400).json({ success: false, message: `Invalid standard quantity for ${master.itemName}.` });
      }
      normalizedItems.push({
        itemId: master._id,
        itemNameSnapshot: master.itemName,
        standardQuantity: qty
      });
    }

    let template = await RoomInventoryTemplate.findOne({ hotelId: req.hotelId, roomTypeId });
    if (template) {
      template.versionHistory.push({
        version: template.version,
        items: template.items,
        changedBy: req.user._id,
        changeNotes: String(changeNotes || `Updated to v${template.version + 1}`).trim(),
        changedAt: new Date()
      });
      template.version += 1;
      template.name = String(name || `${roomType.name} Standard Template`).trim();
      template.description = String(description || '').trim();
      template.items = normalizedItems;
      template.updatedBy = req.user._id;
      await template.save();
    } else {
      template = await RoomInventoryTemplate.create({
        hotelId: req.hotelId,
        propertyId: req.propertyId || null,
        roomTypeId,
        name: String(name || `${roomType.name} Standard Template`).trim(),
        description: String(description || '').trim(),
        items: normalizedItems,
        version: 1,
        versionHistory: [],
        createdBy: req.user._id,
        updatedBy: req.user._id
      });
    }

    const populated = await RoomInventoryTemplate.findById(template._id)
      .populate('roomTypeId', 'name code')
      .populate('items.itemId', 'itemName itemCode baseUnit categoryName');

    res.status(200).json({ success: true, message: `Template saved (v${template.version}).`, data: populated });
  } catch (err) {
    next(err);
  }
};

export const deleteTemplate = async (req, res, next) => {
  try {
    if (!isAdminRole(req.user.role)) {
      return res.status(403).json({ success: false, message: 'Only administrators can delete templates.' });
    }
    const deleted = await RoomInventoryTemplate.findOneAndDelete({ _id: req.params.id, hotelId: req.hotelId });
    if (!deleted) return res.status(404).json({ success: false, message: 'Template not found.' });
    res.json({ success: true, message: 'Template deleted.' });
  } catch (err) {
    next(err);
  }
};

export const applyTemplateToRooms = async (req, res, next) => {
  try {
    if (!isAdminRole(req.user.role)) {
      return res.status(403).json({ success: false, message: 'Only administrators can apply templates to rooms.' });
    }
    const { roomIds = [], confirmOverwrite = false } = req.body;
    const template = await RoomInventoryTemplate.findOne({ _id: req.params.id, hotelId: req.hotelId });
    if (!template) return res.status(404).json({ success: false, message: 'Template not found.' });

    let targetRooms;
    if (Array.isArray(roomIds) && roomIds.length > 0) {
      targetRooms = await Room.find({ _id: { $in: roomIds }, hotelId: req.hotelId });
    } else {
      targetRooms = await Room.find({ hotelId: req.hotelId, roomTypeId: template.roomTypeId, isActive: true });
    }
    if (!targetRooms.length) {
      return res.status(400).json({ success: false, message: 'No matching rooms found to apply this template.' });
    }

    const targetRoomIds = targetRooms.map((r) => r._id);
    const existingAllocations = await RoomInventory.find({
      hotelId: req.hotelId,
      roomId: { $in: targetRoomIds }
    }).populate('roomId', 'roomNumber').lean();

    if (existingAllocations.length > 0 && !confirmOverwrite) {
      const conflictingRooms = [...new Set(existingAllocations.map((a) => a.roomId?.roomNumber).filter(Boolean))];
      return res.status(409).json({
        success: false,
        requiresConfirmation: true,
        conflictingRooms,
        message: `Existing room inventory found in room(s): ${conflictingRooms.join(', ')}. Confirm overwrite to proceed.`
      });
    }

    const session = await mongoose.startSession();
    try {
      await session.withTransaction(async () => {
        for (const room of targetRooms) {
          for (const tplItem of template.items) {
            const existing = await RoomInventory.findOne({
              hotelId: req.hotelId,
              roomId: room._id,
              itemId: tplItem.itemId
            }).session(session);

            const previousQty = existing ? existing.availableQuantity : 0;
            const targetQty = tplItem.standardQuantity;

            if (existing) {
              existing.templateId = template._id;
              existing.standardQuantity = targetQty;
              existing.availableQuantity = targetQty;
              existing.isOverride = false;
              existing.lastReplenishedAt = new Date();
              existing.updatedBy = req.user._id;
              await existing.save({ session });
            } else {
              const created = new RoomInventory({
                hotelId: req.hotelId,
                propertyId: room.propertyId || req.propertyId || null,
                roomId: room._id,
                itemId: tplItem.itemId,
                templateId: template._id,
                standardQuantity: targetQty,
                availableQuantity: targetQty,
                consumedQuantity: 0,
                damagedQuantity: 0,
                missingQuantity: 0,
                isOverride: false,
                lastReplenishedAt: new Date(),
                updatedBy: req.user._id
              });
              await created.save({ session });
            }

            await RoomInventoryTransaction.create([{
              hotelId: req.hotelId,
              propertyId: room.propertyId || req.propertyId || null,
              roomId: room._id,
              itemId: tplItem.itemId,
              transactionType: 'initial_allocation',
              quantity: targetQty,
              previousQuantity: previousQty,
              updatedQuantity: targetQty,
              reason: `Applied template "${template.name}" (v${template.version})`,
              staffId: req.user._id,
              referenceType: 'template_apply',
              referenceId: template._id
            }], { session });
          }
        }
      });
    } finally {
      await session.endSession();
    }

    res.json({
      success: true,
      message: `Template applied to ${targetRooms.length} room(s).`,
      data: { appliedRoomsCount: targetRooms.length }
    });
  } catch (err) {
    next(err);
  }
};

// ──────────────────────────────────────────────────────────────
// 4. ROOM-WISE INVENTORY ALLOCATION & TRANSACTIONS
// ──────────────────────────────────────────────────────────────
export const getRoomInventories = async (req, res, next) => {
  try {
    const { roomId, floor, roomTypeId, categoryId, status } = req.query;
    const roomFilter = { hotelId: req.hotelId, isActive: true };
    if (roomId && roomId !== 'all') roomFilter._id = roomId;
    if (floor && floor !== 'all') roomFilter.floor = floor;
    if (roomTypeId && roomTypeId !== 'all') roomFilter.roomTypeId = roomTypeId;

    const rooms = await Room.find(roomFilter).populate('roomTypeId', 'name code').sort({ roomNumber: 1 }).lean();
    const roomIds = rooms.map((r) => r._id);

    const invFilter = { hotelId: req.hotelId, roomId: { $in: roomIds } };
    if (status && status !== 'all') invFilter.inventoryStatus = status;

    let allocations = await RoomInventory.find(invFilter)
      .populate({
        path: 'roomId',
        select: 'roomNumber floor roomStatus roomTypeId',
        populate: { path: 'roomTypeId', select: 'name code' }
      })
      .populate('itemId', 'itemName itemCode categoryId categoryName baseUnit currentStock reorderLevel unitPurchasePrice')
      .sort({ updatedAt: -1 })
      .lean();

    if (categoryId && categoryId !== 'all') {
      allocations = allocations.filter((a) => String(a.itemId?.categoryId) === String(categoryId));
    }

    res.json({ success: true, data: allocations, rooms });
  } catch (err) {
    next(err);
  }
};

export const getRoomInventoryByRoom = async (req, res, next) => {
  try {
    const room = await Room.findOne({ _id: req.params.roomId, hotelId: req.hotelId })
      .populate('roomTypeId', 'name code')
      .lean();
    if (!room) return res.status(404).json({ success: false, message: 'Room not found in this hotel.' });

    const items = await RoomInventory.find({ hotelId: req.hotelId, roomId: room._id })
      .populate('itemId', 'itemName itemCode categoryId categoryName baseUnit currentStock reorderLevel unitPurchasePrice')
      .sort({ createdAt: 1 })
      .lean();

    res.json({ success: true, data: { room, items } });
  } catch (err) {
    next(err);
  }
};

export const allocateOrUpdateRoomItem = async (req, res, next) => {
  try {
    const {
      roomId,
      itemId,
      transactionType = 'initial_allocation',
      quantity,
      standardQuantity,
      targetRoomId = null,
      reason = '',
      deductCentralStock = false,
      idempotencyKey = ''
    } = req.body;

    const cleanIdemKey = String(idempotencyKey || req.headers['idempotency-key'] || '').trim();
    if (cleanIdemKey) {
      const existingTx = await RoomInventoryTransaction.findOne({
        hotelId: req.hotelId,
        idempotencyKey: cleanIdemKey
      }).lean();
      if (existingTx) {
        return res.status(409).json({
          success: false,
          message: 'Duplicate inventory transaction detected (idempotency key already processed).',
          data: { transaction: existingTx }
        });
      }
    }

    if (!roomId || !itemId) {
      return res.status(400).json({ success: false, message: 'Room and inventory item are required.' });
    }
    const qty = Number(quantity);
    if (!Number.isFinite(qty) || (transactionType !== 'adjustment' && qty <= 0) || (transactionType === 'adjustment' && qty < 0)) {
      return res.status(400).json({ success: false, message: 'Enter a valid quantity.' });
    }
    if (transactionType === 'adjustment' && !String(reason || '').trim()) {
      return res.status(400).json({ success: false, message: 'A mandatory reason is required for inventory adjustments.' });
    }
    if (['adjustment', 'initial_allocation', 'transfer'].includes(transactionType)
      && !isAdminRole(req.user.role)
      && req.user.role !== ROLES.HOUSEKEEPING_STAFF) {
      return res.status(403).json({ success: false, message: 'You do not have permission for this inventory operation.' });
    }
    if (transactionType === 'adjustment' && !isAdminRole(req.user.role)) {
      return res.status(403).json({ success: false, message: 'Only administrators can perform direct inventory adjustments.' });
    }

    const [room, item] = await Promise.all([
      Room.findOne({ _id: roomId, hotelId: req.hotelId }),
      RoomInventoryItem.findOne({ _id: itemId, hotelId: req.hotelId })
    ]);
    if (!room) return res.status(404).json({ success: false, message: 'Room not found in this hotel.' });
    if (!item) return res.status(404).json({ success: false, message: 'Inventory item not found in this hotel.' });
    if (!item.isActive && ['initial_allocation', 'stock_replenishment'].includes(transactionType)) {
      return res.status(409).json({ success: false, message: `Inventory item "${item.itemName}" is inactive and cannot be allocated or replenished.` });
    }

    let targetRoom = null;
    if (transactionType === 'transfer') {
      if (!targetRoomId || String(targetRoomId) === String(roomId)) {
        return res.status(400).json({ success: false, message: 'Choose a different destination room for transfer.' });
      }
      targetRoom = await Room.findOne({ _id: targetRoomId, hotelId: req.hotelId });
      if (!targetRoom) return res.status(404).json({ success: false, message: 'Destination room not found in this hotel.' });
    }

    let resultRecord;
    let txRecord;
    const session = await mongoose.startSession();
    try {
      await session.withTransaction(async () => {
        let allocation = await RoomInventory.findOne({
          hotelId: req.hotelId,
          roomId: room._id,
          itemId: item._id
        }).session(session);

        if (!allocation) {
          allocation = new RoomInventory({
            hotelId: req.hotelId,
            propertyId: room.propertyId || req.propertyId || null,
            roomId: room._id,
            itemId: item._id,
            standardQuantity: standardQuantity !== undefined ? Number(standardQuantity) : qty,
            availableQuantity: 0,
            consumedQuantity: 0,
            damagedQuantity: 0,
            missingQuantity: 0,
            isOverride: true,
            updatedBy: req.user._id
          });
        }

        const prevQty = allocation.availableQuantity;
        let nextQty = prevQty;

        if (standardQuantity !== undefined && standardQuantity !== null && standardQuantity !== '') {
          const std = Number(standardQuantity);
          if (Number.isFinite(std) && std >= 0) {
            allocation.standardQuantity = std;
            allocation.isOverride = true;
          }
        }

        switch (transactionType) {
          case 'initial_allocation':
            nextQty = prevQty + qty;
            allocation.lastReplenishedAt = new Date();
            if (deductCentralStock) {
              if (item.currentStock < qty) {
                const err = new Error(`Insufficient central stock for ${item.itemName}. Available: ${item.currentStock}`);
                err.statusCode = 400;
                throw err;
              }
              item.currentStock -= qty;
              await item.save({ session });
            }
            break;
          case 'stock_replenishment':
            if (item.currentStock < qty) {
              const err = new Error(`Insufficient central stock for ${item.itemName}. Available: ${item.currentStock}`);
              err.statusCode = 400;
              throw err;
            }
            item.currentStock -= qty;
            await item.save({ session });
            nextQty = prevQty + qty;
            allocation.lastReplenishedAt = new Date();
            break;
          case 'consumption':
            if (prevQty < qty) {
              const err = new Error(`Room inventory cannot become negative. Available: ${prevQty}`);
              err.statusCode = 400;
              throw err;
            }
            nextQty = prevQty - qty;
            allocation.consumedQuantity += qty;
            break;
          case 'damage':
            if (prevQty < qty) {
              const err = new Error(`Damaged quantity cannot exceed available room stock (${prevQty}).`);
              err.statusCode = 400;
              throw err;
            }
            nextQty = prevQty - qty;
            allocation.damagedQuantity += qty;
            break;
          case 'missing':
            if (prevQty < qty) {
              const err = new Error(`Missing quantity cannot exceed available room stock (${prevQty}).`);
              err.statusCode = 400;
              throw err;
            }
            nextQty = prevQty - qty;
            allocation.missingQuantity += qty;
            break;
          case 'return':
            if (prevQty < qty) {
              const err = new Error(`Return quantity cannot exceed available room stock (${prevQty}).`);
              err.statusCode = 400;
              throw err;
            }
            nextQty = prevQty - qty;
            item.currentStock += qty;
            await item.save({ session });
            break;
          case 'adjustment':
            nextQty = qty;
            break;
          case 'transfer': {
            if (prevQty < qty) {
              const err = new Error(`Transfer quantity cannot exceed available room stock (${prevQty}).`);
              err.statusCode = 400;
              throw err;
            }
            nextQty = prevQty - qty;
            let destAlloc = await RoomInventory.findOne({
              hotelId: req.hotelId,
              roomId: targetRoom._id,
              itemId: item._id
            }).session(session);
            const destPrev = destAlloc ? destAlloc.availableQuantity : 0;
            if (!destAlloc) {
              destAlloc = new RoomInventory({
                hotelId: req.hotelId,
                propertyId: targetRoom.propertyId || req.propertyId || null,
                roomId: targetRoom._id,
                itemId: item._id,
                standardQuantity: allocation.standardQuantity || qty,
                availableQuantity: qty,
                lastReplenishedAt: new Date(),
                updatedBy: req.user._id
              });
            } else {
              destAlloc.availableQuantity += qty;
              destAlloc.lastReplenishedAt = new Date();
              destAlloc.updatedBy = req.user._id;
            }
            await destAlloc.save({ session });
            await RoomInventoryTransaction.create([{
              hotelId: req.hotelId,
              propertyId: targetRoom.propertyId || req.propertyId || null,
              roomId: targetRoom._id,
              targetRoomId: room._id,
              itemId: item._id,
              transactionType: 'transfer',
              quantity: qty,
              previousQuantity: destPrev,
              updatedQuantity: destAlloc.availableQuantity,
              reason: reason || `Transferred in from Room ${room.roomNumber}`,
              staffId: req.user._id,
              referenceType: 'room_allocation'
            }], { session });
            break;
          }
          default: {
            const err = new Error('Unsupported transaction type.');
            err.statusCode = 400;
            throw err;
          }
        }

        if (nextQty < 0) {
          const err = new Error('Room inventory cannot become negative.');
          err.statusCode = 400;
          throw err;
        }

        allocation.availableQuantity = nextQty;
        allocation.updatedBy = req.user._id;
        await allocation.save({ session });

        const [createdTx] = await RoomInventoryTransaction.create([{
          hotelId: req.hotelId,
          propertyId: room.propertyId || req.propertyId || null,
          roomId: room._id,
          targetRoomId: targetRoom?._id || null,
          itemId: item._id,
          transactionType,
          quantity: qty,
          previousQuantity: prevQty,
          updatedQuantity: nextQty,
          reason: String(reason || '').trim(),
          staffId: req.user._id,
          referenceType: 'room_allocation',
          referenceId: allocation._id,
          ...(cleanIdemKey ? { idempotencyKey: cleanIdemKey } : {})
        }], { session });

        resultRecord = allocation;
        txRecord = createdTx;
      });
    } finally {
      await session.endSession();
    }

    // Trigger alerts when damaged/missing or below reorder level
    if (['damage', 'missing'].includes(transactionType)) {
      await notifyRoles({
        hotelId: req.hotelId,
        roles: [ROLES.HOTEL_ADMIN],
        title: `Room inventory ${transactionType} reported`,
        message: `${qty} ${item.baseUnit} of ${item.itemName} reported ${transactionType} in Room ${room.roomNumber}.`,
        module: 'inventory',
        eventType: `room_inventory_${transactionType}`,
        relatedRecordId: txRecord._id,
        priority: 'high',
        link: '/room-inventory',
        eventId: `room-inv-${transactionType}:${txRecord._id}`
      }).catch(() => {});
    }
    if (item.currentStock <= item.reorderLevel) {
      await notifyRoles({
        hotelId: req.hotelId,
        roles: [ROLES.HOTEL_ADMIN],
        title: 'Inventory reorder alert',
        message: `${item.itemName} (${item.itemCode}) central stock (${item.currentStock}) is at or below reorder level (${item.reorderLevel}).`,
        module: 'inventory',
        eventType: 'room_inventory_reorder_alert',
        relatedRecordId: item._id,
        priority: 'medium',
        link: '/room-inventory',
        eventId: `room-inv-reorder:${item._id}:${new Date().toISOString().slice(0, 10)}`
      }).catch(() => {});
    }

    res.json({
      success: true,
      message: `Room inventory ${transactionType.replace(/_/g, ' ')} recorded.`,
      data: { allocation: resultRecord, transaction: txRecord }
    });
  } catch (err) {
    next(err);
  }
};

export const getTransactions = async (req, res, next) => {
  try {
    const { roomId, itemId, transactionType, startDate, endDate } = req.query;
    const { page, limit, skip } = parsePagination(req.query);
    const filter = { hotelId: req.hotelId };
    if (roomId && roomId !== 'all') filter.roomId = roomId;
    if (itemId && itemId !== 'all') filter.itemId = itemId;
    if (transactionType && transactionType !== 'all') filter.transactionType = transactionType;
    if (startDate || endDate) {
      filter.transactionDate = {};
      if (startDate) filter.transactionDate.$gte = new Date(startDate);
      if (endDate) filter.transactionDate.$lte = new Date(`${endDate}T23:59:59.999Z`);
    }

    const [transactions, total] = await Promise.all([
      RoomInventoryTransaction.find(filter)
        .populate('roomId', 'roomNumber floor')
        .populate('targetRoomId', 'roomNumber floor')
        .populate('itemId', 'itemName itemCode baseUnit categoryName')
        .populate('staffId', 'name role')
        .sort({ transactionDate: -1 })
        .skip(skip)
        .limit(limit)
        .lean(),
      RoomInventoryTransaction.countDocuments(filter)
    ]);

    res.json({
      success: true,
      data: transactions,
      pagination: { page, limit, total, pages: Math.ceil(total / limit) || 1 }
    });
  } catch (err) {
    next(err);
  }
};

// ──────────────────────────────────────────────────────────────
// 5. ALERTS & REPORTS
// ──────────────────────────────────────────────────────────────
export const getInventoryAlerts = async (req, res, next) => {
  try {
    const { floor, roomId, categoryId } = req.query;

    const itemFilter = { hotelId: req.hotelId, isActive: true };
    if (categoryId && categoryId !== 'all') itemFilter.categoryId = categoryId;
    const reorderItems = await RoomInventoryItem.find({
      ...itemFilter,
      $expr: { $lte: ['$currentStock', '$reorderLevel'] }
    }).populate('categoryId', 'name').lean();

    const roomFilter = { hotelId: req.hotelId, isActive: true };
    if (floor && floor !== 'all') roomFilter.floor = floor;
    if (roomId && roomId !== 'all') roomFilter._id = roomId;
    const rooms = await Room.find(roomFilter).select('_id').lean();
    const roomIds = rooms.map((r) => r._id);

    let roomAllocations = await RoomInventory.find({
      hotelId: req.hotelId,
      roomId: { $in: roomIds },
      $or: [
        { $expr: { $lt: ['$availableQuantity', '$standardQuantity'] } },
        { damagedQuantity: { $gt: 0 } },
        { missingQuantity: { $gt: 0 } }
      ]
    })
      .populate('roomId', 'roomNumber floor')
      .populate('itemId', 'itemName itemCode categoryId categoryName baseUnit')
      .lean();

    if (categoryId && categoryId !== 'all') {
      roomAllocations = roomAllocations.filter((a) => String(a.itemId?.categoryId) === String(categoryId));
    }

    const alerts = [];
    for (const item of reorderItems) {
      alerts.push({
        type: 'reorder_level',
        severity: item.currentStock <= item.minStockLevel ? 'critical' : 'warning',
        title: `${item.itemName} (${item.itemCode}) low central stock`,
        detail: `Current stock ${item.currentStock} ${item.baseUnit} <= Reorder level ${item.reorderLevel}`,
        itemId: item._id,
        categoryName: item.categoryId?.name || item.categoryName
      });
    }
    for (const alloc of roomAllocations) {
      if (alloc.availableQuantity < alloc.standardQuantity) {
        alerts.push({
          type: 'below_standard',
          severity: alloc.availableQuantity === 0 ? 'critical' : 'warning',
          title: `Room ${alloc.roomId?.roomNumber} - ${alloc.itemId?.itemName} below standard`,
          detail: `Available ${alloc.availableQuantity} / Standard ${alloc.standardQuantity} ${alloc.itemId?.baseUnit || ''}`,
          roomId: alloc.roomId?._id,
          roomNumber: alloc.roomId?.roomNumber,
          floor: alloc.roomId?.floor,
          itemId: alloc.itemId?._id,
          categoryName: alloc.itemId?.categoryName
        });
      }
      if (alloc.damagedQuantity > 0 || alloc.missingQuantity > 0) {
        alerts.push({
          type: 'damaged_missing',
          severity: 'high',
          title: `Room ${alloc.roomId?.roomNumber} - ${alloc.itemId?.itemName} damaged/missing`,
          detail: `Damaged: ${alloc.damagedQuantity}, Missing: ${alloc.missingQuantity}`,
          roomId: alloc.roomId?._id,
          roomNumber: alloc.roomId?.roomNumber,
          floor: alloc.roomId?.floor,
          itemId: alloc.itemId?._id,
          categoryName: alloc.itemId?.categoryName
        });
      }
    }

    res.json({
      success: true,
      data: {
        summary: {
          reorderCount: reorderItems.length,
          belowStandardCount: roomAllocations.filter((a) => a.availableQuantity < a.standardQuantity).length,
          damagedOrMissingCount: roomAllocations.filter((a) => a.damagedQuantity > 0 || a.missingQuantity > 0).length,
          totalAlerts: alerts.length
        },
        alerts
      }
    });
  } catch (err) {
    next(err);
  }
};

export const getRoomInventoryReport = async (req, res, next) => {
  try {
    const { type = 'room_wise', floor, roomId, categoryId, startDate, endDate, format } = req.query;

    const dateFilter = {};
    if (startDate) dateFilter.$gte = new Date(startDate);
    if (endDate) dateFilter.$lte = new Date(`${endDate}T23:59:59.999Z`);

    let rows = [];
    let headers = [];

    if (type === 'item_stock' || type === 'reorder') {
      const filter = { hotelId: req.hotelId };
      if (categoryId && categoryId !== 'all') filter.categoryId = categoryId;
      if (type === 'reorder') filter.$expr = { $lte: ['$currentStock', '$reorderLevel'] };
      const items = await RoomInventoryItem.find(filter).populate('categoryId', 'name').sort({ itemName: 1 }).lean();
      headers = ['Item Code', 'Item Name', 'Category', 'Base Unit', 'Current Stock', 'Min Level', 'Reorder Level', 'Unit Price', 'Supplier', 'Status'];
      rows = items.map((i) => ({
        itemCode: i.itemCode,
        itemName: i.itemName,
        category: i.categoryId?.name || i.categoryName,
        baseUnit: i.baseUnit,
        currentStock: i.currentStock,
        minStockLevel: i.minStockLevel,
        reorderLevel: i.reorderLevel,
        unitPurchasePrice: i.unitPurchasePrice,
        supplier: i.supplier,
        status: i.currentStock <= i.reorderLevel ? 'Reorder Required' : 'Healthy'
      }));
    } else if (['consumption', 'damaged_missing', 'replenishment', 'transactions'].includes(type)) {
      const txFilter = { hotelId: req.hotelId };
      if (roomId && roomId !== 'all') txFilter.roomId = roomId;
      if (Object.keys(dateFilter).length) txFilter.transactionDate = dateFilter;
      if (type === 'consumption') txFilter.transactionType = 'consumption';
      else if (type === 'damaged_missing') txFilter.transactionType = { $in: ['damage', 'missing'] };
      else if (type === 'replenishment') txFilter.transactionType = { $in: ['stock_replenishment', 'initial_allocation'] };

      let txs = await RoomInventoryTransaction.find(txFilter)
        .populate('roomId', 'roomNumber floor')
        .populate('itemId', 'itemName itemCode categoryId categoryName baseUnit')
        .populate('staffId', 'name')
        .sort({ transactionDate: -1 })
        .limit(1000)
        .lean();

      if (floor && floor !== 'all') txs = txs.filter((t) => String(t.roomId?.floor) === String(floor));
      if (categoryId && categoryId !== 'all') txs = txs.filter((t) => String(t.itemId?.categoryId) === String(categoryId));

      headers = ['Date', 'Room', 'Floor', 'Item Code', 'Item Name', 'Type', 'Quantity', 'Prev Qty', 'Updated Qty', 'Staff', 'Reason'];
      rows = txs.map((t) => ({
        date: t.transactionDate,
        roomNumber: t.roomId?.roomNumber || 'Central Store',
        floor: t.roomId?.floor || '-',
        itemCode: t.itemId?.itemCode || '',
        itemName: t.itemId?.itemName || '',
        transactionType: t.transactionType,
        quantity: t.quantity,
        previousQuantity: t.previousQuantity,
        updatedQuantity: t.updatedQuantity,
        staffName: t.staffId?.name || '',
        reason: t.reason || ''
      }));
    } else {
      // room_wise
      const roomFilter = { hotelId: req.hotelId };
      if (floor && floor !== 'all') roomFilter.floor = floor;
      if (roomId && roomId !== 'all') roomFilter._id = roomId;
      const rooms = await Room.find(roomFilter).select('_id').lean();
      let allocs = await RoomInventory.find({ hotelId: req.hotelId, roomId: { $in: rooms.map((r) => r._id) } })
        .populate({ path: 'roomId', select: 'roomNumber floor roomTypeId', populate: { path: 'roomTypeId', select: 'name' } })
        .populate('itemId', 'itemName itemCode categoryId categoryName baseUnit')
        .lean();
      if (categoryId && categoryId !== 'all') {
        allocs = allocs.filter((a) => String(a.itemId?.categoryId) === String(categoryId));
      }
      headers = ['Room', 'Floor', 'Category', 'Item Code', 'Item Name', 'Standard', 'Available', 'Consumed', 'Damaged', 'Missing', 'Status'];
      rows = allocs.map((a) => ({
        roomNumber: a.roomId?.roomNumber || '',
        floor: a.roomId?.floor || '',
        roomCategory: a.roomId?.roomTypeId?.name || '',
        itemCode: a.itemId?.itemCode || '',
        itemName: a.itemId?.itemName || '',
        standardQuantity: a.standardQuantity,
        availableQuantity: a.availableQuantity,
        consumedQuantity: a.consumedQuantity,
        damagedQuantity: a.damagedQuantity,
        missingQuantity: a.missingQuantity,
        status: a.inventoryStatus
      }));
    }

    if (format === 'csv') {
      const csvRows = rows.map((r) => Object.values(r));
      const csv = toCsv(headers, csvRows);
      res.setHeader('Content-Type', 'text/csv');
      res.setHeader('Content-Disposition', `attachment; filename="room-inventory-${type}-report.csv"`);
      return res.send(csv);
    }

    res.json({ success: true, data: { type, headers, rows, total: rows.length } });
  } catch (err) {
    next(err);
  }
};
