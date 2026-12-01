import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import app from '../app.js';
import { setup, teardown } from './setup.js';
import { seedDatabase } from '../utils/seeder.js';
import {
  Hotel,
  Property,
  Room,
  RoomType,
  User,
  Subscription,
  HousekeepingTask,
  AssetAssignment,
  RoomInventoryTransaction
} from '../models/index.js';
import { HOUSEKEEPING_STATUS, ROLES } from '../config/constants.js';

describe('Room-Wise Inventory, Asset Management, Maintenance & Housekeeping Integration', () => {
  let adminToken;
  let hkToken;
  let techToken;
  let receptionToken;
  let otherHotelAdminToken;
  let room1;
  let room2;
  let roomType;
  let techUser;

  beforeAll(async () => {
    await setup();
    await seedDatabase();

    const login = async (email, password) => {
      const res = await request(app).post('/api/v1/auth/login').send({ email, password });
      return res.body.data.accessToken;
    };

    adminToken = await login('admin@grandregal.com', 'HotelPassword123!');
    hkToken = await login('cleaning@grandregal.com', 'StaffPassword123!');
    techToken = await login('tech@grandregal.com', 'StaffPassword123!');
    receptionToken = await login('reception@grandregal.com', 'StaffPassword123!');

    const adminUser = await User.findOne({ email: 'admin@grandregal.com' });
    techUser = await User.findOne({ email: 'tech@grandregal.com' });
    const rooms = await Room.find({ hotelId: adminUser.hotelId }).sort({ roomNumber: 1 });
    room1 = rooms[0];
    room2 = rooms[1];
    roomType = await RoomType.findById(room1.roomTypeId);

    // Create a second isolated hotel & admin to test cross-hotel isolation
    const hotel2 = await Hotel.create({
      name: 'Isolated Resort',
      slug: 'isolated-resort',
      email: 'admin@isolatedresort.com',
      phone: '+919876500001',
      address: '123 Test Rd',
      city: 'Mumbai',
      state: 'Maharashtra',
      postalCode: '400001',
      status: 'active',
      registrationStatus: 'approved',
      subscriptionStatus: 'active'
    });
    const prop2 = await Property.create({
      hotelId: hotel2._id,
      name: 'Isolated Main',
      code: 'ISO1',
      address: '123 Test Rd',
      city: 'Mumbai',
      state: 'Maharashtra',
      phone: '+919876500001'
    });
    await Subscription.create({
      hotelId: hotel2._id,
      status: 'active',
      paymentStatus: 'paid',
      selectedModules: ['inventory', 'maintenance', 'housekeeping', 'rooms', 'reports'],
      startDate: new Date(Date.now() - 86400000),
      endDate: new Date(Date.now() + 30 * 86400000)
    });
    await User.create({
      hotelId: hotel2._id,
      propertyId: prop2._id,
      name: 'Other Admin',
      email: 'admin@isolatedresort.com',
      password: 'HotelPassword123!',
      role: ROLES.HOTEL_ADMIN,
      isActive: true
    });
    otherHotelAdminToken = await login('admin@isolatedresort.com', 'HotelPassword123!');
  });

  afterAll(async () => {
    await teardown();
  });

  let categoryId;
  let waterItemId;
  let towelItemId;
  let templateId;
  let assetCategoryId;
  let tvAssetId;
  let acAssetId;
  let ticketId;

  // ── MODULE 1: ROOM-WISE INVENTORY ────────────────────────────
  describe('Module 1: Room-Wise Inventory Management', () => {
    it('auto-seeds default categories and supports unit configuration', async () => {
      const catRes = await request(app)
        .get('/api/v1/room-inventory/categories')
        .set('Authorization', `Bearer ${adminToken}`);
      expect(catRes.status).toBe(200);
      expect(catRes.body.data.length).toBeGreaterThanOrEqual(7);
      categoryId = catRes.body.data.find((c) => c.slug === 'beverages')._id;

      const unitRes = await request(app)
        .get('/api/v1/room-inventory/units')
        .set('Authorization', `Bearer ${adminToken}`);
      expect(unitRes.status).toBe(200);
      expect(unitRes.body.data.standardUnits).toContain('Bottles');
      expect(unitRes.body.data.standardUnits).toContain('Boxes');
    });

    it('creates master items with auto-generated codes and package conversion', async () => {
      const res1 = await request(app)
        .post('/api/v1/room-inventory/items')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          itemName: 'Mineral Water Bottle',
          categoryId,
          baseUnit: 'Bottles',
          purchaseUnit: 'Boxes',
          unitConversion: 12,
          currentStock: 24,
          minStockLevel: 10,
          reorderLevel: 15,
          maxStockLevel: 200,
          unitPurchasePrice: 15,
          supplier: 'AquaPure Distributors'
        });
      expect(res1.status).toBe(201);
      expect(res1.body.data.itemCode).toBe('RINV-0001');
      waterItemId = res1.body.data._id;

      // Receive 2 Boxes = 24 Bottles
      const stockInRes = await request(app)
        .post(`/api/v1/room-inventory/items/${waterItemId}/receive-stock`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ quantity: 2, unitMode: 'purchase', reason: 'Supplier delivery' });
      expect(stockInRes.status).toBe(200);
      expect(stockInRes.body.data.item.currentStock).toBe(48);

      const res2 = await request(app)
        .post('/api/v1/room-inventory/items')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          itemName: 'Bath Towel',
          categoryId,
          baseUnit: 'Pieces',
          purchaseUnit: 'Packs',
          unitConversion: 10,
          currentStock: 50,
          minStockLevel: 10,
          reorderLevel: 20,
          unitPurchasePrice: 250
        });
      expect(res2.status).toBe(201);
      expect(res2.body.data.itemCode).toBe('RINV-0002');
      towelItemId = res2.body.data._id;

      // Non-admin cannot create master item
      const forbidden = await request(app)
        .post('/api/v1/room-inventory/items')
        .set('Authorization', `Bearer ${hkToken}`)
        .send({ itemName: 'Unauthorized Item', categoryId });
      expect(forbidden.status).toBe(403);
    });

    it('creates versioned templates and requires overwrite confirmation when applying', async () => {
      const tplRes = await request(app)
        .post('/api/v1/room-inventory/templates')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          roomTypeId: roomType._id,
          name: `${roomType.name} Standard`,
          items: [
            { itemId: waterItemId, standardQuantity: 2 },
            { itemId: towelItemId, standardQuantity: 2 }
          ]
        });
      expect(tplRes.status).toBe(200);
      expect(tplRes.body.data.version).toBe(1);
      templateId = tplRes.body.data._id;

      // Update template -> version increments to 2 and preserves history
      const tplRes2 = await request(app)
        .post('/api/v1/room-inventory/templates')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          roomTypeId: roomType._id,
          name: `${roomType.name} Standard`,
          changeNotes: 'Increased water bottles to 4',
          items: [
            { itemId: waterItemId, standardQuantity: 4 },
            { itemId: towelItemId, standardQuantity: 2 }
          ]
        });
      expect(tplRes2.status).toBe(200);
      expect(tplRes2.body.data.version).toBe(2);

      // Apply to room1
      const apply1 = await request(app)
        .post(`/api/v1/room-inventory/templates/${templateId}/apply`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ roomIds: [room1._id] });
      expect(apply1.status).toBe(200);

      // Re-applying without confirmOverwrite must return 409
      const applyConflict = await request(app)
        .post(`/api/v1/room-inventory/templates/${templateId}/apply`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ roomIds: [room1._id], confirmOverwrite: false });
      expect(applyConflict.status).toBe(409);
      expect(applyConflict.body.requiresConfirmation).toBe(true);

      // With confirmOverwrite: true succeeds
      const applyConfirm = await request(app)
        .post(`/api/v1/room-inventory/templates/${templateId}/apply`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ roomIds: [room1._id], confirmOverwrite: true });
      expect(applyConfirm.status).toBe(200);
    });

    it('tracks consumption, damage, missing, replenishment, enforces non-negative stock & mandatory adjustment reason', async () => {
      // Housekeeping records consumption of 2 bottles
      const consRes = await request(app)
        .post('/api/v1/room-inventory/transactions')
        .set('Authorization', `Bearer ${hkToken}`)
        .send({
          roomId: room1._id,
          itemId: waterItemId,
          transactionType: 'consumption',
          quantity: 2,
          reason: 'Guest consumed 2 bottles'
        });
      expect(consRes.status).toBe(200);
      expect(consRes.body.data.allocation.availableQuantity).toBe(2);
      expect(consRes.body.data.allocation.consumedQuantity).toBe(2);

      // Prevent negative inventory
      const negRes = await request(app)
        .post('/api/v1/room-inventory/transactions')
        .set('Authorization', `Bearer ${hkToken}`)
        .send({
          roomId: room1._id,
          itemId: waterItemId,
          transactionType: 'consumption',
          quantity: 10
        });
      expect(negRes.status).toBe(400);

      // Record damaged & missing separately
      const dmgRes = await request(app)
        .post('/api/v1/room-inventory/transactions')
        .set('Authorization', `Bearer ${hkToken}`)
        .send({
          roomId: room1._id,
          itemId: towelItemId,
          transactionType: 'damage',
          quantity: 1,
          reason: 'Stained bath towel'
        });
      expect(dmgRes.status).toBe(200);
      expect(dmgRes.body.data.allocation.damagedQuantity).toBe(1);

      // Adjustment requires mandatory reason
      const adjNoReason = await request(app)
        .post('/api/v1/room-inventory/transactions')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          roomId: room1._id,
          itemId: waterItemId,
          transactionType: 'adjustment',
          quantity: 3,
          reason: ''
        });
      expect(adjNoReason.status).toBe(400);

      // Replenishment deducts central stock
      const repRes = await request(app)
        .post('/api/v1/room-inventory/transactions')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          roomId: room1._id,
          itemId: waterItemId,
          transactionType: 'stock_replenishment',
          quantity: 2,
          reason: 'Daily replenishment'
        });
      expect(repRes.status).toBe(200);
      expect(repRes.body.data.allocation.availableQuantity).toBe(4);

      // Alerts and reports work
      const alertsRes = await request(app)
        .get('/api/v1/room-inventory/alerts')
        .set('Authorization', `Bearer ${adminToken}`);
      expect(alertsRes.status).toBe(200);
      expect(alertsRes.body.data.summary.damagedOrMissingCount).toBeGreaterThanOrEqual(1);

      const csvRes = await request(app)
        .get('/api/v1/room-inventory/reports?type=room_wise&format=csv')
        .set('Authorization', `Bearer ${adminToken}`);
      expect(csvRes.status).toBe(200);
      expect(csvRes.headers['content-type']).toContain('text/csv');

      // Hotel isolation: other hotel cannot see this hotel's items
      const isoRes = await request(app)
        .get('/api/v1/room-inventory/items')
        .set('Authorization', `Bearer ${otherHotelAdminToken}`);
      expect(isoRes.status).toBe(200);
      expect(isoRes.body.data.length).toBe(0);
    });
  });

  // ── MODULE 2: ASSET MANAGEMENT ───────────────────────────────
  describe('Module 2: Asset Management', () => {
    it('auto-seeds asset categories, registers assets, prevents conflicting assignments, and preserves transfer history', async () => {
      const catRes = await request(app)
        .get('/api/v1/assets/categories')
        .set('Authorization', `Bearer ${adminToken}`);
      expect(catRes.status).toBe(200);
      expect(catRes.body.data.length).toBeGreaterThanOrEqual(7);
      assetCategoryId = catRes.body.data.find((c) => c.slug === 'electronics')._id;

      // Register TV assigned to room1
      const tvRes = await request(app)
        .post('/api/v1/assets')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          name: 'Samsung 55-inch Smart TV',
          categoryId: assetCategoryId,
          brand: 'Samsung',
          modelNumber: 'UA55CU8000',
          serialNumber: 'SN-TV-1001',
          purchaseCost: 45000,
          warrantyExpiryDate: new Date(Date.now() + 30 * 86400000).toISOString(),
          assignedRoomId: room1._id
        });
      expect(tvRes.status).toBe(201);
      expect(tvRes.body.data.assetCode).toBe('AST-0001');
      tvAssetId = tvRes.body.data._id;

      // Conflicting active assignment to room2 must fail with 409
      const conflictRes = await request(app)
        .post(`/api/v1/assets/${tvAssetId}/assign`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ roomId: room2._id });
      expect(conflictRes.status).toBe(409);

      // Transfer TV from room1 to room2 -> preserves historical assignment record
      const transferRes = await request(app)
        .post(`/api/v1/assets/${tvAssetId}/transfer`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ targetRoomId: room2._id, reason: 'Room upgrade swap' });
      expect(transferRes.status).toBe(200);

      const allAssignments = await AssetAssignment.find({ assetId: tvAssetId }).sort({ createdAt: 1 });
      expect(allAssignments.length).toBe(2);
      expect(allAssignments[0].isActive).toBe(false);
      expect(allAssignments[1].isActive).toBe(true);
      expect(String(allAssignments[1].roomId)).toBe(String(room2._id));

      // Register AC in room1 for maintenance & inspection tests
      const acRes = await request(app)
        .post('/api/v1/assets')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          name: 'Daikin Split AC 1.5T',
          categoryId: assetCategoryId,
          brand: 'Daikin',
          purchaseCost: 38000,
          assignedRoomId: room1._id
        });
      expect(acRes.status).toBe(201);
      acAssetId = acRes.body.data._id;

      // Dashboard & reports
      const dashRes = await request(app)
        .get('/api/v1/assets/dashboard')
        .set('Authorization', `Bearer ${adminToken}`);
      expect(dashRes.status).toBe(200);
      expect(dashRes.body.data.summary.totalAssets).toBe(2);
      expect(dashRes.body.data.summary.warrantyExpiringSoon).toBe(1);

      // Cross-hotel isolation
      const isoAssetRes = await request(app)
        .get(`/api/v1/assets/${tvAssetId}`)
        .set('Authorization', `Bearer ${otherHotelAdminToken}`);
      expect(isoAssetRes.status).toBe(404);
    });
  });

  // ── MODULE 3: MAINTENANCE MANAGEMENT ─────────────────────────
  describe('Module 3: Maintenance Workflow, Expenses & Preventive Schedules', () => {
    it('creates ticket linked to asset, runs full workflow, deducts spare-part inventory, verifies & reopens', async () => {
      const createRes = await request(app)
        .post('/api/v1/maintenance')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          roomId: room1._id,
          assetId: acAssetId,
          issueTitle: 'AC not cooling properly',
          category: 'air_conditioning',
          issueDescription: 'Compressor trips after 10 minutes',
          priority: 'high',
          assignedTechnician: techUser._id,
          targetCompletionDate: new Date(Date.now() + 2 * 86400000).toISOString()
        });
      expect(createRes.status).toBe(201);
      ticketId = createRes.body.data._id;

      // Technician accepts, moves to in_progress, waiting_for_parts, logs work & submits for verification
      const accRes = await request(app)
        .post(`/api/v1/maintenance/${ticketId}/accept`)
        .set('Authorization', `Bearer ${techToken}`);
      expect(accRes.status).toBe(200);

      const progRes = await request(app)
        .put(`/api/v1/maintenance/${ticketId}`)
        .set('Authorization', `Bearer ${techToken}`)
        .send({ status: 'in_progress' });
      expect(progRes.status).toBe(200);

      const waitRes = await request(app)
        .put(`/api/v1/maintenance/${ticketId}`)
        .set('Authorization', `Bearer ${techToken}`)
        .send({ status: 'waiting_for_parts' });
      expect(waitRes.status).toBe(200);

      // Record maintenance expense using spare part from inventory -> deducts central stock & logs transaction
      const expRes = await request(app)
        .post(`/api/v1/maintenance/${ticketId}/expenses`)
        .set('Authorization', `Bearer ${techToken}`)
        .send({
          expenseCategory: 'spare_parts',
          inventoryItemId: waterItemId,
          quantity: 2,
          unitPrice: 15,
          labourCost: 500,
          otherExpenses: 100,
          vendorDetails: 'CoolAir Services'
        });
      expect(expRes.status).toBe(201);
      expect(expRes.body.data.totalExpense).toBe(630);

      const spareTx = await RoomInventoryTransaction.findOne({
        transactionType: 'maintenance_spare_part',
        referenceId: ticketId
      });
      expect(spareTx).toBeTruthy();
      expect(spareTx.quantity).toBe(2);

      // Add work log and submit for pending_verification
      const logRes = await request(app)
        .post(`/api/v1/maintenance/${ticketId}/work-logs`)
        .set('Authorization', `Bearer ${techToken}`)
        .send({
          diagnosis: 'Faulty capacitor and low refrigerant',
          workPerformed: 'Replaced capacitor and topped up coolant',
          labourCharges: 500,
          timeSpentMinutes: 90,
          completionNotes: 'Cooling tested at 18C',
          submitForVerification: true
        });
      expect(logRes.status).toBe(201);
      expect(logRes.body.data.ticket.status).toBe('pending_verification');

      // Manager verifies completion
      const verRes = await request(app)
        .post(`/api/v1/maintenance/${ticketId}/verify`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ approved: true, verificationNotes: 'Verified cooling in Room 101' });
      expect(verRes.status).toBe(200);
      expect(verRes.body.data.status).toBe('completed');

      // Completed ticket cannot be edited directly
      const editCompleted = await request(app)
        .put(`/api/v1/maintenance/${ticketId}`)
        .set('Authorization', `Bearer ${techToken}`)
        .send({ status: 'in_progress' });
      expect(editCompleted.status).toBe(409);

      // Admin can reopen with reason
      const reopenRes = await request(app)
        .post(`/api/v1/maintenance/${ticketId}/reopen`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ reason: 'Noise recurred after 2 hours' });
      expect(reopenRes.status).toBe(200);
      expect(reopenRes.body.data.reopenCount).toBe(1);

      // Ticket detail has complete logs & expenses
      const detailRes = await request(app)
        .get(`/api/v1/maintenance/${ticketId}`)
        .set('Authorization', `Bearer ${adminToken}`);
      expect(detailRes.status).toBe(200);
      expect(detailRes.body.data.logs.length).toBeGreaterThanOrEqual(5);
      expect(detailRes.body.data.expenses.length).toBe(1);
    });

    it('manages preventive maintenance schedules, technician workload, and reports', async () => {
      const pmRes = await request(app)
        .post('/api/v1/maintenance/preventive')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          title: 'AC 90-Day Servicing',
          category: 'air_conditioning',
          assetId: acAssetId,
          roomId: room1._id,
          frequencyDays: 90,
          assignedTechnician: techUser._id,
          priority: 'medium'
        });
      expect(pmRes.status).toBe(201);
      const pmId = pmRes.body.data._id;

      const genRes = await request(app)
        .post(`/api/v1/maintenance/preventive/${pmId}/generate-ticket`)
        .set('Authorization', `Bearer ${adminToken}`);
      expect(genRes.status).toBe(201);
      expect(genRes.body.data.ticketNumber).toMatch(/^PMN-/);

      const compRes = await request(app)
        .post(`/api/v1/maintenance/preventive/${pmId}/complete`)
        .set('Authorization', `Bearer ${techToken}`)
        .send({ notes: 'Filters cleaned and pressure checked', cost: 250 });
      expect(compRes.status).toBe(200);
      expect(compRes.body.data.completedHistory.length).toBe(1);

      const wlRes = await request(app)
        .get('/api/v1/maintenance/technicians/workload')
        .set('Authorization', `Bearer ${adminToken}`);
      expect(wlRes.status).toBe(200);
      expect(wlRes.body.data.length).toBeGreaterThanOrEqual(1);

      const rptRes = await request(app)
        .get('/api/v1/maintenance/reports?type=expenditure')
        .set('Authorization', `Bearer ${adminToken}`);
      expect(rptRes.status).toBe(200);
      expect(rptRes.body.data.rows.length).toBeGreaterThanOrEqual(1);
    });
  });

  // ── MODULE 4: HOUSEKEEPING CHECKOUT INSPECTION ───────────────
  describe('Module 4: Housekeeping Integration & Inspection Checklist', () => {
    it('loads room inventory & assets for a task, submits inspection with damaged asset ticket, and verifies room readiness', async () => {
      const task = await HousekeepingTask.create({
        hotelId: room1.hotelId,
        propertyId: room1.propertyId,
        roomId: room1._id,
        taskType: 'checkout_cleaning',
        status: HOUSEKEEPING_STATUS.CLEAN
      });

      const ctxRes = await request(app)
        .get(`/api/v1/housekeeping/tasks/${task._id}/inspection`)
        .set('Authorization', `Bearer ${hkToken}`);
      expect(ctxRes.status).toBe(200);
      expect(ctxRes.body.data.roomInventory.length).toBeGreaterThanOrEqual(2);
      expect(ctxRes.body.data.roomAssets.length).toBeGreaterThanOrEqual(1);

      const submitRes = await request(app)
        .post('/api/v1/housekeeping/inspections')
        .set('Authorization', `Bearer ${hkToken}`)
        .send({
          housekeepingTaskId: task._id,
          roomId: room1._id,
          inspectionType: 'checkout',
          checklist: {
            toiletriesVerified: true,
            linenVerified: true,
            minibarChecked: true,
            waterBottlesVerified: true,
            televisionInspected: true,
            acInspected: true,
            furnitureInspected: true,
            electricalInspected: true,
            missingDamagedReported: true
          },
          inventoryChecks: [
            { itemId: waterItemId, consumedQuantity: 1, replenishedQuantity: 1, notes: '1 bottle consumed and replaced' }
          ],
          assetChecks: [
            { assetId: acAssetId, condition: 'damaged', isDamaged: true, damageNotes: 'AC remote cracked', createMaintenanceTicket: true }
          ],
          remarks: 'Checkout inspection complete',
          submitForVerification: true
        });
      expect(submitRes.status).toBe(201);
      expect(submitRes.body.data.createdTickets.length).toBe(1);
      const inspectionId = submitRes.body.data.inspection._id;

      // Supervisor verifies inspection -> updates task to inspected
      const verifyRes = await request(app)
        .post(`/api/v1/housekeeping/inspections/${inspectionId}/verify`)
        .set('Authorization', `Bearer ${receptionToken}`)
        .send({ approved: true, supervisorRemarks: 'Approved for next guest' });
      expect(verifyRes.status).toBe(200);
      expect(verifyRes.body.data.status).toBe('verified');

      const updatedTask = await HousekeepingTask.findById(task._id);
      expect(updatedTask.status).toBe(HOUSEKEEPING_STATUS.INSPECTED);
    });
  });
});
