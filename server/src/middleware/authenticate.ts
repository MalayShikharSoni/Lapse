import mongoose from 'mongoose';
import { verifyToken, COOKIE_NAME } from '../services/authService';
import { User } from '../models';
import type { Role } from '../domain/roles';
import { asyncHandler } from './asyncHandler';
import { HttpError } from './errorHandler';

/**
 * Identifies the caller from the cookie, then loads them from the database.
 * Role and disabled state come from the database on every request, so a role
 * change or a disable takes effect immediately, even for a still-valid token.
 */
export const authenticate = asyncHandler(async (req, _res, next) => {
  const token = (req.cookies as Record<string, string> | undefined)?.[COOKIE_NAME];
  const userId = token ? verifyToken(token) : null;
  if (!userId || !mongoose.isValidObjectId(userId)) {
    throw new HttpError(401, 'unauthenticated', 'Please sign in');
  }
  const user = await User.findById(userId);
  if (!user || user.isDisabled) {
    throw new HttpError(401, 'unauthenticated', 'Please sign in');
  }
  req.user = {
    id: user.id as string,
    email: user.email,
    name: user.name,
    role: user.role as Role,
    githubUsername: user.githubUsername ?? undefined,
  };
  next();
});
