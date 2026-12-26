import mongoose from 'mongoose';
import { EnvError, getEnv } from './config/env';
import { startServer } from './server';
import { startWorker, type RunningWorker } from './worker';

async function main(): Promise<void> {
  const env = getEnv();
  await mongoose.connect(env.MONGODB_URI);
  // Does not listen until the indexes the business rules rely on exist; throws if they cannot be built.
  const server = await startServer(env.PORT);
  console.log(`Lapse server listening on port ${env.PORT}`);

  let worker: RunningWorker | undefined;
  if (env.WORKER_ENABLED) {
    worker = startWorker(env);
  } else {
    console.warn('WORKER_ENABLED is false: nothing will be granted, expired or revoked automatically.');
  }

  // Finish the tick in progress before exiting, so a request is not left half-processed
  // when the stop was planned. (A crash is still recovered from, via the leases.)
  let shuttingDown = false;
  const shutdown = (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`${signal} received, shutting down`);
    void (async () => {
      await worker?.stop();
      server.close();
      await mongoose.disconnect();
      process.exit(0);
    })();
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

main().catch((err: unknown) => {
  if (err instanceof EnvError) {
    console.error(err.message);
  } else {
    console.error('Failed to start:', err);
  }
  process.exit(1);
});
