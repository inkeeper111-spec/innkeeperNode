import { Router } from 'express';
import {
  getCategories,
  createCategory,
  updateCategory,
  getUnits,
  getItems,
  createItem,
  updateItem,
  deleteItem,
  receiveCentralStock,
  getTemplates,
  saveTemplate,
  deleteTemplate,
  applyTemplateToRooms,
  getRoomInventories,
  getRoomInventoryByRoom,
  allocateOrUpdateRoomItem,
  getTransactions,
  getInventoryAlerts,
  getRoomInventoryReport
} from '../controllers/roomInventoryController.js';
import { authenticate, requireTenant } from '../middlewares/auth.js';

const router = Router();

router.use(authenticate);
router.use(requireTenant);

// Categories & Units
router.get('/categories', getCategories);
router.post('/categories', createCategory);
router.patch('/categories/:id', updateCategory);
router.get('/units', getUnits);

// Master Items
router.get('/items', getItems);
router.post('/items', createItem);
router.patch('/items/:id', updateItem);
router.delete('/items/:id', deleteItem);
router.post('/items/:id/receive-stock', receiveCentralStock);

// Room Inventory Templates
router.get('/templates', getTemplates);
router.post('/templates', saveTemplate);
router.delete('/templates/:id', deleteTemplate);
router.post('/templates/:id/apply', applyTemplateToRooms);

// Room-Wise Inventory Allocation & Transactions
router.get('/rooms', getRoomInventories);
router.get('/rooms/:roomId', getRoomInventoryByRoom);
router.post('/transactions', allocateOrUpdateRoomItem);
router.get('/transactions', getTransactions);

// Alerts & Reports
router.get('/alerts', getInventoryAlerts);
router.get('/reports', getRoomInventoryReport);

export default router;
