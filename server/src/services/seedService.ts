import bcrypt from 'bcryptjs';
import { getEnv } from '../config/env';
import type { Role } from '../domain/roles';
import { User } from '../models';
import { recordAudit } from './auditService';

export type SeedResult = 'created' | 'exists' | 'restored';

async function createIfMissing(input: {
  email: string;
  name: string;
  password: string;
  role: Role;
  githubUsername?: string;
}): Promise<SeedResult> {
  const email = input.email.trim().toLowerCase();
  if (await User.exists({ email })) return 'exists';
  await User.create({
    email,
    name: input.name,
    role: input.role,
    passwordHash: await bcrypt.hash(input.password, getEnv().BCRYPT_ROUNDS),
    ...(input.githubUsername ? { githubUsername: input.githubUsername } : {}),
  });
  return 'created';
}

/**
 * Creates the first admin, or recovers from having none.
 *
 * - No user with that email: create an enabled admin.
 * - The user exists and some OTHER enabled admin exists: nothing changes.
 * - The user exists and NO enabled admin exists anywhere (for example after a
 *   crash in the middle of a demotion): make that account an enabled admin
 *   again. Its password, name and everything else stay exactly as they were.
 */
export async function seedAdmin(input: { email: string; password: string; name: string }): Promise<SeedResult> {
  const email = input.email.trim().toLowerCase();
  const existing = await User.findOne({ email });
  if (!existing) return createIfMissing({ ...input, role: 'admin' });

  if (await User.exists({ role: 'admin', isDisabled: false })) return 'exists';

  const restored = await User.findOneAndUpdate(
    { _id: existing._id },
    { $set: { role: 'admin', isDisabled: false } },
    { new: false },
  );
  await recordAudit({
    actor: { kind: 'system' },
    action: 'admin_restored',
    entityType: 'user',
    entityId: existing.id as string,
    meta: { previousRole: restored?.role, wasDisabled: restored?.isDisabled },
  });
  return 'restored';
}

export const DEMO_USERS: ReadonlyArray<{ email: string; name: string; role: Role }> = [
  { email: 'requester@lapse.test', name: 'Demo Requester', role: 'requester' },
  { email: 'requester2@lapse.test', name: 'Demo Requester Two', role: 'requester' },
  { email: 'approver@lapse.test', name: 'Demo Approver', role: 'approver' },
];

/** Demo accounts for local use. Refuses to run in production. */
export async function seedDemoUsers(password: string): Promise<Record<string, SeedResult>> {
  if (getEnv().NODE_ENV === 'production') {
    throw new Error('Refusing to create demo users when NODE_ENV is production');
  }
  const results: Record<string, SeedResult> = {};
  for (const user of DEMO_USERS) {
    results[user.email] = await createIfMissing({ ...user, password });
  }
  return results;
}
