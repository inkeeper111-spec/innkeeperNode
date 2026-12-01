import { Router } from 'express';
import {
  getTickets,
  getTicketDetail,
  createTicket,
  updateTicket,
  verifyTicket,
  reopenTicket,
  addWorkLog,
  recordExpense,
  getExpenses,
  getTechnicianWorkload,
  acceptTicketAssignment,
  rejectTicketAssignment,
  getPreventiveSchedules,
  createPreventiveSchedule,
  updatePreventiveSchedule,
  completePreventiveSchedule,
  generatePreventiveTicket,
  sendPreventiveReminders,
  deleteTicketBlocked,
  getMaintenanceReports
} from '../controllers/maintenanceController.js';
import { authenticate, requireTenant } from '../middlewares/auth.js';
import { uploadModuleAttachment } from '../middlewares/upload.js';

const router = Router();

router.use(authenticate);
router.use(requireTenant);

// Reports, Expenses & Technician Workload (static paths before /:id)
router.get('/reports', getMaintenanceReports);
router.get('/expenses', getExpenses);
router.get('/technicians/workload', getTechnicianWorkload);

// Preventive Maintenance
router.get('/preventive', getPreventiveSchedules);
router.post('/preventive', createPreventiveSchedule);
router.patch('/preventive/:id', updatePreventiveSchedule);
router.post('/preventive/send-reminders', sendPreventiveReminders);
router.post('/preventive/:id/complete', completePreventiveSchedule);
router.post('/preventive/:id/generate-ticket', generatePreventiveTicket);

// Tickets CRUD & Workflow
router.get('/', getTickets);
router.post('/', uploadModuleAttachment.array('attachments', 5), createTicket);
router.get('/:id', getTicketDetail);
router.put('/:id', updateTicket);
router.delete('/:id', deleteTicketBlocked);
router.post('/:id/accept', acceptTicketAssignment);
router.post('/:id/reject', rejectTicketAssignment);
router.post('/:id/verify', verifyTicket);
router.post('/:id/reopen', reopenTicket);
router.post(
  '/:id/work-logs',
  uploadModuleAttachment.fields([
    { name: 'beforeImages', maxCount: 4 },
    { name: 'afterImages', maxCount: 4 }
  ]),
  addWorkLog
);
router.post('/:id/expenses', uploadModuleAttachment.single('invoice'), recordExpense);

export default router;
