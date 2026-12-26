import fs from 'node:fs';
import path from 'node:path';
import type { Server } from 'node:http';
import { createApp, DEFAULT_CLIENT_DIR } from './app';
import { getEnv } from './config/env';
import { ensureIndexes } from './db/ensureIndexes';

/**
 * In production the built React app is served by this server. Refuses to start without it, since a
 * server that answers /api but shows nothing at / is a broken deploy that looks healthy.
 */
function clientDirFor(nodeEnv: string): string | undefined {
  if (nodeEnv !== 'production') return undefined;
  if (!fs.existsSync(path.join(DEFAULT_CLIENT_DIR, 'index.html'))) {
    throw new Error(`The built web app was not found at ${DEFAULT_CLIENT_DIR}. Run "npm run build" before starting.`);
  }
  return DEFAULT_CLIENT_DIR;
}

/**
 * Starts accepting requests, but only after the database indexes exist.
 * Assumes mongoose is already connected. Rejects (nothing is listening) if an
 * index cannot be built, so the process can exit instead of running without
 * the one-open-request-per-target rule.
 */
export async function startServer(port: number): Promise<Server> {
  const clientDir = clientDirFor(getEnv().NODE_ENV);
  await ensureIndexes();
  const app = createApp({ clientDir });
  return new Promise<Server>((resolve, reject) => {
    const server = app.listen(port, () => resolve(server));
    server.once('error', reject);
  });
}
