import mongoose from 'mongoose';
import { EnvError, getEnv } from './config/env';
import { startServer } from './server';

async function main(): Promise<void> {
  const env = getEnv();
  await mongoose.connect(env.MONGODB_URI);
  // Does not listen until the indexes the business rules rely on exist; throws if they cannot be built.
  await startServer(env.PORT);
  console.log(`Lapse server listening on port ${env.PORT}`);
}

main().catch((err: unknown) => {
  if (err instanceof EnvError) {
    console.error(err.message);
  } else {
    console.error('Failed to start:', err);
  }
  process.exit(1);
});
