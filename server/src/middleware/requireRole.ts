import type { RequestHandler } from 'express';
import type { Role } from '../domain/roles';
import { HttpError } from './errorHandler';

/** Use after `authenticate`. Allows only the listed roles. */
export function requireRole(...roles: Role[]): RequestHandler {
  return (req, _res, next) => {
    if (!req.user) {
      next(new HttpError(401, 'unauthenticated', 'Please sign in'));
    } else if (!roles.includes(req.user.role)) {
      next(new HttpError(403, 'forbidden', 'You do not have permission to do that'));
    } else {
      next();
    }
  };
}
