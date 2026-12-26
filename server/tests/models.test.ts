import mongoose from 'mongoose';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AccessRequest, AuditEvent, Resource, User, runAsTransition } from '../src/models';
import { clearTestDb, startTestDb, stopTestDb } from './helpers/db';

function requestFor(targetKey: string, overrides: Record<string, unknown> = {}) {
  return {
    requester: new mongoose.Types.ObjectId(),
    resource: new mongoose.Types.ObjectId(),
    resourceSnapshot: { name: 'Repo', provider: 'simulated', providerConfig: {} },
    reason: 'need it',
    durationMinutes: 60,
    targetKey,
    ...overrides,
  };
}

describe('models', () => {
  beforeAll(async () => {
    await startTestDb();
    // Indexes are built asynchronously; wait so uniqueness is enforced in the tests.
    await Promise.all([User.init(), Resource.init(), AccessRequest.init(), AuditEvent.init()]);
  });
  afterAll(stopTestDb);
  beforeEach(clearTestDb);

  describe('AccessRequest one-open-request-per-target index', () => {
    it('rejects a second open request for the same target', async () => {
      await AccessRequest.create(requestFor('simulated:r/u'));
      await expect(AccessRequest.create(requestFor('simulated:r/u'))).rejects.toMatchObject({ code: 11000 });
    });

    it('allows different targets side by side', async () => {
      await AccessRequest.create(requestFor('simulated:r/u1'));
      await expect(AccessRequest.create(requestFor('simulated:r/u2'))).resolves.toBeDefined();
    });

    it('does not count terminal requests', async () => {
      for (const status of ['rejected', 'cancelled', 'expired', 'revoked']) {
        await AccessRequest.create(requestFor('simulated:r/u', { status }));
      }
      // Four closed rows with the same key, and a new open one is still fine.
      await expect(AccessRequest.create(requestFor('simulated:r/u'))).resolves.toBeDefined();
      expect(await AccessRequest.countDocuments({ targetKey: 'simulated:r/u' })).toBe(5);
    });

    it('blocks a new request while the old one is in any open status', async () => {
      const openStatuses = [
        'pending',
        'provisioning',
        'awaiting_acceptance',
        'grant_failed',
        'active',
        'revoking',
        'revocation_failed',
      ];
      for (const status of openStatuses) {
        await clearTestDb();
        await AccessRequest.create(requestFor('simulated:r/u', { status }));
        await expect(AccessRequest.create(requestFor('simulated:r/u')), status).rejects.toMatchObject({
          code: 11000,
        });
      }
    });

    it('lets exactly one of two concurrent creates win', async () => {
      const results = await Promise.allSettled([
        AccessRequest.create(requestFor('simulated:r/u')),
        AccessRequest.create(requestFor('simulated:r/u')),
      ]);
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      expect(results.filter((r) => r.status === 'rejected')).toHaveLength(1);
    });

    it('frees the target once an atomic update closes the request', async () => {
      const first = await AccessRequest.create(requestFor('simulated:r/u'));
      await runAsTransition(() =>
        AccessRequest.findOneAndUpdate({ _id: first._id, status: 'pending' }, { status: 'rejected', isOpen: false }),
      );
      await expect(AccessRequest.create(requestFor('simulated:r/u'))).resolves.toBeDefined();
    });
  });

  describe('AccessRequest isOpen', () => {
    it('defaults to pending and open', async () => {
      const doc = await AccessRequest.create(requestFor('k1'));
      expect(doc.status).toBe('pending');
      expect(doc.isOpen).toBe(true);
      expect(doc.needsAttention).toBe(false);
      expect(doc.events).toHaveLength(0);
    });

    it('derives isOpen from status on create, ignoring a wrong value', async () => {
      const closed = await AccessRequest.create(requestFor('k2', { status: 'revoked', isOpen: true }));
      expect(closed.isOpen).toBe(false);
      const open = await AccessRequest.create(requestFor('k3', { status: 'active', isOpen: false }));
      expect(open.isOpen).toBe(true);
    });

    it('rejects an unknown status', async () => {
      await expect(AccessRequest.create(requestFor('k4', { status: 'nonsense' }))).rejects.toThrow();
    });
  });

  describe('AccessRequest events', () => {
    it('can be pushed in the same atomic update as the status change', async () => {
      const doc = await AccessRequest.create(requestFor('k5'));
      const updated = await runAsTransition(() =>
        AccessRequest.findOneAndUpdate(
          { _id: doc._id, status: 'pending' },
          {
            $set: { status: 'provisioning', isOpen: true },
            $push: {
              events: {
                at: new Date(),
                actor: { kind: 'system' },
                action: 'approve',
                fromStatus: 'pending',
                toStatus: 'provisioning',
                meta: {},
              },
            },
          },
          { new: true },
        ),
      );
      expect(updated?.status).toBe('provisioning');
      expect(updated?.events).toHaveLength(1);
      expect(updated?.events[0]?.toStatus).toBe('provisioning');
    });

    it('does not apply when the expected status no longer matches', async () => {
      const doc = await AccessRequest.create(requestFor('k6', { status: 'rejected' }));
      const updated = await runAsTransition(() =>
        AccessRequest.findOneAndUpdate(
          { _id: doc._id, status: 'pending' },
          { $set: { status: 'provisioning' }, $push: { events: { action: 'approve', actor: { kind: 'system' } } } },
          { new: true },
        ),
      );
      expect(updated).toBeNull();
      const stored = await AccessRequest.findById(doc._id);
      expect(stored?.status).toBe('rejected');
      expect(stored?.events).toHaveLength(0);
    });
  });

  describe('User', () => {
    const base = { passwordHash: 'x', name: 'Ann' };

    it('defaults to an enabled requester and lowercases the email', async () => {
      const user = await User.create({ ...base, email: 'Ann@Example.COM' });
      expect(user.email).toBe('ann@example.com');
      expect(user.role).toBe('requester');
      expect(user.isDisabled).toBe(false);
    });

    it('enforces a unique email', async () => {
      await User.create({ ...base, email: 'a@example.com' });
      await expect(User.create({ ...base, email: 'A@example.com' })).rejects.toMatchObject({ code: 11000 });
    });

    it('rejects an unknown role', async () => {
      await expect(User.create({ ...base, email: 'b@example.com', role: 'root' })).rejects.toThrow();
    });

    it('never serialises the password hash', async () => {
      const user = await User.create({ ...base, email: 'c@example.com' });
      expect(JSON.parse(JSON.stringify(user))).not.toHaveProperty('passwordHash');
    });
  });

  describe('Resource', () => {
    it('stores provider config and defaults to active', async () => {
      const resource = await Resource.create({
        name: 'Repo',
        maxDurationMinutes: 120,
        provider: 'github',
        providerConfig: { owner: 'acme', repo: 'r', permission: 'push' },
      });
      expect(resource.isActive).toBe(true);
      expect(resource.providerConfig).toMatchObject({ owner: 'acme' });
    });

    it('enforces unique names and a known provider', async () => {
      await Resource.create({ name: 'Repo', maxDurationMinutes: 60, provider: 'simulated' });
      await expect(
        Resource.create({ name: 'Repo', maxDurationMinutes: 60, provider: 'simulated' }),
      ).rejects.toMatchObject({ code: 11000 });
      await expect(Resource.create({ name: 'Other', maxDurationMinutes: 60, provider: 'aws' })).rejects.toThrow();
    });
  });

  describe('AuditEvent', () => {
    it('stores a non-request event', async () => {
      const event = await AuditEvent.create({
        actor: { kind: 'system' },
        action: 'role_changed',
        entityType: 'user',
        entityId: 'abc',
        meta: { from: 'requester', to: 'approver' },
      });
      expect(event.at).toBeInstanceOf(Date);
    });
  });
});
