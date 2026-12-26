import bcrypt from 'bcryptjs';
import { getEnv } from '../config/env';
import type { Role } from '../domain/roles';
import { Resource, User } from '../models';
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

/** What a live site gets: one requester and one approver. Never an admin. */
export const PRODUCTION_DEMO_USERS = DEMO_USERS.filter((u) => u.email === 'requester@lapse.test' || u.email === 'approver@lapse.test');

export const PRODUCTION_DEMO_RESOURCES: ReadonlyArray<{ name: string; description: string; maxDurationMinutes: number }> = [
  { name: 'Demo server logs', description: 'A practice resource. Nothing real is changed when access is granted or removed.', maxDurationMinutes: 120 },
  { name: 'Demo staging database', description: 'A practice resource. Nothing real is changed when access is granted or removed.', maxDurationMinutes: 480 },
];

/**
 * Demo accounts. Refuses to run in production unless ALLOW_DEMO_SEED_IN_PRODUCTION is true, and then
 * creates only a requester and an approver (no admin) plus two simulated resources to ask for.
 * Returns one result per account, and per resource under the key "resource: <name>".
 */
export async function seedDemoUsers(password: string): Promise<Record<string, SeedResult>> {
  const env = getEnv();
  const production = env.NODE_ENV === 'production';
  if (production && !env.ALLOW_DEMO_SEED_IN_PRODUCTION) {
    throw new Error('Refusing to create demo users when NODE_ENV is production. Set ALLOW_DEMO_SEED_IN_PRODUCTION=true to allow it.');
  }
  const results: Record<string, SeedResult> = {};
  for (const user of production ? PRODUCTION_DEMO_USERS : DEMO_USERS) {
    results[user.email] = await createIfMissing({ ...user, password });
  }
  if (production) {
    for (const resource of PRODUCTION_DEMO_RESOURCES) {
      results[`resource: ${resource.name}`] = await createDemoResource(resource);
    }
  }
  return results;
}

async function createDemoResource(input: { name: string; description: string; maxDurationMinutes: number }): Promise<SeedResult> {
  if (await Resource.exists({ name: input.name })) return 'exists';
  const resource = await Resource.create({ ...input, provider: 'simulated', providerConfig: {} });
  await recordAudit({
    actor: { kind: 'system' },
    action: 'resource_created',
    entityType: 'resource',
    entityId: resource.id as string,
    meta: { name: resource.name, provider: resource.provider },
  });
  return 'created';
}
