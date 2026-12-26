import path from 'node:path';
import cookieParser from 'cookie-parser';
import express, { type Express } from 'express';
import { getEnv, trustProxyHops } from './config/env';
import { errorHandler, notFound } from './middleware/errorHandler';
import { auditRoutes } from './routes/audit';
import { authRoutes } from './routes/auth';
import { healthRoutes } from './routes/health';
import { requestRoutes } from './routes/requests';
import { resourceRoutes } from './routes/resources';
import { userRoutes } from './routes/users';

export interface AppOptions {
  /** Folder holding the built React app (index.html and assets/). Omit to serve the API only. */
  clientDir?: string | undefined;
  /** Reverse proxies in front of the server. Defaults to the TRUST_PROXY_HOPS setting. */
  trustProxyHops?: number | undefined;
}

/** Where `npm run build` puts the React app, relative to both server/src and server/dist. */
export const DEFAULT_CLIENT_DIR = path.resolve(__dirname, '../../client/dist');

/**
 * Builds the Express app without listening or connecting to a database, so
 * Supertest can drive it directly.
 */
export function createApp(options: AppOptions = {}): Express {
  const app = express();
  app.disable('x-powered-by');
  // Behind the host's proxy the socket address is the proxy's, not the visitor's. With this set,
  // req.ip is the visitor's address, which the login throttle uses.
  app.set('trust proxy', options.trustProxyHops ?? trustProxyHops(getEnv()));
  app.use(express.json({ limit: '100kb' }));
  app.use(cookieParser());

  app.use('/api/health', healthRoutes);
  app.use('/api/auth', authRoutes);
  app.use('/api/users', userRoutes);
  app.use('/api/resources', resourceRoutes);
  app.use('/api/requests', requestRoutes);
  app.use('/api/audit', auditRoutes);

  // Anything else under /api is a JSON 404, never the web page.
  app.use('/api', notFound);

  if (options.clientDir) serveClient(app, options.clientDir);

  app.use(notFound);
  app.use(errorHandler);
  return app;
}

/** Serves the built React app. Any page address that is not a file gets index.html, so refreshing works. */
function serveClient(app: Express, clientDir: string): void {
  const indexFile = path.join(clientDir, 'index.html');

  // File names under /assets contain a hash of their content, so they can be kept for a year.
  app.use('/assets', express.static(path.join(clientDir, 'assets'), { immutable: true, maxAge: '1y', index: false }));
  app.use(express.static(clientDir, { index: false }));

  app.get('*', (req, res, next) => {
    // A missing file (/assets/old.js, /favicon.ico) is a real 404, not a page.
    if (path.extname(req.path)) return next();
    // The page must be fetched fresh, so a new release is picked up straight away.
    res.setHeader('Cache-Control', 'no-cache');
    res.sendFile(indexFile, (err) => (err ? next(err) : undefined));
  });
}
