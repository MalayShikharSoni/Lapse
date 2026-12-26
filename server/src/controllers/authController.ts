import type { Request, Response } from 'express';
import { HttpError } from '../middleware/errorHandler';
import { loginThrottle } from '../middleware/loginThrottle';
import { User } from '../models';
import { COOKIE_NAME, cookieOptions, login, signToken, signup } from '../services/authService';
import type { LoginInput, SignupInput } from '../validation/auth';
import { toUserDto } from './dto';

export async function signupHandler(req: Request, res: Response): Promise<void> {
  const user = await signup(req.body as SignupInput);
  res.cookie(COOKIE_NAME, signToken(user.id as string), cookieOptions());
  res.status(201).json({ user: toUserDto(user) });
}

export async function loginHandler(req: Request, res: Response): Promise<void> {
  const input = req.body as LoginInput;
  const key = `${req.ip ?? 'unknown'}|${input.email}`;

  const state = loginThrottle.check(key);
  if (state.blocked) {
    res.setHeader('Retry-After', String(state.retryAfterSeconds));
    throw new HttpError(429, 'too_many_attempts', 'Too many failed attempts. Try again later.');
  }

  try {
    const user = await login(input);
    loginThrottle.reset(key);
    res.cookie(COOKIE_NAME, signToken(user.id as string), cookieOptions());
    res.json({ user: toUserDto(user) });
  } catch (err) {
    if (err instanceof HttpError && err.code === 'invalid_credentials') loginThrottle.fail(key);
    throw err;
  }
}

export function logoutHandler(_req: Request, res: Response): void {
  const { maxAge: _maxAge, ...options } = cookieOptions();
  res.clearCookie(COOKIE_NAME, options);
  res.status(204).end();
}

export async function meHandler(req: Request, res: Response): Promise<void> {
  // authenticate already loaded the user from the database; load the full record for the DTO.
  const user = await User.findById(req.user?.id);
  if (!user) throw new HttpError(401, 'unauthenticated', 'Please sign in');
  res.json({ user: toUserDto(user) });
}
