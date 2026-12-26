import { Router } from 'express';
import {
  approveHandler,
  cancelHandler,
  createRequestHandler,
  getRequestHandler,
  listRequestsHandler,
  rejectHandler,
  retryHandler,
  revokeHandler,
} from '../controllers/requestController';
import { asyncHandler } from '../middleware/asyncHandler';
import { authenticate } from '../middleware/authenticate';
import { requireRole } from '../middleware/requireRole';
import { validate } from '../middleware/validate';
import {
  approveBody,
  createRequestBody,
  listRequestsQuery,
  rejectBody,
  revokeBody,
} from '../validation/requests';
import { objectIdParam } from '../validation/users';

export const requestRoutes = Router();

requestRoutes.use(authenticate);

requestRoutes.post('/', validate({ body: createRequestBody }), asyncHandler(createRequestHandler));
requestRoutes.get('/', validate({ query: listRequestsQuery }), asyncHandler(listRequestsHandler));
requestRoutes.get('/:id', validate({ params: objectIdParam }), asyncHandler(getRequestHandler));

// Deciding and retrying: approvers and admins only. Self-approval is refused by the state machine.
requestRoutes.post(
  '/:id/approve',
  requireRole('approver', 'admin'),
  validate({ params: objectIdParam, body: approveBody }),
  asyncHandler(approveHandler),
);
requestRoutes.post(
  '/:id/reject',
  requireRole('approver', 'admin'),
  validate({ params: objectIdParam, body: rejectBody }),
  asyncHandler(rejectHandler),
);
requestRoutes.post(
  '/:id/retry',
  requireRole('approver', 'admin'),
  validate({ params: objectIdParam }),
  asyncHandler(retryHandler),
);

// Owner-or-staff actions. The service decides who may do what from the request's status.
requestRoutes.post('/:id/cancel', validate({ params: objectIdParam }), asyncHandler(cancelHandler));
requestRoutes.post(
  '/:id/revoke',
  validate({ params: objectIdParam, body: revokeBody }),
  asyncHandler(revokeHandler),
);
