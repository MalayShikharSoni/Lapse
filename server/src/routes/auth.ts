import { Router } from 'express';
import {
  loginHandler,
  logoutHandler,
  meHandler,
  signupHandler,
} from '../controllers/authController';
import { asyncHandler } from '../middleware/asyncHandler';
import { authenticate } from '../middleware/authenticate';
import { validate } from '../middleware/validate';
import { loginBody, signupBody } from '../validation/auth';

export const authRoutes = Router();

authRoutes.post('/signup', validate({ body: signupBody }), asyncHandler(signupHandler));
authRoutes.post('/login', validate({ body: loginBody }), asyncHandler(loginHandler));
authRoutes.post('/logout', logoutHandler);
authRoutes.get('/me', authenticate, asyncHandler(meHandler));
