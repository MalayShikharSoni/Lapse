import { Router } from 'express';
import {
  createResourceHandler,
  getResourceHandler,
  listResourcesHandler,
  updateResourceHandler,
} from '../controllers/resourceController';
import { asyncHandler } from '../middleware/asyncHandler';
import { authenticate } from '../middleware/authenticate';
import { requireRole } from '../middleware/requireRole';
import { validate } from '../middleware/validate';
import { createResourceBody, updateResourceBody } from '../validation/resources';
import { objectIdParam } from '../validation/users';

export const resourceRoutes = Router();

resourceRoutes.use(authenticate);

resourceRoutes.get('/', asyncHandler(listResourcesHandler));
resourceRoutes.get('/:id', validate({ params: objectIdParam }), asyncHandler(getResourceHandler));
resourceRoutes.post('/', requireRole('admin'), validate({ body: createResourceBody }), asyncHandler(createResourceHandler));
resourceRoutes.patch(
  '/:id',
  requireRole('admin'),
  validate({ params: objectIdParam, body: updateResourceBody }),
  asyncHandler(updateResourceHandler),
);
