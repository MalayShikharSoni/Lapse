import type { Server } from 'node:http';
import { createApp } from './app';
import { ensureIndexes } from './db/ensureIndexes';

/**
 * Starts accepting requests, but only after the database indexes exist.
 * Assumes mongoose is already connected. Rejects (nothing is listening) if an
 * index cannot be built, so the process can exit instead of running without
 * the one-open-request-per-target rule.
 */
export async function startServer(port: number): Promise<Server> {
  await ensureIndexes();
  const app = createApp();
  return new Promise<Server>((resolve, reject) => {
    const server = app.listen(port, () => resolve(server));
    server.once('error', reject);
  });
}
