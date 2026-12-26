import cookieParser from 'cookie-parser';
import express, { type Express } from 'express';
import { errorHandler, notFound } from './middleware/errorHandler';
import { auditRoutes } from './routes/audit';
import { authRoutes } from './routes/auth';
import { healthRoutes } from './routes/health';
import { requestRoutes } from './routes/requests';
import { resourceRoutes } from './routes/resources';
import { userRoutes } from './routes/users';

/**
 * Builds the Express app without listening or connecting to a database, so
 * Supertest can drive it directly. Static serving of the built client is added
 * in the production step.
 */
export function createApp(): Express {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '100kb' }));
  app.use(cookieParser());

  app.use('/api/health', healthRoutes);
  app.use('/api/auth', authRoutes);
  app.use('/api/users', userRoutes);
  app.use('/api/resources', resourceRoutes);
  app.use('/api/requests', requestRoutes);
  app.use('/api/audit', auditRoutes);

  app.use('/api', notFound);
  app.use(errorHandler);
  return app;
}
