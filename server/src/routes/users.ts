import { Router } from 'express';
import {
  changeRoleHandler,
  listUsersHandler,
  setDisabledHandler,
  updateMeHandler,
} from '../controllers/userController';
import { asyncHandler } from '../middleware/asyncHandler';
import { authenticate } from '../middleware/authenticate';
import { requireRole } from '../middleware/requireRole';
import { validate } from '../middleware/validate';
import { disabledBody, objectIdParam, roleBody, updateMeBody } from '../validation/users';

export const userRoutes = Router();

userRoutes.use(authenticate);

// "/me" must come before "/:id" so it is not read as an id.
userRoutes.patch('/me', validate({ body: updateMeBody }), asyncHandler(updateMeHandler));

userRoutes.get('/', requireRole('admin'), asyncHandler(listUsersHandler));
userRoutes.patch(
  '/:id/role',
  requireRole('admin'),
  validate({ params: objectIdParam, body: roleBody }),
  asyncHandler(changeRoleHandler),
);
userRoutes.patch(
  '/:id',
  requireRole('admin'),
  validate({ params: objectIdParam, body: disabledBody }),
  asyncHandler(setDisabledHandler),
);
