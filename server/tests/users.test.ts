import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app';
import { loginThrottle } from '../src/middleware/loginThrottle';
import { AccessRequest, AuditEvent, User } from '../src/models';
import { STATUSES, type Status } from '../src/domain/statuses';
import { sweepDisabledUsers } from '../src/services/disabledUserCleanup';
import { clearTestDb, startTestDb, stopTestDb } from './helpers/db';
import { PASSWORD, makeRequest, makeUser, signedInAgent } from './helpers/factories';

describe('users', () => {
  beforeAll(async () => {
    await startTestDb();
    await Promise.all([User.init(), AccessRequest.init(), AuditEvent.init()]);
  });
  afterAll(stopTestDb);
  beforeEach(async () => {
    await clearTestDb();
    loginThrottle.clear();
  });

  describe('permissions', () => {
    it('needs a signed-in user', async () => {
      expect((await request(createApp()).get('/api/users')).status).toBe(401);
    });

    it.each(['requester', 'approver'] as const)('refuses a %s on admin routes', async (role) => {
      const user = await makeUser({ role });
      const other = await makeUser();
      const agent = await signedInAgent(user.email);
      expect((await agent.get('/api/users')).status).toBe(403);
      expect((await agent.patch(`/api/users/${other.id}/role`).send({ role: 'admin' })).status).toBe(403);
      expect((await agent.patch(`/api/users/${other.id}`).send({ isDisabled: true })).status).toBe(403);
      expect((await User.findById(other._id))?.role).toBe('requester');
    });

    it('lets an admin list users without password hashes', async () => {
      const admin = await makeUser({ role: 'admin' });
      await makeUser();
      const res = await (await signedInAgent(admin.email)).get('/api/users');
      expect(res.status).toBe(200);
      expect(res.body.users).toHaveLength(2);
      expect(JSON.stringify(res.body)).not.toContain('passwordHash');
    });

    it('validates ids and bodies', async () => {
      const admin = await makeUser({ role: 'admin' });
      const agent = await signedInAgent(admin.email);
      expect((await agent.patch('/api/users/not-an-id/role').send({ role: 'admin' })).status).toBe(400);
      expect((await agent.patch(`/api/users/${admin.id}/role`).send({ role: 'root' })).status).toBe(400);
      expect((await agent.patch(`/api/users/${admin.id}`).send({ isDisabled: 'yes' })).status).toBe(400);
      expect((await agent.patch('/api/users/aaaaaaaaaaaaaaaaaaaaaaaa/role').send({ role: 'admin' })).status).toBe(404);
    });
  });

  describe('roles', () => {
    it('lets an admin change a role and records who did it', async () => {
      const admin = await makeUser({ role: 'admin' });
      const target = await makeUser();
      const agent = await signedInAgent(admin.email);
      const res = await agent.patch(`/api/users/${target.id}/role`).send({ role: 'approver' });
      expect(res.status).toBe(200);
      expect(res.body.user.role).toBe('approver');

      const events = await AuditEvent.find({ action: 'role_changed' });
      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({ entityId: target.id, meta: { from: 'requester', to: 'approver' } });
      expect(String(events[0]?.actor?.userId)).toBe(admin.id);
    });

    it('does nothing and writes no audit event when the role is unchanged', async () => {
      const admin = await makeUser({ role: 'admin' });
      const target = await makeUser();
      const agent = await signedInAgent(admin.email);
      expect((await agent.patch(`/api/users/${target.id}/role`).send({ role: 'requester' })).status).toBe(200);
      expect(await AuditEvent.countDocuments()).toBe(0);
    });

    it('refuses to demote the last admin', async () => {
      const admin = await makeUser({ role: 'admin' });
      const agent = await signedInAgent(admin.email);
      const res = await agent.patch(`/api/users/${admin.id}/role`).send({ role: 'requester' });
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('last_admin');
      expect((await User.findById(admin._id))?.role).toBe('admin');
      expect(await AuditEvent.countDocuments({ action: 'role_changed' })).toBe(0);
    });

    it('refuses the last admin BEFORE writing anything, so a crash cannot leave no admin', async () => {
      const admin = await makeUser({ role: 'admin' });
      const agent = await signedInAgent(admin.email);
      const before = await User.findById(admin._id);
      const write = vi.spyOn(User, 'findByIdAndUpdate');
      const updateOne = vi.spyOn(User, 'updateOne');
      try {
        const demote = await agent.patch(`/api/users/${admin.id}/role`).send({ role: 'requester' });
        const disable = await agent.patch(`/api/users/${admin.id}`).send({ isDisabled: true });
        expect(demote.status).toBe(409);
        expect(disable.status).toBe(409);
        expect(write).not.toHaveBeenCalled(); // no change was even attempted, so nothing to undo
        expect(updateOne).not.toHaveBeenCalled();
      } finally {
        write.mockRestore();
        updateOne.mockRestore();
      }
      const after = await User.findById(admin._id);
      expect(after?.updatedAt).toEqual(before?.updatedAt);
      expect(after).toMatchObject({ role: 'admin', isDisabled: false });
    });

    it('still undoes the change when the after-write recount finds no admin left', async () => {
      // Both pass the first check (each sees the other), so only the recount can save the system.
      const a = await makeUser({ role: 'admin' });
      const b = await makeUser({ role: 'admin' });
      const real = User.countDocuments.bind(User);
      let calls = 0;
      const count = vi.spyOn(User, 'countDocuments').mockImplementation(((...args: unknown[]) => {
        calls += 1;
        // First call is the pre-write check (others exist). Second is the recount: simulate the
        // other admin having been removed in the meantime.
        return calls === 2 ? Promise.resolve(0) : (real as (...a: unknown[]) => unknown)(...args);
      }) as never);
      try {
        const res = await (await signedInAgent(a.email)).patch(`/api/users/${a.id}/role`).send({ role: 'requester' });
        expect(res.status).toBe(409);
        expect(res.body.error.code).toBe('last_admin');
      } finally {
        count.mockRestore();
      }
      expect((await User.findById(a._id))?.role).toBe('admin'); // undone
      expect((await User.findById(b._id))?.role).toBe('admin');
    });

    it('allows demoting an admin when another enabled admin remains', async () => {
      const a = await makeUser({ role: 'admin' });
      const b = await makeUser({ role: 'admin' });
      const res = await (await signedInAgent(a.email)).patch(`/api/users/${b.id}/role`).send({ role: 'approver' });
      expect(res.status).toBe(200);
    });

    it('does not count a disabled admin as a remaining admin', async () => {
      const active = await makeUser({ role: 'admin' });
      await makeUser({ role: 'admin', isDisabled: true });
      const res = await (await signedInAgent(active.email)).patch(`/api/users/${active.id}/role`).send({ role: 'requester' });
      expect(res.status).toBe(409);
    });

    it('never leaves zero admins when two admins demote each other at the same moment', async () => {
      for (let round = 0; round < 5; round += 1) {
        await clearTestDb();
        const a = await makeUser({ role: 'admin' });
        const b = await makeUser({ role: 'admin' });
        const [agentA, agentB] = await Promise.all([signedInAgent(a.email), signedInAgent(b.email)]);
        await Promise.all([
          agentA.patch(`/api/users/${b.id}/role`).send({ role: 'requester' }),
          agentB.patch(`/api/users/${a.id}/role`).send({ role: 'requester' }),
        ]);
        expect(await User.countDocuments({ role: 'admin', isDisabled: false })).toBeGreaterThanOrEqual(1);
      }
    });
  });

  describe('disabling', () => {
    it('refuses to disable the last enabled admin', async () => {
      const admin = await makeUser({ role: 'admin' });
      const res = await (await signedInAgent(admin.email)).patch(`/api/users/${admin.id}`).send({ isDisabled: true });
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('last_admin');
      expect((await User.findById(admin._id))?.isDisabled).toBe(false);
    });

    it('never leaves zero enabled admins when two admins disable each other at the same moment', async () => {
      for (let round = 0; round < 5; round += 1) {
        await clearTestDb();
        const a = await makeUser({ role: 'admin' });
        const b = await makeUser({ role: 'admin' });
        const [agentA, agentB] = await Promise.all([signedInAgent(a.email), signedInAgent(b.email)]);
        await Promise.all([
          agentA.patch(`/api/users/${b.id}`).send({ isDisabled: true }),
          agentB.patch(`/api/users/${a.id}`).send({ isDisabled: true }),
        ]);
        expect(await User.countDocuments({ role: 'admin', isDisabled: false })).toBeGreaterThanOrEqual(1);
      }
    });

    it('blocks login and existing cookies for the disabled user', async () => {
      const admin = await makeUser({ role: 'admin' });
      const target = await makeUser();
      const targetAgent = await signedInAgent(target.email);
      expect((await targetAgent.get('/api/auth/me')).status).toBe(200);

      const res = await (await signedInAgent(admin.email)).patch(`/api/users/${target.id}`).send({ isDisabled: true });
      expect(res.status).toBe(200);
      expect(res.body.user.isDisabled).toBe(true);

      expect((await targetAgent.get('/api/auth/me')).status).toBe(401);
      const login = await request(createApp()).post('/api/auth/login').send({ email: target.email, password: PASSWORD });
      expect(login.status).toBe(403);
      expect(await AuditEvent.countDocuments({ action: 'user_disabled', entityId: target.id })).toBe(1);
    });

    it('cancels pending requests and starts revoking every other open one', async () => {
      const admin = await makeUser({ role: 'admin' });
      const target = await makeUser();
      const toRevoke: Status[] = ['provisioning', 'awaiting_acceptance', 'active', 'grant_failed', 'revocation_failed'];
      const made = {
        pending: await makeRequest(target._id, { status: 'pending' }),
        ...Object.fromEntries(
          await Promise.all(toRevoke.map(async (s) => [s, await makeRequest(target._id, { status: s })] as const)),
        ),
      };

      const res = await (await signedInAgent(admin.email)).patch(`/api/users/${target.id}`).send({ isDisabled: true });
      expect(res.status).toBe(200);

      const pending = await AccessRequest.findById(made.pending._id);
      expect(pending).toMatchObject({ status: 'cancelled', isOpen: false, endReason: 'user disabled' });
      expect(pending?.endedAt).toBeInstanceOf(Date);
      expect(pending?.endedBy?.kind).toBe('system');

      for (const status of toRevoke) {
        const doc = await AccessRequest.findById((made as Record<string, { _id: unknown }>)[status]?._id);
        expect(doc, status).toMatchObject({
          status: 'revoking',
          isOpen: true, // still open: Lapse has not confirmed anything is gone yet
          revokeIntent: 'revoke',
          endReason: 'user disabled',
        });
        expect(doc?.endedBy?.kind).toBe('system');
      }
    });

    it('records one history event per moved request, in the same update', async () => {
      const admin = await makeUser({ role: 'admin' });
      const target = await makeUser();
      const req = await makeRequest(target._id, { status: 'active' });
      await (await signedInAgent(admin.email)).patch(`/api/users/${target.id}`).send({ isDisabled: true });

      const doc = await AccessRequest.findById(req._id);
      expect(doc?.events).toHaveLength(1);
      expect(doc?.events[0]).toMatchObject({
        action: 'owner_disabled',
        fromStatus: 'active',
        toStatus: 'revoking',
        actor: { kind: 'system' },
        meta: { reason: 'user disabled' },
      });
    });

    it('leaves finished, already-revoking and other users requests alone', async () => {
      const admin = await makeUser({ role: 'admin' });
      const target = await makeUser();
      const bystander = await makeUser();
      const terminal = await Promise.all(
        ['rejected', 'cancelled', 'expired', 'revoked'].map((status) => makeRequest(target._id, { status })),
      );
      const revoking = await makeRequest(target._id, { status: 'revoking', revokeIntent: 'expiry' });
      const others = await makeRequest(bystander._id, { status: 'active' });

      await (await signedInAgent(admin.email)).patch(`/api/users/${target.id}`).send({ isDisabled: true });

      for (const doc of terminal) {
        const after = await AccessRequest.findById(doc._id);
        expect(after?.status).toBe(doc.status);
        expect(after?.events).toHaveLength(0);
      }
      const stillRevoking = await AccessRequest.findById(revoking._id);
      expect(stillRevoking).toMatchObject({ status: 'revoking', revokeIntent: 'expiry' }); // intent not overwritten
      expect(stillRevoking?.events).toHaveLength(0);
      expect((await AccessRequest.findById(others._id))?.status).toBe('active');
    });

    it('is safe to repeat: disabling twice does not double-process', async () => {
      const admin = await makeUser({ role: 'admin' });
      const target = await makeUser();
      const req = await makeRequest(target._id, { status: 'active' });
      const agent = await signedInAgent(admin.email);
      await agent.patch(`/api/users/${target.id}`).send({ isDisabled: true });
      const again = await agent.patch(`/api/users/${target.id}`).send({ isDisabled: true });
      expect(again.status).toBe(200);
      expect((await AccessRequest.findById(req._id))?.events).toHaveLength(1);
      expect(await AuditEvent.countDocuments({ action: 'user_disabled' })).toBe(1);
    });

    it('re-enabling restores login and does not touch requests', async () => {
      const admin = await makeUser({ role: 'admin' });
      const target = await makeUser();
      const req = await makeRequest(target._id, { status: 'pending' });
      const agent = await signedInAgent(admin.email);
      await agent.patch(`/api/users/${target.id}`).send({ isDisabled: true });
      const res = await agent.patch(`/api/users/${target.id}`).send({ isDisabled: false });
      expect(res.status).toBe(200);
      expect((await signedInAgent(target.email)).get).toBeDefined();
      expect((await AccessRequest.findById(req._id))?.status).toBe('cancelled'); // stays cancelled
      expect(await AuditEvent.countDocuments({ action: 'user_enabled' })).toBe(1);
    });

    it('finishes an interrupted disable: the sweep picks up what the crash left behind', async () => {
      const target = await makeUser();
      const bystander = await makeUser();
      const pending = await makeRequest(target._id, { status: 'pending' });
      const active = await makeRequest(target._id, { status: 'active' });
      const fine = await makeRequest(bystander._id, { status: 'active' });

      // Simulate a crash: the flag was set, the cleanup never ran.
      await User.updateOne({ _id: target._id }, { isDisabled: true });
      expect((await AccessRequest.findById(active._id))?.status).toBe('active');

      expect(await sweepDisabledUsers()).toBe(2);
      expect((await AccessRequest.findById(pending._id))?.status).toBe('cancelled');
      expect((await AccessRequest.findById(active._id))?.status).toBe('revoking');
      expect((await AccessRequest.findById(fine._id))?.status).toBe('active');

      // Nothing left to do on the next tick.
      expect(await sweepDisabledUsers()).toBe(0);
    });

    it('covers every status without error', async () => {
      const admin = await makeUser({ role: 'admin' });
      const target = await makeUser();
      for (const status of STATUSES) await makeRequest(target._id, { status });
      const res = await (await signedInAgent(admin.email)).patch(`/api/users/${target.id}`).send({ isDisabled: true });
      expect(res.status).toBe(200);
      const open = await AccessRequest.find({ requester: target._id, isOpen: true });
      expect(open.every((r) => r.status === 'revoking')).toBe(true);
    });
  });

  describe('own profile', () => {
    it('updates name and githubUsername', async () => {
      const user = await makeUser();
      const agent = await signedInAgent(user.email);
      const res = await agent.patch('/api/users/me').send({ name: 'Renamed', githubUsername: 'octo-cat' });
      expect(res.status).toBe(200);
      expect(res.body.user).toMatchObject({ name: 'Renamed', githubUsername: 'octo-cat' });
    });

    it('clears githubUsername with null or an empty string', async () => {
      const user = await makeUser({ githubUsername: 'octo-cat' });
      const agent = await signedInAgent(user.email);
      expect((await agent.patch('/api/users/me').send({ githubUsername: null })).body.user.githubUsername).toBeNull();
      await agent.patch('/api/users/me').send({ githubUsername: 'again' });
      expect((await agent.patch('/api/users/me').send({ githubUsername: '' })).body.user.githubUsername).toBeNull();
    });

    it.each(['-bad', 'bad-', 'has space', 'a--b', 'x'.repeat(40)])('rejects the GitHub username %j', async (githubUsername) => {
      const user = await makeUser();
      const res = await (await signedInAgent(user.email)).patch('/api/users/me').send({ githubUsername });
      expect(res.status).toBe(400);
    });

    it('cannot be used to change your own role', async () => {
      const user = await makeUser();
      const agent = await signedInAgent(user.email);
      const res = await agent.patch('/api/users/me').send({ role: 'admin', name: 'Sneaky' });
      expect(res.status).toBe(200);
      expect((await User.findById(user._id))?.role).toBe('requester');
    });

    it('rejects an empty update', async () => {
      const user = await makeUser();
      expect((await (await signedInAgent(user.email)).patch('/api/users/me').send({})).status).toBe(400);
    });
  });
});
