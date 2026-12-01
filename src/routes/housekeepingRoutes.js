import { Router } from 'express';
import {
  getTasks,
  createTask,
  updateTaskStatus,
  reportDamage,
  acceptTaskAssignment,
  rejectTaskAssignment,
  reassignRejectedTask
} from '../controllers/housekeepingController.js';
import {
  getInspections,
  getInspectionContextForTask,
  submitRoomInspection,
  verifyRoomInspection
} from '../controllers/roomInspectionController.js';
import { authenticate, requireTenant } from '../middlewares/auth.js';
import { uploadModuleAttachment } from '../middlewares/upload.js';

const router = Router();

router.use(authenticate);
router.use(requireTenant);

router.get('/tasks', getTasks);
router.post('/tasks', createTask);
router.patch('/tasks/:id/status', updateTaskStatus);
router.post('/tasks/:id/accept', acceptTaskAssignment);
router.post('/tasks/:id/reject', rejectTaskAssignment);
router.post('/tasks/:id/assign', reassignRejectedTask);
router.post('/tasks/:id/report-damage', reportDamage);

// Checkout & Routine Room Inspections
router.get('/inspections', getInspections);
router.get('/tasks/:taskId/inspection', getInspectionContextForTask);
router.post('/inspections', uploadModuleAttachment.array('attachments', 5), submitRoomInspection);
router.post('/inspections/:id/verify', verifyRoomInspection);

export default router;
