import request from 'supertest';
import mongoose from 'mongoose';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import app from '../app.js';
import { setup, teardown } from './setup.js';
import { seedDatabase } from '../utils/seeder.js';
import {
  Hotel,
  Property,
  Room,
  RoomType,
  User,
  HousekeepingTask,
  RoomInventoryItem,
  RoomInventory,
  RoomInventoryTransaction,
  Asset,
  AssetHistory,
  MaintenanceTicket,
  MaintenanceLog,
  MaintenanceExpense,
  Notification,
  Subscription
} from '../models/index.js';
import { ROLES, HOUSEKEEPING_STATUS, ROOM_STATUS } from '../config/constants.js';

const loginAs = async (email, password) => {
  const res = await request(app)
    .post('/api/v1/auth/login')
    .send({ email, password });
  const token = res.body?.data?.accessToken || res.body?.accessToken;
  if (res.status !== 200 || !token) {
    throw new Error(`Login failed for ${email}: ${res.status} ${JSON.stringify(res.body)}`);
  }
  return token;
};

describe('Innkeeper RIAM 140 Functional Test Cases (Positive, Negative, Integration & Concurrency)', () => {
  let adminToken;
  let hkToken;
  let techToken;
  let receptionToken;
  let chefToken;
  let otherHotelToken;

  let hotel;
  let otherHotel;
  let otherRoom;
  let rooms = [];
  let roomTypes = [];
  let techUser;
  let inactiveTechUser;

  // Shared fixtures created across suites
  let invCategoryId;
  let waterItemId;
  let towelItemId;
  let soapItemId;
  let sparePartItemId;
  let deluxeTemplateId;

  let assetCategoryId;
  let tvAssetId;
  let acAssetId;
  let disposedAssetId;
  let retiredAssetId;

  let mntTicketId;
  let criticalTicketId;
  let pmScheduleId;

  beforeAll(async () => {
    process.env.ALLOW_IN_MEMORY_DB = 'true';
    process.env.MONGODB_URI = '';
    await setup();
    await seedDatabase();

    adminToken = await loginAs('admin@grandregal.com', 'HotelPassword123!');
    hkToken = await loginAs('cleaning@grandregal.com', 'StaffPassword123!');
    techToken = await loginAs('tech@grandregal.com', 'StaffPassword123!');
    receptionToken = await loginAs('reception@grandregal.com', 'StaffPassword123!');
    chefToken = await loginAs('chef@grandregal.com', 'StaffPassword123!');

    hotel = await Hotel.findOne({ slug: 'grand-regal' });
    rooms = await Room.find({ hotelId: hotel._id, isActive: true }).sort({ roomNumber: 1 });
    roomTypes = await RoomType.find({ hotelId: hotel._id });
    techUser = await User.findOne({ email: 'tech@grandregal.com' });

    // Create an inactive technician for MNT-N03
    inactiveTechUser = await User.create({
      hotelId: hotel._id,
      name: 'Inactive Tech',
      email: 'inactive.tech@grandregal.com',
      password: 'StaffPassword123!',
      role: ROLES.MAINTENANCE_STAFF,
      isActive: false
    });

    // Create a second isolated hotel, property, room, and admin for cross-hotel tests (INV-N12, AST-N13, MNT-N15, INT-N01..N03)
    otherHotel = await Hotel.create({
      name: 'Other Isolated Hotel',
      slug: 'other-isolated-hotel',
      email: 'info@otherisolated.com',
      phone: '+15559990000',
      address: '900 Other Ave',
      city: 'OtherCity',
      state: 'CA',
      postalCode: '90001',
      country: 'USA',
      status: 'active',
      registrationStatus: 'approved',
      subscriptionStatus: 'active'
    });
    const otherProp = await Property.create({
      hotelId: otherHotel._id,
      name: 'Other Main Building',
      code: 'OTH-MAIN',
      address: '900 Other Ave',
      city: 'OtherCity',
      state: 'CA',
      phone: '+15559990000',
      isDefault: true
    });
    const otherRt = await RoomType.create({
      hotelId: otherHotel._id,
      propertyId: otherProp._id,
      name: 'Other Standard',
      code: 'OTH-STD',
      basePrice: 100,
      maxOccupancy: 2
    });
    otherRoom = await Room.create({
      hotelId: otherHotel._id,
      propertyId: otherProp._id,
      roomNumber: '901',
      floor: '9',
      roomTypeId: otherRt._id,
      roomStatus: ROOM_STATUS.AVAILABLE,
      housekeepingStatus: HOUSEKEEPING_STATUS.CLEAN
    });
    const existingSub = await Subscription.findOne({ hotelId: hotel._id }).lean();
    await Subscription.create({
      hotelId: otherHotel._id,
      planId: existingSub.planId,
      status: 'active',
      billingCycle: 'monthly',
      amount: 149,
      startDate: new Date(),
      endDate: new Date(Date.now() + 30 * 86400000)
    });
    await User.create({
      hotelId: otherHotel._id,
      name: 'Other Hotel Admin',
      email: 'admin@otherisolated.com',
      password: 'HotelPassword123!',
      role: ROLES.HOTEL_ADMIN,
      isActive: true
    });
    otherHotelToken = await loginAs('admin@otherisolated.com', 'HotelPassword123!');
  }, 60000);

  afterAll(async () => {
    await teardown();
  });

  // =========================================================================
  // SECTION 2: ROOM-WISE INVENTORY – POSITIVE TEST CASES (INV-P01 .. INV-P20)
  // =========================================================================
  describe('Section 2: Room-Wise Inventory – Positive (INV-P01..P20)', () => {
    it('INV-P01: Create a new inventory category', async () => {
      const res = await request(app)
        .post('/api/v1/room-inventory/categories')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ name: 'Welcome Amenities', description: 'Complimentary arrival items' });
      expect(res.status).toBe(201);
      expect(res.body.data.name).toBe('Welcome Amenities');
      invCategoryId = res.body.data._id;
    });

    it('INV-P02, INV-P03, INV-P04: Add inventory items with unique codes, Pieces base unit, and package conversion (1 box = 12 bottles)', async () => {
      // INV-P02 + INV-P04
      const waterRes = await request(app)
        .post('/api/v1/room-inventory/items')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          itemName: 'Spring Water 500ml',
          categoryId: invCategoryId,
          baseUnit: 'Bottles',
          purchaseUnit: 'Boxes',
          unitConversion: 12,
          currentStock: 100,
          reorderLevel: 20,
          unitPurchasePrice: 1.5
        });
      expect(waterRes.status).toBe(201);
      expect(waterRes.body.data.itemCode).toMatch(/^RINV-/);
      waterItemId = waterRes.body.data._id;

      // Verify package conversion (2 boxes = 24 bottles -> stock becomes 124)
      const receiveRes = await request(app)
        .post(`/api/v1/room-inventory/items/${waterItemId}/receive-stock`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ quantity: 2, unitMode: 'purchase', reason: 'INV-P04 box conversion' });
      expect(receiveRes.status).toBe(200);
      expect(receiveRes.body.data.item.currentStock).toBe(124);

      // INV-P03: Configure base unit as Pieces
      const towelRes = await request(app)
        .post('/api/v1/room-inventory/items')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          itemName: 'Luxury Bath Towel',
          categoryId: invCategoryId,
          baseUnit: 'Pieces',
          purchaseUnit: 'Packs',
          unitConversion: 10,
          currentStock: 60,
          reorderLevel: 15,
          unitPurchasePrice: 8
        });
      expect(towelRes.status).toBe(201);
      expect(towelRes.body.data.baseUnit).toBe('Pieces');
      towelItemId = towelRes.body.data._id;

      // Additional toiletry item & spare part item
      const soapRes = await request(app)
        .post('/api/v1/room-inventory/items')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          itemName: 'Herbal Hand Soap',
          categoryId: invCategoryId,
          baseUnit: 'Pieces',
          currentStock: 10,
          reorderLevel: 8,
          unitPurchasePrice: 2
        });
      expect(soapRes.status).toBe(201);
      soapItemId = soapRes.body.data._id;

      const spareRes = await request(app)
        .post('/api/v1/room-inventory/items')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          itemName: 'AC Air Filter',
          categoryId: invCategoryId,
          baseUnit: 'Pieces',
          currentStock: 10,
          reorderLevel: 3,
          unitPurchasePrice: 15
        });
      expect(spareRes.status).toBe(201);
      sparePartItemId = spareRes.body.data._id;
    });

    it('INV-P05, INV-P06, INV-P07, INV-P08: Create Deluxe Room template with multiple items and assign to Room 101 & multiple rooms', async () => {
      const tplRes = await request(app)
        .post('/api/v1/room-inventory/templates')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          name: 'Deluxe Room Standard',
          roomTypeId: roomTypes[0]._id,
          items: [
            { itemId: waterItemId, standardQuantity: 4, isMandatory: true },
            { itemId: towelItemId, standardQuantity: 3, isMandatory: true },
            { itemId: soapItemId, standardQuantity: 2, isMandatory: true }
          ]
        });
      expect(tplRes.status).toBe(200);
      expect(tplRes.body.data.items.length).toBe(3);
      deluxeTemplateId = tplRes.body.data._id;

      // INV-P07: Assign template to Room 1 (rooms[0])
      const applyOne = await request(app)
        .post(`/api/v1/room-inventory/templates/${deluxeTemplateId}/apply`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ roomIds: [rooms[0]._id], overwrite: true });
      expect(applyOne.status).toBe(200);
      expect(applyOne.body.data.appliedRoomsCount).toBe(1);

      // INV-P08: Apply template to multiple rooms
      const applyMulti = await request(app)
        .post(`/api/v1/room-inventory/templates/${deluxeTemplateId}/apply`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ roomIds: [rooms[1]._id, rooms[2]._id], overwrite: true });
      expect(applyMulti.status).toBe(200);
      expect(applyMulti.body.data.appliedRoomsCount).toBe(2);

      // Verify DB persistence
      const r0Inv = await RoomInventory.find({ hotelId: hotel._id, roomId: rooms[0]._id });
      expect(r0Inv.length).toBe(3);
    });

    it('INV-P09, INV-P10, INV-P11, INV-P12, INV-P13, INV-P19, INV-P20: Override room qty, consume, replenish, damage, missing, adjustment & reorder alert', async () => {
      // INV-P09: Override quantity for an individual room (rooms[0] only)
      const overrideRes = await request(app)
        .post('/api/v1/room-inventory/transactions')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          roomId: rooms[0]._id,
          itemId: waterItemId,
          transactionType: 'adjustment',
          quantity: 6,
          standardQuantity: 6,
          reason: 'VIP guest extra water standard'
        });
      expect(overrideRes.status).toBe(200);
      expect(overrideRes.body.data.allocation.availableQuantity).toBe(6);

      // Confirm rooms[1] was NOT affected
      const r1Water = await RoomInventory.findOne({ hotelId: hotel._id, roomId: rooms[1]._id, itemId: waterItemId });
      expect(r1Water.availableQuantity).toBe(4);

      // INV-P11: Record consumption
      const consRes = await request(app)
        .post('/api/v1/room-inventory/transactions')
        .set('Authorization', `Bearer ${hkToken}`)
        .send({
          roomId: rooms[0]._id,
          itemId: waterItemId,
          transactionType: 'consumption',
          quantity: 2,
          reason: 'Guest consumed 2 bottles'
        });
      expect(consRes.status).toBe(200);
      expect(consRes.body.data.allocation.availableQuantity).toBe(4);
      expect(consRes.body.data.allocation.consumedQuantity).toBe(2);

      // INV-P10: Replenish consumed inventory
      const repRes = await request(app)
        .post('/api/v1/room-inventory/transactions')
        .set('Authorization', `Bearer ${hkToken}`)
        .send({
          roomId: rooms[0]._id,
          itemId: waterItemId,
          transactionType: 'stock_replenishment',
          quantity: 2,
          deductCentralStock: true,
          reason: 'Replenished water bottles'
        });
      expect(repRes.status).toBe(200);
      expect(repRes.body.data.allocation.availableQuantity).toBe(6);

      // INV-P12: Record damaged inventory
      const dmgRes = await request(app)
        .post('/api/v1/room-inventory/transactions')
        .set('Authorization', `Bearer ${hkToken}`)
        .send({
          roomId: rooms[0]._id,
          itemId: towelItemId,
          transactionType: 'damage',
          quantity: 1,
          reason: 'Stained towel'
        });
      expect(dmgRes.status).toBe(200);
      expect(dmgRes.body.data.allocation.damagedQuantity).toBe(1);

      // INV-P13: Record missing inventory
      const missRes = await request(app)
        .post('/api/v1/room-inventory/transactions')
        .set('Authorization', `Bearer ${hkToken}`)
        .send({
          roomId: rooms[0]._id,
          itemId: towelItemId,
          transactionType: 'missing',
          quantity: 1,
          reason: 'Missing after checkout'
        });
      expect(missRes.status).toBe(200);
      expect(missRes.body.data.allocation.missingQuantity).toBe(1);

      // INV-P19: Adjustment with reason
      const adjRes = await request(app)
        .post('/api/v1/room-inventory/transactions')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          roomId: rooms[0]._id,
          itemId: towelItemId,
          transactionType: 'adjustment',
          quantity: 3,
          reason: 'Audit physical count reconciliation'
        });
      expect(adjRes.status).toBe(200);
      expect(adjRes.body.data.allocation.availableQuantity).toBe(3);

      // INV-P20: Trigger reorder-level notification by replenishing soap from central stock (10 -> 7 <= reorderLevel 8)
      const soapRep = await request(app)
        .post('/api/v1/room-inventory/transactions')
        .set('Authorization', `Bearer ${hkToken}`)
        .send({
          roomId: rooms[0]._id,
          itemId: soapItemId,
          transactionType: 'stock_replenishment',
          quantity: 3,
          deductCentralStock: true,
          reason: 'Restock soap'
        });
      expect(soapRep.status).toBe(200);
      const lowStockNotif = await Notification.findOne({ hotelId: hotel._id, eventType: 'room_inventory_reorder_alert' });
      expect(lowStockNotif).toBeTruthy();
    });

    it('INV-P14, INV-P15, INV-P16, INV-P17, INV-P18: Transaction history, filter by floor/room, search by name, export report, deactivate item keeping history', async () => {
      // INV-P14: View transaction history
      const txRes = await request(app)
        .get('/api/v1/room-inventory/transactions')
        .set('Authorization', `Bearer ${adminToken}`);
      expect(txRes.status).toBe(200);
      expect(txRes.body.data.length).toBeGreaterThanOrEqual(5);

      // INV-P15: Filter inventory by floor and room
      const filterRes = await request(app)
        .get(`/api/v1/room-inventory/rooms?roomId=${rooms[0]._id}&floor=${encodeURIComponent(rooms[0].floor || '')}`)
        .set('Authorization', `Bearer ${adminToken}`);
      expect(filterRes.status).toBe(200);
      expect(filterRes.body.data.every((r) => String(r.roomId._id) === String(rooms[0]._id))).toBe(true);

      // INV-P16: Search inventory by item name
      const searchRes = await request(app)
        .get('/api/v1/room-inventory/items?search=Spring%20Water')
        .set('Authorization', `Bearer ${adminToken}`);
      expect(searchRes.status).toBe(200);
      expect(searchRes.body.data.some((i) => i.itemName.includes('Spring Water'))).toBe(true);

      // INV-P17: Export room-wise inventory CSV report
      const expRes = await request(app)
        .get('/api/v1/room-inventory/reports?type=room_summary&format=csv')
        .set('Authorization', `Bearer ${adminToken}`);
      expect(expRes.status).toBe(200);
      expect(expRes.headers['content-type']).toContain('text/csv');
      expect(expRes.text).toContain('Room');

      // INV-P18: Deactivate an inventory item without deleting history
      const deactRes = await request(app)
        .patch(`/api/v1/room-inventory/items/${soapItemId}`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ isActive: false });
      expect(deactRes.status).toBe(200);
      expect(deactRes.body.data.isActive).toBe(false);
      const soapHistory = await RoomInventoryTransaction.countDocuments({ hotelId: hotel._id, itemId: soapItemId });
      expect(soapHistory).toBeGreaterThan(0);
    });
  });

  // =========================================================================
  // SECTION 3: ROOM-WISE INVENTORY – NEGATIVE TEST CASES (INV-N01 .. INV-N15)
  // =========================================================================
  describe('Section 3: Room-Wise Inventory – Negative (INV-N01..N15)', () => {
    it('INV-N01..N05 & INV-N15: Missing name, duplicate item code, negative stock, zero/invalid conversion, alphabetic quantity', async () => {
      // INV-N01: Missing item name
      const n01 = await request(app)
        .post('/api/v1/room-inventory/items')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ categoryId: invCategoryId });
      expect(n01.status).toBe(400);

      // INV-N02: Duplicate item code
      const existingItem = await RoomInventoryItem.findById(waterItemId).lean();
      const n02 = await request(app)
        .post('/api/v1/room-inventory/items')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ itemName: 'Dup Code Water', itemCode: existingItem.itemCode, categoryId: invCategoryId });
      expect(n02.status).toBe(409);

      // INV-N03: Negative purchase quantity / stock
      const n03 = await request(app)
        .post(`/api/v1/room-inventory/items/${waterItemId}/receive-stock`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ quantity: -5 });
      expect(n03.status).toBe(400);

      // INV-N04: Zero package conversion
      const n04 = await request(app)
        .post('/api/v1/room-inventory/items')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ itemName: 'Zero Conv Item', categoryId: invCategoryId, unitConversion: 0 });
      expect(n04.status).toBe(400);

      // INV-N05: Invalid unit conversion (negative / non-numeric)
      const n05 = await request(app)
        .post('/api/v1/room-inventory/items')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ itemName: 'Invalid Conv Item', categoryId: invCategoryId, unitConversion: 'abc' });
      expect(n05.status).toBe(400);

      // INV-N15: Alphabetic characters in quantity fields
      const n15 = await request(app)
        .post('/api/v1/room-inventory/transactions')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ roomId: rooms[0]._id, itemId: waterItemId, transactionType: 'consumption', quantity: 'ten' });
      expect(n15.status).toBe(400);
    });

    it('INV-N06..N14: Nonexistent room, missing item, over-consumption, negative consumption, missing reason, inactive replenish, cross-hotel template, duplicate idempotency, delete with history', async () => {
      const fakeId = new mongoose.Types.ObjectId();

      // INV-N06: Nonexistent room
      const n06 = await request(app)
        .post('/api/v1/room-inventory/transactions')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ roomId: fakeId, itemId: waterItemId, transactionType: 'initial_allocation', quantity: 2 });
      expect(n06.status).toBe(404);

      // INV-N07: Missing item
      const n07 = await request(app)
        .post('/api/v1/room-inventory/transactions')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ roomId: rooms[0]._id, transactionType: 'initial_allocation', quantity: 2 });
      expect(n07.status).toBe(400);

      // INV-N08: Consume more than available
      const n08 = await request(app)
        .post('/api/v1/room-inventory/transactions')
        .set('Authorization', `Bearer ${hkToken}`)
        .send({ roomId: rooms[0]._id, itemId: waterItemId, transactionType: 'consumption', quantity: 999 });
      expect(n08.status).toBe(400);

      // INV-N09: Negative consumption quantity
      const n09 = await request(app)
        .post('/api/v1/room-inventory/transactions')
        .set('Authorization', `Bearer ${hkToken}`)
        .send({ roomId: rooms[0]._id, itemId: waterItemId, transactionType: 'consumption', quantity: -2 });
      expect(n09.status).toBe(400);

      // INV-N10: Adjustment without reason
      const n10 = await request(app)
        .post('/api/v1/room-inventory/transactions')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ roomId: rooms[0]._id, itemId: waterItemId, transactionType: 'adjustment', quantity: 4, reason: '' });
      expect(n10.status).toBe(400);

      // INV-N11: Replenish an inactive inventory item (soapItemId was deactivated in INV-P18)
      const n11 = await request(app)
        .post('/api/v1/room-inventory/transactions')
        .set('Authorization', `Bearer ${hkToken}`)
        .send({ roomId: rooms[0]._id, itemId: soapItemId, transactionType: 'stock_replenishment', quantity: 2 });
      expect(n11.status).toBe(409);

      // INV-N12: Apply a template to an unauthorized hotel (otherHotelToken trying to apply grandregal template)
      const n12 = await request(app)
        .post(`/api/v1/room-inventory/templates/${deluxeTemplateId}/apply`)
        .set('Authorization', `Bearer ${otherHotelToken}`)
        .send({ roomIds: [otherRoom._id], overwrite: true });
      expect(n12.status).toBe(404);

      // INV-N13: Submit duplicate inventory transaction with same idempotencyKey
      const idemKey = 'inv-idem-test-001';
      const firstTx = await request(app)
        .post('/api/v1/room-inventory/transactions')
        .set('Authorization', `Bearer ${hkToken}`)
        .send({
          roomId: rooms[0]._id,
          itemId: waterItemId,
          transactionType: 'consumption',
          quantity: 1,
          idempotencyKey: idemKey,
          reason: 'Idempotent consumption'
        });
      expect(firstTx.status).toBe(200);
      const dupTx = await request(app)
        .post('/api/v1/room-inventory/transactions')
        .set('Authorization', `Bearer ${hkToken}`)
        .send({
          roomId: rooms[0]._id,
          itemId: waterItemId,
          transactionType: 'consumption',
          quantity: 1,
          idempotencyKey: idemKey,
          reason: 'Idempotent consumption retry'
        });
      expect(dupTx.status).toBe(409);

      // INV-N14: Delete item that has historical transactions -> deactivates only & preserves history
      const beforeTxCount = await RoomInventoryTransaction.countDocuments({ hotelId: hotel._id, itemId: soapItemId });
      const n14 = await request(app)
        .delete(`/api/v1/room-inventory/items/${soapItemId}`)
        .set('Authorization', `Bearer ${adminToken}`);
      expect(n14.status).toBe(200);
      expect(n14.body.deactivatedOnly).toBe(true);
      const afterTxCount = await RoomInventoryTransaction.countDocuments({ hotelId: hotel._id, itemId: soapItemId });
      expect(afterTxCount).toBe(beforeTxCount);
    });
  });

  // =========================================================================
  // SECTION 4: ASSET MANAGEMENT – POSITIVE TEST CASES (AST-P01 .. AST-P18)
  // =========================================================================
  describe('Section 4: Asset Management – Positive (AST-P01..P18)', () => {
    it('AST-P01..P08: Create category, register TV & AC with auto ID, serial/model, purchase & warranty info, assign to room & multiple assets', async () => {
      // AST-P01
      const catRes = await request(app)
        .post('/api/v1/assets/categories')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ name: 'In-Room Electronics', description: 'TVs and AC units' });
      expect(catRes.status).toBe(201);
      assetCategoryId = catRes.body.data._id;

      // AST-P02, AST-P03, AST-P04, AST-P05, AST-P06
      const tvRes = await request(app)
        .post('/api/v1/assets')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          name: 'Sony Bravia 55" Smart TV',
          categoryId: assetCategoryId,
          brand: 'Sony',
          modelNumber: 'XR-55A80L',
          serialNumber: 'SN-TV-998877',
          purchaseDate: '2026-01-15',
          purchaseCost: 1100,
          supplier: 'Sony Hospitality',
          warrantyStartDate: '2026-01-15',
          warrantyExpiryDate: '2026-12-20',
          currentCondition: 'excellent'
        });
      expect(tvRes.status).toBe(201);
      expect(tvRes.body.data.assetCode).toMatch(/^AST-/);
      expect(tvRes.body.data.serialNumber).toBe('SN-TV-998877');
      expect(tvRes.body.data.purchaseCost).toBe(1100);
      tvAssetId = tvRes.body.data._id;

      // AST-P07: Assign TV to rooms[0]
      const assignTv = await request(app)
        .post(`/api/v1/assets/${tvAssetId}/assign`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ roomId: rooms[0]._id, reason: 'Initial room installation' });
      expect(assignTv.status).toBe(200);

      // AST-P08: Register & assign AC to the SAME room (multiple assets in one room)
      const acRes = await request(app)
        .post('/api/v1/assets')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          name: 'Daikin Split AC 1.5T',
          categoryId: assetCategoryId,
          brand: 'Daikin',
          modelNumber: 'FTKM50',
          serialNumber: 'SN-AC-554433',
          purchaseDate: '2026-01-10',
          purchaseCost: 750,
          warrantyStartDate: '2026-01-10',
          warrantyExpiryDate: '2028-01-10',
          assignedRoomId: rooms[0]._id
        });
      expect(acRes.status).toBe(201);
      acAssetId = acRes.body.data._id;

      const roomAssets = await request(app)
        .get(`/api/v1/assets?roomId=${rooms[0]._id}`)
        .set('Authorization', `Bearer ${adminToken}`);
      expect(roomAssets.status).toBe(200);
      expect(roomAssets.body.data.length).toBeGreaterThanOrEqual(2);
    });

    it('AST-P09..P17: Transfer TV, update condition to Damaged, view history, upload image, search serial, filter category, retire asset, warranty & room reports', async () => {
      // AST-P09: Transfer TV from rooms[0] to rooms[1]
      const xferRes = await request(app)
        .post(`/api/v1/assets/${tvAssetId}/transfer`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ targetRoomId: rooms[1]._id, reason: 'Suite upgrade swap' });
      expect(xferRes.status).toBe(200);

      // AST-P10: Update asset condition to Damaged
      const condRes = await request(app)
        .patch(`/api/v1/assets/${tvAssetId}`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ currentCondition: 'damaged', conditionNotes: 'Screen bezel cracked' });
      expect(condRes.status).toBe(200);
      expect(condRes.body.data.currentCondition).toBe('damaged');

      // AST-P12: Upload asset image
      const imgRes = await request(app)
        .patch(`/api/v1/assets/${tvAssetId}`)
        .set('Authorization', `Bearer ${adminToken}`)
        .attach('attachments', Buffer.from('fake-png-content'), { filename: 'tv-photo.png', contentType: 'image/png' });
      expect(imgRes.status).toBe(200);
      expect(imgRes.body.data.attachments.length).toBeGreaterThanOrEqual(1);

      // AST-P11: View asset history
      const detailRes = await request(app)
        .get(`/api/v1/assets/${tvAssetId}`)
        .set('Authorization', `Bearer ${adminToken}`);
      expect(detailRes.status).toBe(200);
      expect(detailRes.body.data.history.length).toBeGreaterThanOrEqual(3);

      // AST-P13: Search asset by serial number
      const searchRes = await request(app)
        .get('/api/v1/assets?search=SN-TV-998877')
        .set('Authorization', `Bearer ${adminToken}`);
      expect(searchRes.status).toBe(200);
      expect(searchRes.body.data.length).toBe(1);

      // AST-P14: Filter assets by category
      const catFilter = await request(app)
        .get(`/api/v1/assets?categoryId=${assetCategoryId}`)
        .set('Authorization', `Bearer ${adminToken}`);
      expect(catFilter.status).toBe(200);
      expect(catFilter.body.data.length).toBeGreaterThanOrEqual(2);

      // AST-P15: Retire an asset (create a disposable/retirable asset so TV & AC stay usable)
      const retCreate = await request(app)
        .post('/api/v1/assets')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ name: 'Old Kettle', categoryId: assetCategoryId, serialNumber: 'SN-KET-001', purchaseCost: 40 });
      retiredAssetId = retCreate.body.data._id;
      const retRes = await request(app)
        .patch(`/api/v1/assets/${retiredAssetId}`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ status: 'retired', disposalReason: 'End of life' });
      expect(retRes.status).toBe(200);
      expect(retRes.body.data.status).toBe('retired');

      const dispCreate = await request(app)
        .post('/api/v1/assets')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ name: 'Broken Lamp', categoryId: assetCategoryId, serialNumber: 'SN-LMP-001', purchaseCost: 30, status: 'disposed' });
      disposedAssetId = dispCreate.body.data._id;

      // AST-P16: View warranty expiry report
      const warRep = await request(app)
        .get('/api/v1/assets/reports?type=warranty_expiry')
        .set('Authorization', `Bearer ${adminToken}`);
      expect(warRep.status).toBe(200);
      expect(Array.isArray(warRep.body.data.rows)).toBe(true);

      // AST-P17: View room-wise asset report
      const roomRep = await request(app)
        .get('/api/v1/assets/reports?type=room_wise')
        .set('Authorization', `Bearer ${adminToken}`);
      expect(roomRep.status).toBe(200);
      expect(roomRep.body.data.rows.length).toBeGreaterThanOrEqual(2);
    });
  });

  // =========================================================================
  // SECTION 5: ASSET MANAGEMENT – NEGATIVE TEST CASES (AST-N01 .. AST-N15)
  // =========================================================================
  describe('Section 5: Asset Management – Negative (AST-N01..N15)', () => {
    it('AST-N01..N06, AST-N14: Validation errors (missing name, dup Asset ID, dup serial, negative cost, warranty < purchase, nonexistent room, missing category)', async () => {
      const fakeId = new mongoose.Types.ObjectId();
      const existingTv = await Asset.findById(tvAssetId).lean();

      // AST-N01: Missing asset name
      const n01 = await request(app)
        .post('/api/v1/assets')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ categoryId: assetCategoryId });
      expect(n01.status).toBe(400);

      // AST-N02: Duplicate Asset ID
      const n02 = await request(app)
        .post('/api/v1/assets')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ name: 'Dup ID Asset', assetCode: existingTv.assetCode, categoryId: assetCategoryId });
      expect(n02.status).toBe(409);

      // AST-N03: Duplicate serial number
      const n03 = await request(app)
        .post('/api/v1/assets')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ name: 'Dup Serial Asset', serialNumber: 'SN-TV-998877', categoryId: assetCategoryId });
      expect(n03.status).toBe(409);

      // AST-N04: Negative purchase cost
      const n04 = await request(app)
        .post('/api/v1/assets')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ name: 'Neg Cost Asset', categoryId: assetCategoryId, purchaseCost: -500 });
      expect(n04.status).toBe(400);

      // AST-N05: Warranty expiry before purchase date
      const n05 = await request(app)
        .post('/api/v1/assets')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          name: 'Bad Warranty Asset',
          categoryId: assetCategoryId,
          purchaseDate: '2026-06-01',
          warrantyExpiryDate: '2025-06-01'
        });
      expect(n05.status).toBe(400);

      // AST-N06: Assign asset to nonexistent room
      const n06 = await request(app)
        .post(`/api/v1/assets/${tvAssetId}/assign`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ roomId: fakeId });
      expect(n06.status).toBe(404);

      // AST-N14: Missing category
      const n14 = await request(app)
        .post('/api/v1/assets')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ name: 'No Category Asset' });
      expect(n14.status).toBe(400);
    });

    it('AST-N07..N13, AST-N15: Double room assign, transfer disposed, unauthorized reactivate retired, delete with history, bad file format, oversized file, cross-hotel assign, unauthorized modify', async () => {
      // AST-N07: Assign same asset to two active rooms (TV is already in rooms[1])
      const n07 = await request(app)
        .post(`/api/v1/assets/${tvAssetId}/assign`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ roomId: rooms[2]._id });
      expect(n07.status).toBe(409);

      // AST-N08: Transfer an already disposed asset
      const n08 = await request(app)
        .post(`/api/v1/assets/${disposedAssetId}/transfer`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ targetRoomId: rooms[2]._id });
      expect(n08.status).toBe(409);

      // AST-N09: Update a retired asset as Active without admin authorization (maintenance staff tries)
      const n09 = await request(app)
        .patch(`/api/v1/assets/${retiredAssetId}`)
        .set('Authorization', `Bearer ${techToken}`)
        .send({ status: 'active' });
      expect(n09.status).toBe(403);

      // AST-N10: Delete asset with history -> blocked (409) and history preserved
      const histBefore = await AssetHistory.countDocuments({ hotelId: hotel._id, assetId: tvAssetId });
      const n10 = await request(app)
        .delete(`/api/v1/assets/${tvAssetId}`)
        .set('Authorization', `Bearer ${adminToken}`);
      expect(n10.status).toBe(409);
      const histAfter = await AssetHistory.countDocuments({ hotelId: hotel._id, assetId: tvAssetId });
      expect(histAfter).toBe(histBefore);

      // AST-N11: Upload unsupported file format (.exe)
      const n11 = await request(app)
        .patch(`/api/v1/assets/${tvAssetId}`)
        .set('Authorization', `Bearer ${adminToken}`)
        .attach('attachments', Buffer.from('MZ-binary'), { filename: 'malware.exe', contentType: 'application/x-msdownload' });
      expect(n11.status).toBe(400);

      // AST-N12: Upload file exceeding 10MB limit
      const bigBuf = Buffer.alloc(11 * 1024 * 1024, 0x61);
      const n12 = await request(app)
        .patch(`/api/v1/assets/${tvAssetId}`)
        .set('Authorization', `Bearer ${adminToken}`)
        .attach('attachments', bigBuf, { filename: 'huge.png', contentType: 'image/png' });
      expect(n12.status).toBe(400);

      // AST-N13: Assign asset to another hotel's room
      const n13 = await request(app)
        .post(`/api/v1/assets/${tvAssetId}/transfer`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ targetRoomId: otherRoom._id });
      expect(n13.status).toBe(404);

      // AST-N15: Modify asset assignment without permission (housekeeping staff tries)
      const n15 = await request(app)
        .post(`/api/v1/assets/${tvAssetId}/transfer`)
        .set('Authorization', `Bearer ${hkToken}`)
        .send({ targetRoomId: rooms[2]._id });
      expect(n15.status).toBe(403);
    });
  });

  // =========================================================================
  // SECTION 6: MAINTENANCE MANAGEMENT – POSITIVE (MNT-P01 .. MNT-P20) + AST-P18
  // =========================================================================
  describe('Section 6: Maintenance Management – Positive (MNT-P01..P20 & AST-P18)', () => {
    it('MNT-P01..P15, MNT-P18..P20 & AST-P18: Full ticket lifecycle, work log, images, spare parts, labour, verification reject/approve, close & reports', async () => {
      // MNT-P01 + MNT-P03: Room-level plumbing request without asset ID
      const p03 = await request(app)
        .post('/api/v1/maintenance')
        .set('Authorization', `Bearer ${hkToken}`)
        .send({
          roomId: rooms[1]._id,
          category: 'plumbing',
          issueTitle: 'Sink pipe dripping',
          issueDescription: 'Slow leak under bathroom sink',
          priority: 'medium'
        });
      expect(p03.status).toBe(201);
      expect(p03.body.data.assetId).toBeNull();

      // MNT-P02 + MNT-P04 + MNT-P05 + MNT-P06: AC maintenance ticket with Critical priority & assigned technician
      const p02 = await request(app)
        .post('/api/v1/maintenance')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          roomId: rooms[0]._id,
          assetId: acAssetId,
          category: 'air_conditioning',
          issueTitle: 'AC not cooling',
          issueDescription: 'Compressor tripping on Room 101 AC',
          priority: 'critical',
          assignedTechnician: techUser._id,
          takesRoomOutOfService: true
        });
      expect(p02.status).toBe(201);
      expect(p02.body.data.priority).toBe('critical');
      expect(p02.body.data.status).toBe('assigned');
      mntTicketId = p02.body.data._id;

      // Section 11: Transferring an asset while a maintenance ticket is still open -> blocked (409)
      const xferUnderMaint = await request(app)
        .post(`/api/v1/assets/${acAssetId}/transfer`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ targetRoomId: rooms[2]._id });
      expect(xferUnderMaint.status).toBe(409);

      // Technician accepts assignment before starting work
      const accRes = await request(app)
        .post(`/api/v1/maintenance/${mntTicketId}/accept`)
        .set('Authorization', `Bearer ${techToken}`);
      expect(accRes.status).toBe(200);

      // MNT-P07: Change status to In Progress
      const p07 = await request(app)
        .put(`/api/v1/maintenance/${mntTicketId}`)
        .set('Authorization', `Bearer ${techToken}`)
        .send({ status: 'in_progress' });
      expect(p07.status).toBe(200);
      expect(p07.body.data.status).toBe('in_progress');

      // MNT-P08: Change status to Waiting for Parts
      const p08 = await request(app)
        .put(`/api/v1/maintenance/${mntTicketId}`)
        .set('Authorization', `Bearer ${techToken}`)
        .send({ status: 'waiting_for_parts' });
      expect(p08.status).toBe(200);
      expect(p08.body.data.status).toBe('waiting_for_parts');

      // MNT-P09 + MNT-P10 + MNT-P14: Add technician work log with before & after repair images and submit for verification
      const p09 = await request(app)
        .post(`/api/v1/maintenance/${mntTicketId}/work-logs`)
        .set('Authorization', `Bearer ${techToken}`)
        .field('diagnosis', 'Clogged AC filter and faulty capacitor')
        .field('workPerformed', 'Replaced filter and capacitor')
        .field('labourCharges', '45')
        .field('timeSpentMinutes', '60')
        .field('completionNotes', 'Cooling restored to 18C')
        .field('submitForVerification', 'true')
        .attach('beforeImages', Buffer.from('before-img'), { filename: 'before.jpg', contentType: 'image/jpeg' })
        .attach('afterImages', Buffer.from('after-img'), { filename: 'after.jpg', contentType: 'image/jpeg' });
      expect(p09.status).toBe(201);
      expect(p09.body.data.log.beforeImages.length).toBe(1);
      expect(p09.body.data.log.afterImages.length).toBe(1);
      expect(p09.body.data.ticket.status).toBe('pending_verification');

      // MNT-P11 + MNT-P12: Record spare parts used (deducting inventory) + labour charges
      const p11 = await request(app)
        .post(`/api/v1/maintenance/${mntTicketId}/expenses`)
        .set('Authorization', `Bearer ${techToken}`)
        .send({
          inventoryItemId: sparePartItemId,
          quantity: 2,
          unitPrice: 15,
          labourCharges: 45,
          otherCharges: 10,
          vendorName: 'HVAC Parts Co'
        });
      expect(p11.status).toBe(201);
      expect(p11.body.data.totalExpense).toBe(85);
      const updatedSpare = await RoomInventoryItem.findById(sparePartItemId);
      expect(updatedSpare.currentStock).toBe(8);

      // MNT-P15: Supervisor rejects verification -> ticket reopened to in_progress
      const p15 = await request(app)
        .post(`/api/v1/maintenance/${mntTicketId}/verify`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ approved: false, verificationNotes: 'Check airflow vents again' });
      expect(p15.status).toBe(200);
      expect(p15.body.data.status).toBe('in_progress');

      // Resubmit for verification & approve (MNT-P13 + MNT-P14)
      await request(app)
        .put(`/api/v1/maintenance/${mntTicketId}`)
        .set('Authorization', `Bearer ${techToken}`)
        .send({ status: 'pending_verification', resolutionNotes: 'Airflow verified' });

      const p13 = await request(app)
        .post(`/api/v1/maintenance/${mntTicketId}/verify`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ approved: true, verificationNotes: 'Verified cool air output' });
      expect(p13.status).toBe(200);
      expect(p13.body.data.status).toBe('completed');

      // AST-P18: View asset maintenance history
      const acDetail = await request(app)
        .get(`/api/v1/assets/${acAssetId}`)
        .set('Authorization', `Bearer ${adminToken}`);
      expect(acDetail.status).toBe(200);
      expect(acDetail.body.data.tickets.length).toBeGreaterThanOrEqual(1);

      // MNT-P20: Close a resolved maintenance ticket (create & close plumbing ticket after logging repair notes)
      const plumbingId = p03.body.data._id;
      const closeRes = await request(app)
        .put(`/api/v1/maintenance/${plumbingId}`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ status: 'closed', resolutionNotes: 'Tightened trap nut' });
      expect(closeRes.status).toBe(200);
      expect(closeRes.body.data.status).toBe('closed');
      const logsCount = await MaintenanceLog.countDocuments({ hotelId: hotel._id, ticketId: plumbingId });
      expect(logsCount).toBeGreaterThanOrEqual(2);

      // MNT-P18: Technician-wise maintenance report
      const techRep = await request(app)
        .get('/api/v1/maintenance/reports?type=technician_performance')
        .set('Authorization', `Bearer ${adminToken}`);
      expect(techRep.status).toBe(200);
      expect(techRep.body.data.rows.length).toBeGreaterThanOrEqual(1);

      // MNT-P19: View maintenance expenses report
      const expRep = await request(app)
        .get('/api/v1/maintenance/reports?type=expenditure')
        .set('Authorization', `Bearer ${adminToken}`);
      expect(expRep.status).toBe(200);
      expect(expRep.body.data.rows.length).toBeGreaterThanOrEqual(1);
    });

    it('MNT-P16, MNT-P17: Schedule preventive maintenance and trigger maintenance reminders', async () => {
      const soonDate = new Date(Date.now() + 2 * 24 * 60 * 60 * 1000).toISOString();
      const pmRes = await request(app)
        .post('/api/v1/maintenance/preventive')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          title: 'Quarterly AC Coil Cleaning',
          category: 'air_conditioning',
          assetId: acAssetId,
          roomId: rooms[0]._id,
          frequencyDays: 90,
          reminderDaysBefore: 5,
          nextDueDate: soonDate,
          assignedTechnician: techUser._id,
          priority: 'medium'
        });
      expect(pmRes.status).toBe(201);
      pmScheduleId = pmRes.body.data._id;

      const remRes = await request(app)
        .post('/api/v1/maintenance/preventive/send-reminders')
        .set('Authorization', `Bearer ${adminToken}`);
      expect(remRes.status).toBe(200);
      expect(remRes.body.data.remindersSent).toBeGreaterThanOrEqual(1);
    });
  });

  // =========================================================================
  // SECTION 7: MAINTENANCE MANAGEMENT – NEGATIVE (MNT-N01 .. MNT-N15)
  // =========================================================================
  describe('Section 7: Maintenance Management – Negative (MNT-N01..N15)', () => {
    it('MNT-N01..N05, MNT-N09: Missing description, missing mandatory room, inactive/nonexistent tech, invalid priority, duplicate idempotency', async () => {
      const fakeId = new mongoose.Types.ObjectId();

      // MNT-N01: Missing issue description
      const n01 = await request(app)
        .post('/api/v1/maintenance')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ roomId: rooms[0]._id });
      expect(n01.status).toBe(400);

      // MNT-N02: Missing room when room is mandatory (takesRoomOutOfService / requiresRoom)
      const n02 = await request(app)
        .post('/api/v1/maintenance')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ issueDescription: 'Flooded bathroom', requiresRoom: true });
      expect(n02.status).toBe(400);

      // MNT-N03: Assign to inactive technician
      const n03 = await request(app)
        .post('/api/v1/maintenance')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ roomId: rooms[0]._id, issueDescription: 'Bulb out', assignedTechnician: inactiveTechUser._id });
      expect(n03.status).toBe(400);

      // MNT-N04: Assign to nonexistent technician
      const n04 = await request(app)
        .post('/api/v1/maintenance')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ roomId: rooms[0]._id, issueDescription: 'Bulb out', assignedTechnician: fakeId });
      expect(n04.status).toBe(400);

      // MNT-N05: Invalid maintenance priority
      const n05 = await request(app)
        .post('/api/v1/maintenance')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ roomId: rooms[0]._id, issueDescription: 'Bulb out', priority: 'super_ultra_urgent' });
      expect(n05.status).toBe(400);

      // MNT-N09: Duplicate maintenance ticket submission with same idempotencyKey
      const key = 'mnt-idem-001';
      const first = await request(app)
        .post('/api/v1/maintenance')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ roomId: rooms[2]._id, issueDescription: 'Door hinge squeaking', idempotencyKey: key, assignedTechnician: techUser._id });
      expect(first.status).toBe(201);
      const second = await request(app)
        .post('/api/v1/maintenance')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ roomId: rooms[2]._id, issueDescription: 'Door hinge squeaking', idempotencyKey: key, assignedTechnician: techUser._id });
      expect(second.status).toBe(409);

      // Keep criticalTicketId for MNT-N06..N15
      const crit = await request(app)
        .post('/api/v1/maintenance')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          roomId: rooms[2]._id,
          issueDescription: 'Main breaker sparking',
          priority: 'critical',
          takesRoomOutOfService: true,
          assignedTechnician: techUser._id
        });
      expect(crit.status).toBe(201);
      criticalTicketId = crit.body.data._id;
    });

    it('MNT-N06..N08, MNT-N10..N15: Complete without repair details, negative spare/labour, modify completed, delete blocked, excess spare part, close unverified critical, completionDate < createdAt, cross-hotel access', async () => {
      // MNT-N06: Complete ticket without required repair details
      const n06 = await request(app)
        .put(`/api/v1/maintenance/${criticalTicketId}`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ status: 'completed' });
      expect(n06.status).toBe(400);

      // MNT-N07: Negative spare-part quantity
      const n07 = await request(app)
        .post(`/api/v1/maintenance/${criticalTicketId}/work-logs`)
        .set('Authorization', `Bearer ${techToken}`)
        .send({ workPerformed: 'Test', sparePartsUsed: [{ name: 'Fuse', quantity: -2 }] });
      expect(n07.status).toBe(400);

      // MNT-N08: Negative labour charges
      const n08 = await request(app)
        .post(`/api/v1/maintenance/${criticalTicketId}/work-logs`)
        .set('Authorization', `Bearer ${techToken}`)
        .send({ workPerformed: 'Test', labourCharges: -50 });
      expect(n08.status).toBe(400);

      // MNT-N10: Modify completed ticket without reopening
      const n10 = await request(app)
        .put(`/api/v1/maintenance/${mntTicketId}`)
        .set('Authorization', `Bearer ${techToken}`)
        .send({ status: 'in_progress' });
      expect(n10.status).toBe(409);

      // MNT-N11: Delete maintenance history -> blocked (403)
      const n11 = await request(app)
        .delete(`/api/v1/maintenance/${mntTicketId}`)
        .set('Authorization', `Bearer ${adminToken}`);
      expect(n11.status).toBe(403);

      // MNT-N12: Use spare parts exceeding available stock
      const n12 = await request(app)
        .post(`/api/v1/maintenance/${criticalTicketId}/expenses`)
        .set('Authorization', `Bearer ${techToken}`)
        .send({ inventoryItemId: sparePartItemId, quantity: 999 });
      expect(n12.status).toBe(400);

      // MNT-N13: Close critical/out-of-service ticket without verification
      const n13 = await request(app)
        .put(`/api/v1/maintenance/${criticalTicketId}`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ status: 'closed', resolutionNotes: 'Trying to skip verification' });
      expect(n13.status).toBe(409);

      // MNT-N14: Enter completion date before reported/created date
      const n14 = await request(app)
        .post(`/api/v1/maintenance/${criticalTicketId}/work-logs`)
        .set('Authorization', `Bearer ${techToken}`)
        .send({ workPerformed: 'Backdated', completionDate: '2020-01-01T00:00:00.000Z' });
      expect(n14.status).toBe(400);

      // MNT-N15: Access another hotel's maintenance ticket
      const n15 = await request(app)
        .get(`/api/v1/maintenance/${mntTicketId}`)
        .set('Authorization', `Bearer ${otherHotelToken}`);
      expect(n15.status).toBe(404);
    });
  });

  // =========================================================================
  // SECTION 8: HOUSEKEEPING INTEGRATION (HK-P01..P07, HK-N01..N06)
  // =========================================================================
  describe('Section 8: Housekeeping Integration (HK-P01..P07 & HK-N01..N06)', () => {
    let hkTask1;
    let hkTaskCritRoom;
    let inspectionId;

    beforeAll(async () => {
      const hkUser = await User.findOne({ email: 'cleaning@grandregal.com' });
      // Ensure rooms[1] is dirty & has clean water stock
      await Room.updateOne({ _id: rooms[1]._id }, { $set: { roomStatus: ROOM_STATUS.DIRTY, housekeepingStatus: HOUSEKEEPING_STATUS.DIRTY } });
      hkTask1 = await HousekeepingTask.create({
        hotelId: hotel._id,
        propertyId: rooms[1].propertyId,
        roomId: rooms[1]._id,
        roomNumber: rooms[1].roomNumber,
        taskType: 'checkout_cleaning',
        status: HOUSEKEEPING_STATUS.DIRTY,
        assignedTo: hkUser._id
      });

      // Task on rooms[2], which currently has an open CRITICAL maintenance ticket (criticalTicketId)
      hkTaskCritRoom = await HousekeepingTask.create({
        hotelId: hotel._id,
        propertyId: rooms[2].propertyId,
        roomId: rooms[2]._id,
        roomNumber: rooms[2].roomNumber,
        taskType: 'checkout_cleaning',
        status: HOUSEKEEPING_STATUS.DIRTY,
        assignedTo: hkUser._id
      });
    });

    it('HK-N01, HK-N02, HK-N03, HK-N06: Missing checks blocked, excess consumption blocked, unauthorized staff denied, nonexistent room fails', async () => {
      const fakeId = new mongoose.Types.ObjectId();

      // HK-N03: Unauthorized staff (chef) attempts inspection
      const n03 = await request(app)
        .post('/api/v1/housekeeping/inspections')
        .set('Authorization', `Bearer ${chefToken}`)
        .send({ roomId: rooms[1]._id, housekeepingTaskId: hkTask1._id, inventoryChecks: [] });
      expect(n03.status).toBe(403);

      // HK-N01: Housekeeping submits inspection without required checks
      const n01 = await request(app)
        .post('/api/v1/housekeeping/inspections')
        .set('Authorization', `Bearer ${hkToken}`)
        .send({ roomId: rooms[1]._id, housekeepingTaskId: hkTask1._id, inventoryChecks: [], assetChecks: [] });
      expect(n01.status).toBe(400);

      // HK-N02: Housekeeping records consumption exceeding stock
      const n02 = await request(app)
        .post('/api/v1/housekeeping/inspections')
        .set('Authorization', `Bearer ${hkToken}`)
        .send({
          roomId: rooms[1]._id,
          housekeepingTaskId: hkTask1._id,
          checklist: { toiletriesVerified: true, linenVerified: true, waterBottlesVerified: true },
          inventoryChecks: [{ itemId: waterItemId, consumedQuantity: 500 }]
        });
      expect(n02.status).toBe(400);

      // HK-N06: Inspection references nonexistent room
      const n06 = await request(app)
        .post('/api/v1/housekeeping/inspections')
        .set('Authorization', `Bearer ${hkToken}`)
        .send({
          roomId: fakeId,
          checklist: { toiletriesVerified: true, linenVerified: true, waterBottlesVerified: true },
          inventoryChecks: [{ itemId: waterItemId, consumedQuantity: 1 }]
        });
      expect(n06.status).toBe(404);
    });

    it('HK-P01..P07 & HK-N04: Load inspection context, check inventory, deduct water, report damaged TV, replenish, prevent duplicate submit, supervisor approves -> room becomes available', async () => {
      // HK-P01: Load inspection context
      const ctx = await request(app)
        .get(`/api/v1/housekeeping/tasks/${hkTask1._id}/inspection`)
        .set('Authorization', `Bearer ${hkToken}`);
      expect(ctx.status).toBe(200);
      expect(ctx.body.data.roomInventory.length).toBeGreaterThanOrEqual(2);
      expect(ctx.body.data.roomAssets.length).toBeGreaterThanOrEqual(1);

      // HK-P02, HK-P03, HK-P04, HK-P05: Submit inspection with water consumption, towel replenishment, and damaged TV ticket
      const sub = await request(app)
        .post('/api/v1/housekeeping/inspections')
        .set('Authorization', `Bearer ${hkToken}`)
        .send({
          roomId: rooms[1]._id,
          housekeepingTaskId: hkTask1._id,
          checklist: { toiletriesVerified: true, linenVerified: true, waterBottlesVerified: true },
          inventoryChecks: [
            { itemId: waterItemId, consumedQuantity: 1, replenishedQuantity: 0, notes: '1 bottle consumed' },
            { itemId: towelItemId, consumedQuantity: 0, replenishedQuantity: 1, notes: 'Added fresh towel' }
          ],
          assetChecks: [
            { assetId: tvAssetId, condition: 'damaged', issueReported: true, issueDescription: 'Remote missing and bezel chipped' }
          ],
          remarks: 'Checkout inspection complete'
        });
      expect(sub.status).toBe(201);
      expect(sub.body.data.createdTickets.length).toBe(1);
      inspectionId = sub.body.data.inspection._id;

      // HK-N04: Submitting the same inspection twice is prevented (409)
      const dupSub = await request(app)
        .post('/api/v1/housekeeping/inspections')
        .set('Authorization', `Bearer ${hkToken}`)
        .send({
          roomId: rooms[1]._id,
          housekeepingTaskId: hkTask1._id,
          checklist: { toiletriesVerified: true, linenVerified: true, waterBottlesVerified: true },
          inventoryChecks: [{ itemId: waterItemId, consumedQuantity: 1 }]
        });
      expect(dupSub.status).toBe(409);

      // HK-P06 + HK-P07: Supervisor approves room inspection -> room becomes available
      const ver = await request(app)
        .post(`/api/v1/housekeeping/inspections/${inspectionId}/verify`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ approved: true, verificationNotes: 'Looks great' });
      expect(ver.status).toBe(200);
      const updatedRoom = await Room.findById(rooms[1]._id);
      expect(updatedRoom.roomStatus).toBe(ROOM_STATUS.AVAILABLE);
    });

    it('HK-N05: Room remains unavailable when supervisor approves inspection while critical maintenance is unresolved', async () => {
      await Room.updateOne({ _id: rooms[2]._id }, { $set: { roomStatus: ROOM_STATUS.DIRTY, housekeepingStatus: HOUSEKEEPING_STATUS.DIRTY } });
      const subCrit = await request(app)
        .post('/api/v1/housekeeping/inspections')
        .set('Authorization', `Bearer ${hkToken}`)
        .send({
          roomId: rooms[2]._id,
          housekeepingTaskId: hkTaskCritRoom._id,
          checklist: { toiletriesVerified: true, linenVerified: true, waterBottlesVerified: true },
          inventoryChecks: [{ itemId: waterItemId, consumedQuantity: 0, replenishedQuantity: 1 }],
          remarks: 'Cleaned room despite electrical ticket'
        });
      expect(subCrit.status).toBe(201);

      const verCrit = await request(app)
        .post(`/api/v1/housekeeping/inspections/${subCrit.body.data.inspection._id}/verify`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ approved: true, verificationNotes: 'Cleaning OK' });
      expect(verCrit.status).toBe(200);

      const critRoom = await Room.findById(rooms[2]._id);
      expect(critRoom.roomStatus).not.toBe(ROOM_STATUS.AVAILABLE);
    });
  });

  // =========================================================================
  // SECTION 9: PREVENTIVE MAINTENANCE (PM-P01..P05, PM-N01..N05)
  // =========================================================================
  describe('Section 9: Preventive Maintenance (PM-P01..P05 & PM-N01..N05)', () => {
    it('PM-P01..P05: Configure 90-day AC schedule, assign tech, generate task, complete with next due date, view overdue', async () => {
      // PM-P02: Generate upcoming maintenance task
      const genRes = await request(app)
        .post(`/api/v1/maintenance/preventive/${pmScheduleId}/generate-ticket`)
        .set('Authorization', `Bearer ${adminToken}`);
      expect(genRes.status).toBe(201);
      expect(genRes.body.data.ticketNumber).toMatch(/^PMN-/);

      // PM-N03: Duplicate task generation prevented (409)
      const dupGen = await request(app)
        .post(`/api/v1/maintenance/preventive/${pmScheduleId}/generate-ticket`)
        .set('Authorization', `Bearer ${adminToken}`);
      expect(dupGen.status).toBe(409);

      // PM-P03: Complete scheduled maintenance -> nextDueDate recalculated
      const compRes = await request(app)
        .post(`/api/v1/maintenance/preventive/${pmScheduleId}/complete`)
        .set('Authorization', `Bearer ${techToken}`)
        .send({ notes: 'Coils cleaned and pressure checked', cost: 25 });
      expect(compRes.status).toBe(200);
      expect(compRes.body.data.completedHistory.length).toBe(1);

      // PM-P04: Create an overdue schedule and verify isOverdue flag
      const pastDate = new Date(Date.now() - 5 * 24 * 60 * 60 * 1000).toISOString();
      await request(app)
        .post('/api/v1/maintenance/preventive')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          title: 'Overdue Fire Alarm Check',
          frequencyDays: 30,
          nextDueDate: pastDate,
          assignedTechnician: techUser._id
        });
      const listRes = await request(app)
        .get('/api/v1/maintenance/preventive?status=active')
        .set('Authorization', `Bearer ${adminToken}`);
      expect(listRes.status).toBe(200);
      expect(listRes.body.data.some((s) => s.title === 'Overdue Fire Alarm Check' && s.isOverdue === true)).toBe(true);
    });

    it('PM-N01, PM-N02, PM-N04, PM-N05: Zero interval, invalid date, retired asset, complete without work log', async () => {
      // PM-N01: Zero-day interval
      const n01 = await request(app)
        .post('/api/v1/maintenance/preventive')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ title: 'Zero Interval', frequencyDays: 0 });
      expect(n01.status).toBe(400);

      // PM-N02: Invalid maintenance date
      const n02 = await request(app)
        .post('/api/v1/maintenance/preventive')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ title: 'Bad Date PM', frequencyDays: 30, nextDueDate: 'not-a-valid-date' });
      expect(n02.status).toBe(400);

      // PM-N04: Assign schedule to retired/inactive asset
      const n04 = await request(app)
        .post('/api/v1/maintenance/preventive')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ title: 'Retired Asset PM', frequencyDays: 30, assetId: retiredAssetId });
      expect(n04.status).toBe(409);

      // PM-N05: Complete scheduled task without required work log notes
      const n05 = await request(app)
        .post(`/api/v1/maintenance/preventive/${pmScheduleId}/complete`)
        .set('Authorization', `Bearer ${techToken}`)
        .send({ notes: '   ' });
      expect(n05.status).toBe(400);
    });
  });

  // =========================================================================
  // SECTION 10: SECURITY, INTEGRATION & CONCURRENCY (INT-P01..P06, INT-N01..N08)
  // =========================================================================
  describe('Section 10: Security, Integration & Data Integrity (INT-P01..P06 & INT-N01..N08)', () => {
    it('INT-P01, INT-P06, INT-N01..N05, INT-N08: Hotel isolation, export reports, 401 no JWT, 403 insufficient role, malformed JSON/ObjectId', async () => {
      // INT-P01: Hotel admin sees only own hotel inventory (other hotel sees 0 items from grandregal)
      const otherInv = await request(app)
        .get('/api/v1/room-inventory/items')
        .set('Authorization', `Bearer ${otherHotelToken}`);
      expect(otherInv.status).toBe(200);
      expect(otherInv.body.data.length).toBe(0);

      // INT-P06: Export asset report CSV
      const assetCsv = await request(app)
        .get('/api/v1/assets/reports?type=room_wise&format=csv')
        .set('Authorization', `Bearer ${adminToken}`);
      expect(assetCsv.status).toBe(200);
      expect(assetCsv.headers['content-type']).toContain('text/csv');

      // INT-N01: Cross-hotel modify inventory item denied
      const n01 = await request(app)
        .patch(`/api/v1/room-inventory/items/${waterItemId}`)
        .set('Authorization', `Bearer ${otherHotelToken}`)
        .send({ itemName: 'Hacked Item' });
      expect(n01.status).toBe(404);

      // INT-N02: Cross-hotel access asset denied
      const n02 = await request(app)
        .get(`/api/v1/assets/${tvAssetId}`)
        .set('Authorization', `Bearer ${otherHotelToken}`);
      expect(n02.status).toBe(404);

      // INT-N03: Cross-hotel access maintenance ticket denied
      const n03 = await request(app)
        .get(`/api/v1/maintenance/${mntTicketId}`)
        .set('Authorization', `Bearer ${otherHotelToken}`);
      expect(n03.status).toBe(404);

      // INT-N04: Request without JWT -> 401
      const n04 = await request(app).get('/api/v1/room-inventory/items');
      expect(n04.status).toBe(401);

      // INT-N05: Insufficient role permissions -> 403 (reception tries to create asset)
      const n05 = await request(app)
        .post('/api/v1/assets')
        .set('Authorization', `Bearer ${receptionToken}`)
        .send({ name: 'Unauthorized Asset', categoryId: assetCategoryId });
      expect(n05.status).toBe(403);

      // INT-N08: Malformed API payload (invalid JSON & invalid ObjectId) -> 400
      const badJson = await request(app)
        .post('/api/v1/room-inventory/items')
        .set('Authorization', `Bearer ${adminToken}`)
        .set('Content-Type', 'application/json')
        .send('{"itemName": "Broken JSON"');
      expect(badJson.status).toBe(400);

      const badId = await request(app)
        .get('/api/v1/assets/not-an-object-id')
        .set('Authorization', `Bearer ${adminToken}`);
      expect(badId.status).toBe(400);
    });

    it('INT-N06 & INT-N07: Optimistic concurrency / concurrent room stock updates & transactional rollback on failure', async () => {
      // Set exact known stock of 5 bottles in rooms[1]
      await request(app)
        .post('/api/v1/room-inventory/transactions')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          roomId: rooms[1]._id,
          itemId: waterItemId,
          transactionType: 'adjustment',
          quantity: 5,
          reason: 'Reset for concurrency test'
        });

      // INT-N06: Two housekeeping staff simultaneously consume 3 bottles each from 5 available
      // Both cannot succeed (5 - 3 - 3 = -1); at most 1 succeeds and stock never goes negative
      const [c1, c2] = await Promise.all([
        request(app)
          .post('/api/v1/room-inventory/transactions')
          .set('Authorization', `Bearer ${hkToken}`)
          .send({ roomId: rooms[1]._id, itemId: waterItemId, transactionType: 'consumption', quantity: 3, reason: 'Concurrent HK 1' }),
        request(app)
          .post('/api/v1/room-inventory/transactions')
          .set('Authorization', `Bearer ${hkToken}`)
          .send({ roomId: rooms[1]._id, itemId: waterItemId, transactionType: 'consumption', quantity: 3, reason: 'Concurrent HK 2' })
      ]);
      const statuses = [c1.status, c2.status];
      expect(statuses.filter((s) => s === 200).length).toBe(1);
      const afterAlloc = await RoomInventory.findOne({ hotelId: hotel._id, roomId: rooms[1]._id, itemId: waterItemId });
      expect(afterAlloc.availableQuantity).toBe(2);

      // INT-N07: Database transaction rollback when midway failure occurs during spare-part deduction
      const stockBefore = (await RoomInventoryItem.findById(sparePartItemId)).currentStock;
      const expCountBefore = await MaintenanceExpense.countDocuments({ hotelId: hotel._id, ticketId: criticalTicketId });
      const failExp = await request(app)
        .post(`/api/v1/maintenance/${criticalTicketId}/expenses`)
        .set('Authorization', `Bearer ${techToken}`)
        .send({ inventoryItemId: sparePartItemId, quantity: stockBefore + 50, unitPrice: 15 });
      expect(failExp.status).toBe(400);
      const stockAfter = (await RoomInventoryItem.findById(sparePartItemId)).currentStock;
      const expCountAfter = await MaintenanceExpense.countDocuments({ hotelId: hotel._id, ticketId: criticalTicketId });
      expect(stockAfter).toBe(stockBefore);
      expect(expCountAfter).toBe(expCountBefore);
    });
  });
});
