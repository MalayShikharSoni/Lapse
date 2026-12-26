import mongoose from 'mongoose';
import { z } from 'zod';
import { getEnv } from '../config/env';
import { ensureIndexes } from '../db/ensureIndexes';
import { seedAdmin } from '../services/seedService';

const seedEnv = z.object({
  ADMIN_EMAIL: z.string().trim().toLowerCase().email(),
  ADMIN_PASSWORD: z.string().min(12, 'ADMIN_PASSWORD must be at least 12 characters'),
  ADMIN_NAME: z.string().trim().min(1).default('Admin'),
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
  const result = await seedAdmin({
    email: parsed.data.ADMIN_EMAIL,
    password: parsed.data.ADMIN_PASSWORD,
    name: parsed.data.ADMIN_NAME,
  });
  const email = parsed.data.ADMIN_EMAIL;
  const messages = {
    created: `Created admin ${email}`,
    restored: `There was no enabled admin: restored ${email} as an enabled admin (password unchanged)`,
    exists: `A user with email ${email} already exists and an enabled admin is present; nothing changed`,
  } as const;
  console.log(messages[result]);
}

main()
  .catch((err: unknown) => {
    console.error(err instanceof Error ? err.message : err);
    process.exitCode = 1;
  })
  .finally(() => mongoose.disconnect());
