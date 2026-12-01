import { Router } from 'express';
import {
  getAssetCategories,
  createAssetCategory,
  updateAssetCategory,
  getAssets,
  getAssetDetail,
  createAsset,
  updateAsset,
  deleteAsset,
  assignAssetToRoom,
  transferAsset,
  unassignAsset,
  getRoomAssets,
  getAssetDashboard,
  getAssetReports
} from '../controllers/assetController.js';
import { authenticate, requireTenant } from '../middlewares/auth.js';
import { uploadModuleAttachment } from '../middlewares/upload.js';

const router = Router();

router.use(authenticate);
router.use(requireTenant);

// Dashboard & Reports
router.get('/dashboard', getAssetDashboard);
router.get('/reports', getAssetReports);

// Categories
router.get('/categories', getAssetCategories);
router.post('/categories', createAssetCategory);
router.patch('/categories/:id', updateAssetCategory);

// Room-wise view
router.get('/rooms/:roomId', getRoomAssets);

// Assets CRUD
router.get('/', getAssets);
router.get('/:id', getAssetDetail);
router.post('/', uploadModuleAttachment.array('attachments', 5), createAsset);
router.patch('/:id', uploadModuleAttachment.array('attachments', 5), updateAsset);
router.delete('/:id', deleteAsset);

// Assignment / Transfer / Unassign
router.post('/:id/assign', assignAssetToRoom);
router.post('/:id/transfer', transferAsset);
router.post('/:id/unassign', unassignAsset);

export default router;
