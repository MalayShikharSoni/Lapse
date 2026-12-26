import mongoose from 'mongoose';
import { z } from 'zod';
import { getEnv } from '../config/env';
import { ensureIndexes } from '../db/ensureIndexes';
import { DEMO_USERS, seedDemoUsers } from '../services/seedService';

const seedEnv = z.object({
  DEMO_PASSWORD: z.string().min(8, 'DEMO_PASSWORD must be at least 8 characters'),
});

async function main(): Promise<void> {
  const parsed = seedEnv.safeParse(process.env);
  if (!parsed.success) {
    throw new Error(
      `Invalid seed configuration:\n${parsed.error.issues.map((i) => `  - ${i.path.join('.')}: ${i.message}`).join('\n')}`,
    );
  }
  await mongoose.connect(getEnv().MONGODB_URI);
  await ensureIndexes();
  const results = await seedDemoUsers(parsed.data.DEMO_PASSWORD);
  for (const user of DEMO_USERS) {
    console.log(`${user.email} (${user.role}): ${results[user.email]}`);
  }
}

main()
  .catch((err: unknown) => {
    console.error(err instanceof Error ? err.message : err);
    process.exitCode = 1;
  })
  .finally(() => mongoose.disconnect());
