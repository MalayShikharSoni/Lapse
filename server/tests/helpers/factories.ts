import bcrypt from 'bcryptjs';
import mongoose from 'mongoose';
import request from 'supertest';
import { createApp } from '../../src/app';
import type { Role } from '../../src/domain/roles';
import { AccessRequest, Resource, User } from '../../src/models';

export const PASSWORD = 'correct-horse-battery';

let counter = 0;

export async function makeUser(
  overrides: Partial<{ email: string; role: Role; isDisabled: boolean; name: string; githubUsername: string }> = {},
) {
  counter += 1;
  return User.create({
    email: overrides.email ?? `user${counter}@example.com`,
    name: overrides.name ?? `User ${counter}`,
    role: overrides.role ?? 'requester',
    isDisabled: overrides.isDisabled ?? false,
    passwordHash: await bcrypt.hash(PASSWORD, 4),
    ...(overrides.githubUsername ? { githubUsername: overrides.githubUsername } : {}),
  });
}

export async function makeResource(
  overrides: Partial<{
    name: string;
    provider: 'simulated' | 'github';
    providerConfig: Record<string, unknown>;
    maxDurationMinutes: number;
    isActive: boolean;
  }> = {},
) {
  counter += 1;
  const provider = overrides.provider ?? 'simulated';
  return Resource.create({
    name: overrides.name ?? `Resource ${counter}`,
    description: 'A test resource',
    maxDurationMinutes: overrides.maxDurationMinutes ?? 240,
    provider,
    providerConfig:
      overrides.providerConfig ??
      (provider === 'github' ? { owner: 'acme', repo: 'secret-repo', permission: 'push' } : {}),
    isActive: overrides.isActive ?? true,
  });
}

/** A Supertest agent that keeps the session cookie, signed in as this user. */
export async function signedInAgent(email: string) {
  const agent = request.agent(createApp());
  const res = await agent.post('/api/auth/login').send({ email, password: PASSWORD });
  if (res.status !== 200) throw new Error(`login failed: ${res.status} ${JSON.stringify(res.body)}`);
  return agent;
}

export async function makeRequest(
  requester: mongoose.Types.ObjectId | string,
  overrides: Record<string, unknown> = {},
) {
  counter += 1;
  return AccessRequest.create({
    requester,
    resource: new mongoose.Types.ObjectId(),
    resourceSnapshot: { name: 'Repo', provider: 'simulated', providerConfig: {} },
    reason: 'need it',
    durationMinutes: 60,
    targetKey: `simulated:r${counter}/${String(requester)}`,
    ...overrides,
  });
}
