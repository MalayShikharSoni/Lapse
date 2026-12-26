import { Router } from 'express';
import { listAuditHandler } from '../controllers/requestController';
import { asyncHandler } from '../middleware/asyncHandler';
import { authenticate } from '../middleware/authenticate';
import { requireRole } from '../middleware/requireRole';
import { validate } from '../middleware/validate';
import { auditQuery } from '../validation/requests';

export const auditRoutes = Router();

auditRoutes.get('/', authenticate, requireRole('admin'), validate({ query: auditQuery }), asyncHandler(listAuditHandler));
