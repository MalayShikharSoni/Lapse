import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { getEnv, resetEnvCache } from '../src/config/env';
import { loginThrottle } from '../src/middleware/loginThrottle';
import { AccessRequest, AuditEvent, Resource, SimulatedGrant, User } from '../src/models';
import { getProvider, resetProviders } from '../src/providers/registry';
import { SimulatedProvider } from '../src/providers/simulatedProvider';
import { clearTestDb, startTestDb, stopTestDb } from './helpers/db';
import { makeUser, signedInAgent } from './helpers/factories';
import { makeWorld } from './helpers/worker';

/**
 * The whole story end to end through the real HTTP API, with the worker driven by a clock
 * the test moves by hand. This is the same sequence as watching a one-minute grant by hand.
 */
describe('a one-minute grant, start to finish', () => {
  beforeAll(async () => {
    await startTestDb();
    await Promise.all([User.init(), Resource.init(), AccessRequest.init(), AuditEvent.init(), SimulatedGrant.init()]);
  });
  afterAll(stopTestDb);
  beforeEach(async () => {
    await clearTestDb();
    loginThrottle.clear();
  });

  it('is requested, approved, granted, expires after one minute, and the target can be requested again', async () => {
    const admin = await signedInAgent((await makeUser({ role: 'admin' })).email);
    const approver = await signedInAgent((await makeUser({ role: 'approver' })).email);
    const requesterUser = await makeUser();
    const requester = await signedInAgent(requesterUser.email);
    const w = makeWorld();

    const resource = (
      await admin.post('/api/resources').send({ name: 'Demo resource', provider: 'simulated', maxDurationMinutes: 5 })
    ).body.resource;
    const created = await requester.post('/api/requests').send({ resourceId: resource.id, reason: 'demo', durationMinutes: 1 });
    expect(created.status).toBe(201);
    const id = created.body.request.id as string;
    const targetKey = `simulated:${resource.id}/${requesterUser.id}`;

    // Nothing happens until it is approved.
    await w.tick();
    expect((await requester.get(`/api/requests/${id}`)).body.request.status).toBe('pending');

    // Approved: the worker grants it on its next tick.
    expect((await approver.post(`/api/requests/${id}/approve`).send({ note: 'ok' })).body.request.status).toBe('provisioning');
    await w.tick();
    let request = (await requester.get(`/api/requests/${id}`)).body.request;
    expect(request.status).toBe('active');
    expect(new Date(request.expiresAt).getTime() - new Date(request.activatedAt).getTime()).toBe(60_000);
    expect(await w.provider.hasAccess(targetKey)).toBe(true);

    // 59 seconds in: still active. At 60 seconds: ended by the system.
    w.clock.advance(59_000);
    await w.tick();
    expect((await requester.get(`/api/requests/${id}`)).body.request.status).toBe('active');
    w.clock.advance(1_000);
    await w.tick();

    request = (await requester.get(`/api/requests/${id}`)).body.request;
    expect(request).toMatchObject({ status: 'expired', isOpen: false, endReason: 'access expired', endedBy: { kind: 'system' } });
    expect(await w.provider.hasAccess(targetKey)).toBe(false);
    expect(request.events.map((e: { action: string }) => e.action)).toEqual([
      'create',
      'approve',
      'grant_succeeded',
      'expire',
      'revoke_completed',
    ]);

    // The same person can ask again.
    expect((await requester.post('/api/requests').send({ resourceId: resource.id, reason: 'again', durationMinutes: 1 })).status).toBe(201);
  });

  it('shows a request whose revoke keeps failing as needing attention, until it works', async () => {
    const approverUser = await makeUser({ role: 'approver' });
    const approver = await signedInAgent(approverUser.email);
    const requester = await signedInAgent((await makeUser()).email);
    const admin = await signedInAgent((await makeUser({ role: 'admin' })).email);
    const w = makeWorld();
    w.provider.failAlways('revoke');

    const resource = (await admin.post('/api/resources').send({ name: 'Flaky', provider: 'simulated', maxDurationMinutes: 5 })).body.resource;
    const id = (await requester.post('/api/requests').send({ resourceId: resource.id, reason: 'demo', durationMinutes: 1 })).body.request.id;
    await approver.post(`/api/requests/${id}/approve`).send({});
    await w.tick();
    w.clock.advance(60_000);
    for (let i = 0; i < 5; i += 1) {
      await w.tick();
      w.clock.advance(60_000);
    }

    const flagged = await approver.get('/api/requests?scope=all&needsAttention=true');
    expect(flagged.body.requests.map((r: { id: string }) => r.id)).toEqual([id]);
    expect(flagged.body.requests[0]).toMatchObject({ status: 'revocation_failed', needsAttention: true, lastError: 'Simulated revoke failure' });
    // The requester sees the status and the flag, but not the provider's error text.
    const mine = (await requester.get(`/api/requests/${id}`)).body.request;
    expect(mine).toMatchObject({ status: 'revocation_failed', needsAttention: true, lastError: null });

    w.provider.failAlways('revoke', false);
    await w.tick();
    expect((await approver.get(`/api/requests/${id}`)).body.request).toMatchObject({ status: 'expired', needsAttention: false });
    expect((await approver.get('/api/requests?scope=all&needsAttention=true')).body.requests).toEqual([]);
  });
});

describe('the development-only "simulated revoke fails" switch', () => {
  const saved = { ...process.env };
  // The simulated provider keeps its "outside world" in Mongo, so a real revoke needs a database.
  beforeAll(async () => {
    await startTestDb();
    await SimulatedGrant.init();
  });
  afterAll(async () => {
    process.env = saved;
    resetEnvCache();
    resetProviders();
    await stopTestDb();
  });

  function setEnv(values: Record<string, string>) {
    process.env = { ...saved, ...values };
    resetEnvCache();
    resetProviders();
  }

  it('makes the registry simulated provider fail every revoke in development', async () => {
    setEnv({ NODE_ENV: 'development', SIMULATED_REVOKE_FAILS: 'true' });
    expect(getEnv().SIMULATED_REVOKE_FAILS).toBe(true);
    const provider = getProvider('simulated') as SimulatedProvider;
    const target = { requestId: 'r', targetKey: 'simulated:x/y', provider: 'simulated' as const, providerConfig: {} };
    await expect(provider.revoke(target)).rejects.toThrow('Simulated revoke failure');
    await expect(provider.revoke(target)).rejects.toThrow('Simulated revoke failure');
  });

  it('does nothing when it is not set', async () => {
    setEnv({ NODE_ENV: 'development' });
    const provider = getProvider('simulated');
    await expect(provider.revoke({ requestId: 'r', targetKey: 'simulated:x/y', provider: 'simulated', providerConfig: {} })).resolves.toBeUndefined();
  });

  it('does not work in production: the configuration is refused before anything can run', () => {
    setEnv({ NODE_ENV: 'production', SIMULATED_REVOKE_FAILS: 'true' });
    expect(() => getEnv()).toThrow(/SIMULATED_REVOKE_FAILS.*development only/);
  });
});
