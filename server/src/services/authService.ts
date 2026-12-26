import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { getEnv } from '../config/env';
import { HttpError } from '../middleware/errorHandler';
import { User } from '../models';
import type { LoginInput, SignupInput } from '../validation/auth';

export const COOKIE_NAME = 'lapse_session';

/** Signup always creates a requester. Roles are changed only by an admin, later. */
export async function signup(input: SignupInput) {
  const passwordHash = await bcrypt.hash(input.password, getEnv().BCRYPT_ROUNDS);
  try {
    return await User.create({
      email: input.email,
      name: input.name,
      passwordHash,
      role: 'requester',
    });
  } catch (err) {
    if ((err as { code?: number }).code === 11000) {
      throw new HttpError(409, 'email_taken', 'An account with that email already exists');
    }
    throw err;
  }
}

let dummyHash: string | undefined;

/**
 * A hash to compare against when the email is unknown, so an unknown email
 * costs the same time as a wrong password and cannot be told apart by timing.
 */
function getDummyHash(): string {
  dummyHash ??= bcrypt.hashSync('not-a-real-password', getEnv().BCRYPT_ROUNDS);
  return dummyHash;
}

export async function login(input: LoginInput) {
  const user = await User.findOne({ email: input.email });
  const matches = await bcrypt.compare(input.password, user?.passwordHash ?? getDummyHash());
  if (!user || !matches) {
    throw new HttpError(401, 'invalid_credentials', 'Invalid email or password');
  }
  if (user.isDisabled) {
    throw new HttpError(403, 'account_disabled', 'This account has been disabled');
  }
  return user;
}

/** The token carries only the user id. Role and disabled state are read from the database. */
export function signToken(userId: string): string {
  const env = getEnv();
  return jwt.sign({}, env.JWT_SECRET, {
    algorithm: 'HS256',
    subject: userId,
    expiresIn: Math.round(env.SESSION_HOURS * 3600),
  });
}

/** Returns the user id, or null if the token is invalid, tampered with or expired. */
export function verifyToken(token: string): string | null {
  try {
    const payload = jwt.verify(token, getEnv().JWT_SECRET, { algorithms: ['HS256'] });
    return typeof payload === 'object' && typeof payload.sub === 'string' ? payload.sub : null;
  } catch {
    return null;
  }
}

export function cookieOptions() {
  const env = getEnv();
  return {
    httpOnly: true,
    sameSite: 'lax' as const,
    secure: env.NODE_ENV === 'production',
    path: '/',
    maxAge: Math.round(env.SESSION_HOURS * 3600 * 1000),
  };
}
