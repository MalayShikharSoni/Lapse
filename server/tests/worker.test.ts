import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AccessRequest, AuditEvent, SimulatedGrant, User } from '../src/models';
import { SimulatedProvider } from '../src/providers/simulatedProvider';
import { CrashSignal, type Checkpoint } from '../src/worker/processor';
import { revokeBackoffMs } from '../src/worker/config';
import { retryRequest } from '../src/services/requestService';
import { transitionRequest } from '../src/services/requestTransition';
import { setDisabled } from '../src/services/userService';
import { clearTestDb, startTestDb, stopTestDb } from './helpers/db';
import { makeRequest, makeUser } from './helpers/factories';
import { BASE_CONFIG, makeClock, makeWorld, sleep } from './helpers/worker';

async function reload(id: unknown) {
  const doc = await AccessRequest.findById(id);
  if (!doc) throw new Error('request vanished');
  return doc;
}

const idOf = (doc: { _id: unknown }) => String(doc._id);

const staffActor = (user: { _id: unknown }) => ({
  actor: { kind: 'user' as const, role: 'approver' as const },
  actorUserId: idOf(user),
});

/** A request the worker has already granted: active, grantAttemptedAt set, access present. */
async function grantedRequest(
  world: { provider: SimulatedProvider; clock: { now: () => Date } },
  overrides: Record<string, unknown> = {},
  ownerId?: unknown,
) {
  const owner = ownerId ? { _id: ownerId } : await makeUser();
  const now = world.clock.now();
  const request = await makeRequest(owner._id as string, {
    status: 'active',
    grantAttemptedAt: now,
    activatedAt: now,
    expiresAt: new Date(now.getTime() + 60_000),
    ...overrides,
  });
  await world.provider.seedExistingAccess(request.targetKey);
  return request;
}

describe('worker', () => {
  beforeAll(async () => {
    await startTestDb();
    await Promise.all([User.init(), AccessRequest.init(), AuditEvent.init(), SimulatedGrant.init()]);
  });
  afterAll(stopTestDb);
  beforeEach(clearTestDb);

  // ------------------------------------------------------------------ granting
  describe('granting', () => {
    it('grants an approved request, starts the clock at that moment and clears the lease', async () => {
      const w = makeWorld();
      const owner = await makeUser();
      const request = await makeRequest(owner._id, { status: 'provisioning', durationMinutes: 30 });

      const summary = await w.tick();
      const doc = await reload(request._id);

      expect(summary.granted).toBe(1);
      expect(doc).toMatchObject({ status: 'active', isOpen: true, lockedUntil: null });
      expect(doc.activatedAt).toEqual(w.clock.now());
      expect(doc.expiresAt).toEqual(new Date(w.clock.now().getTime() + 30 * 60_000));
      expect(doc.grantAttemptedAt).toEqual(w.clock.now());
      expect(doc.attempts?.grant).toBe(1);
      expect(doc.providerGrantRef).toBeTruthy();
      expect(doc.events.at(-1)).toMatchObject({ action: 'grant_succeeded', fromStatus: 'provisioning', toStatus: 'active', actor: { kind: 'system' } });
      expect(await w.provider.hasAccess(doc.targetKey)).toBe(true);
      expect(w.provider.calls.grant).toBe(1);
    });

    it('does nothing for requests that are not provisioning', async () => {
      const w = makeWorld();
      const owner = await makeUser();
      await makeRequest(owner._id, { status: 'pending' });
      await makeRequest(owner._id, { status: 'rejected' });
      const summary = await w.tick();
      expect(Object.values(summary).every((n) => n === 0)).toBe(true);
      expect(w.provider.calls.grant).toBe(0);
    });

    it('does not grant when a provider error occurs: grant_failed, with the reason, and a retry works', async () => {
      const w = makeWorld();
      const owner = await makeUser();
      const request = await makeRequest(owner._id, { status: 'provisioning' });
      w.provider.failNext('grant');

      await w.tick();
      let doc = await reload(request._id);
      expect(doc).toMatchObject({ status: 'grant_failed', isOpen: true, failureReason: 'Simulated grant failure', lockedUntil: null });
      expect(doc.grantAttemptedAt).toBeInstanceOf(Date); // it may have worked: Lapse must remember it tried

      // An approver retries: back to provisioning, grantAttemptedAt kept, and this time it works.
      const approver = await makeUser({ role: 'approver' });
      await retryRequest({ id: idOf(approver), email: approver.email, name: approver.name, role: 'approver' }, doc.id as string);
      await w.tick();
      doc = await reload(request._id);
      expect(doc.status).toBe('active');
      expect(doc.attempts?.grant).toBe(1); // retry reset the counter, then one attempt
      expect(w.provider.calls.grant).toBe(2);
    });

    it('gives up cleanly when the provider hangs, and cleans up if the grant lands late', async () => {
      class SlowGrant extends SimulatedProvider {
        override async grant(target: Parameters<SimulatedProvider['grant']>[0]) {
          await sleep(150);
          return super.grant(target);
        }
      }
      const w = makeWorld({ provider: new SlowGrant(), config: { providerTimeoutMs: 40 } });
      const owner = await makeUser();
      const request = await makeRequest(owner._id, { status: 'provisioning' });

      await w.tick();
      const doc = await reload(request._id);
      expect(doc.status).toBe('grant_failed');
      expect(doc.failureReason).toMatch(/timed out/);

      await sleep(250); // the grant lands after the worker gave up
      expect(await w.provider.hasAccess(doc.targetKey)).toBe(true);

      // Closing it goes through revoking, and because grantAttemptedAt is set, revoke() runs.
      const approver = await makeUser({ role: 'approver' });
      await transitionRequest({ requestId: doc.id as string, action: 'revoke', ...staffActor(approver) });
      await w.tick();
      expect(w.provider.calls.revoke).toBe(2); // once when giving up, once when closing
      expect(await w.provider.hasAccess(doc.targetKey)).toBe(false);
      expect((await reload(request._id)).status).toBe('revoked');
    });

    it.each(['revoked', 'its owner is disabled'])(
      'grants nothing if the request is %s while the worker is checking the provider',
      async (how) => {
        const owner = await makeUser();
        const approver = await makeUser({ role: 'approver' });
        const request = await makeRequest(owner._id, { status: 'provisioning' });
        const w = makeWorld({
          checkpoint: async (point: Checkpoint) => {
            if (point !== 'after_check') return;
            await transitionRequest(
              how === 'revoked'
                ? { requestId: request.id as string, action: 'revoke', ...staffActor(approver) }
                : { requestId: request.id as string, action: 'owner_disabled', actor: { kind: 'system' } },
            );
          },
        });

        await w.tick();
        const doc = await reload(request._id);
        expect(doc.status).toBe('revoked');
        expect(w.provider.calls.grant).toBe(0);
        expect(await w.provider.hasAccess(doc.targetKey)).toBe(false);
      },
    );

    /** The grant takes effect, but the answer never arrives. */
    class LostReply extends SimulatedProvider {
      override async grant(target: Parameters<SimulatedProvider['grant']>[0]): Promise<never> {
        await super.grant(target);
        throw new Error('socket hang up');
      }
    }

    it('removes what a failed grant may have created before parking it in grant_failed', async () => {
      const w = makeWorld({ provider: new LostReply() });
      const owner = await makeUser();
      const request = await makeRequest(owner._id, { status: 'provisioning' });

      await w.tick();
      const doc = await reload(request._id);
      expect(doc.status).toBe('grant_failed');
      expect(await w.provider.hasAccess(doc.targetKey)).toBe(false);
    });

    it('keeps retrying the removal if that cleanup fails too', async () => {
      const w = makeWorld({ provider: new LostReply().failNext('revoke', 2) });
      const owner = await makeUser();
      const request = await makeRequest(owner._id, { status: 'provisioning' });

      await w.tick();
      let doc = await reload(request._id);
      expect(doc.status).toBe('revocation_failed');
      expect(await w.provider.hasAccess(doc.targetKey)).toBe(true);

      w.clock.advance(BASE_CONFIG.revokeBackoffCapMs);
      await w.tick();
      doc = await reload(request._id);
      expect(doc.status).toBe('revoked');
      expect(await w.provider.hasAccess(doc.targetKey)).toBe(false);
    });

    it('lets only one of two workers grant the same request', async () => {
      class SlowGrant extends SimulatedProvider {
        override async grant(target: Parameters<SimulatedProvider['grant']>[0]) {
          await sleep(100);
          return super.grant(target);
        }
      }
      const provider = new SlowGrant();
      const clock = makeClock();
      const a = makeWorld({ provider, clock });
      const b = makeWorld({ provider, clock });
      const owner = await makeUser();
      const request = await makeRequest(owner._id, { status: 'provisioning' });

      await Promise.all([a.tick(), b.tick()]);
      expect(provider.calls.grant).toBe(1);
      expect((await reload(request._id)).status).toBe('active');
      expect((await reload(request._id)).events.filter((e) => e.action === 'grant_succeeded')).toHaveLength(1);
    });

    it('does not take over a request while another worker holds a live lease', async () => {
      const w = makeWorld();
      const owner = await makeUser();
      const request = await makeRequest(owner._id, {
        status: 'provisioning',
        lockedUntil: new Date(w.clock.now().getTime() + 5_000),
      });
      await w.tick();
      expect(w.provider.calls.grant).toBe(0);
      w.clock.advance(5_001);
      await w.tick();
      expect((await reload(request._id)).status).toBe('active');
    });
  });

  // ------------------------------------------------------------------ crash safety
  describe('a crash at any point during a grant', () => {
    const points: Array<{ point: Checkpoint; attemptSaved: boolean; providerGranted: boolean }> = [
      { point: 'before_check', attemptSaved: false, providerGranted: false },
      { point: 'after_check', attemptSaved: false, providerGranted: false },
      { point: 'after_attempt_saved', attemptSaved: true, providerGranted: false },
      { point: 'after_provider_grant', attemptSaved: true, providerGranted: true },
    ];

    it.each(points)('recovers after a crash at $point', async ({ point, attemptSaved, providerGranted }) => {
      const provider = new SimulatedProvider();
      const clock = makeClock();
      let armed = true;
      const crashing = makeWorld({
        provider,
        clock,
        checkpoint: (p) => {
          if (armed && p === point) {
            armed = false;
            throw new CrashSignal(p);
          }
        },
      });
      const restarted = makeWorld({ provider, clock }); // the same server after a restart
      const owner = await makeUser();
      const request = await makeRequest(owner._id, { status: 'provisioning' });

      await expect(crashing.tick()).rejects.toBeInstanceOf(CrashSignal);

      // What the crash left behind.
      let doc = await reload(request._id);
      expect(doc.status).toBe('provisioning');
      expect(Boolean(doc.grantAttemptedAt)).toBe(attemptSaved);
      expect(await provider.hasAccess(doc.targetKey)).toBe(providerGranted);
      expect((doc.lockedUntil as Date).getTime()).toBeGreaterThan(clock.now().getTime());

      // While the dead worker's lease is live, nobody else touches it.
      const callsAtCrash = { ...provider.calls };
      await restarted.tick();
      expect(provider.calls).toEqual(callsAtCrash);
      expect((await reload(request._id)).status).toBe('provisioning');

      // Once the lease runs out, the next tick finishes the job.
      clock.advance(crashing.config.leaseMs + 1);
      await restarted.tick();
      doc = await reload(request._id);
      expect(doc.status).toBe('active');
      expect(doc.grantAttemptedAt).toBeInstanceOf(Date);
      expect(await provider.hasAccess(doc.targetKey)).toBe(true);
      expect(provider.calls.grant).toBe(1); // never granted twice, whatever the crash point
      expect(await SimulatedGrant.countDocuments({ targetKey: doc.targetKey })).toBe(1);
      expect(doc.lockedUntil).toBeNull();
    });

    it('treats access found after a crash as its own (it must not fail as "pre-existing")', async () => {
      const provider = new SimulatedProvider();
      const clock = makeClock();
      let armed = true;
      const crashing = makeWorld({
        provider,
        clock,
        checkpoint: (p) => {
          if (armed && p === 'after_provider_grant') {
            armed = false;
            throw new CrashSignal(p);
          }
        },
      });
      const owner = await makeUser();
      const request = await makeRequest(owner._id, { status: 'provisioning' });
      await expect(crashing.tick()).rejects.toBeInstanceOf(CrashSignal);

      clock.advance(crashing.config.leaseMs + 1);
      await makeWorld({ provider, clock }).tick();
      const doc = await reload(request._id);
      expect(doc.status).toBe('active');
      expect(doc.failureReason ?? null).toBeNull();
    });

    it('survives repeated crashes, one at every point in turn', async () => {
      const provider = new SimulatedProvider();
      const clock = makeClock();
      const order: Checkpoint[] = ['before_check', 'after_check', 'after_attempt_saved', 'after_provider_grant'];
      const owner = await makeUser();
      const request = await makeRequest(owner._id, { status: 'provisioning' });

      for (const point of order) {
        let armed = true;
        const world = makeWorld({
          provider,
          clock,
          checkpoint: (p) => {
            if (armed && p === point) {
              armed = false;
              throw new CrashSignal(p);
            }
          },
        });
        // This point may not be reached on a retry (e.g. grant already happened); either way ends safely.
        await world.tick().catch((err) => expect(err).toBeInstanceOf(CrashSignal));
        clock.advance(BASE_CONFIG.leaseMs + 1);
      }
      await makeWorld({ provider, clock }).tick();
      const doc = await reload(request._id);
      expect(doc.status).toBe('active');
      expect(provider.calls.grant).toBe(1);
    });

    it('never leaves a grant behind when a user closes the request while the grant is in flight', async () => {
      const provider = new SimulatedProvider();
      const clock = makeClock();
      const owner = await makeUser();
      const request = await makeRequest(owner._id, { status: 'provisioning' });
      const world = makeWorld({
        provider,
        clock,
        // The owner ends the request after the provider has granted but before Lapse records it.
        checkpoint: async (p, id) => {
          if (p === 'after_provider_grant') {
            await transitionRequest({
              requestId: id,
              action: 'revoke',
              actor: { kind: 'user', role: 'requester' },
              actorUserId: idOf(owner),
              isOwner: true,
            });
          }
        },
      });

      // The late grant cannot land (its status filter no longer matches), the lease is handed
      // back, and the revoke duty in the same tick removes what the provider granted.
      const summary = await world.tick();
      const doc = await reload(request._id);
      expect(summary).toMatchObject({ granted: 0, revoked: 1 });
      expect(doc).toMatchObject({ status: 'revoked', isOpen: false, lockedUntil: null });
      expect(doc.events.map((e) => e.action)).toEqual(['revoke', 'revoke_completed']); // never "grant_succeeded"
      expect(provider.calls.grant).toBe(1);
      expect(provider.calls.revoke).toBe(1);
      expect(await provider.hasAccess(doc.targetKey)).toBe(false);
    });
  });

  // ------------------------------------------------------------------ pre-existing access
  describe('access that was there before Lapse', () => {
    async function preExisting() {
      const w = makeWorld();
      const owner = await makeUser();
      const request = await makeRequest(owner._id, { status: 'provisioning' });
      await w.provider.seedExistingAccess(request.targetKey);
      await w.tick();
      return { w, owner, request, doc: await reload(request._id) };
    }

    it('fails the grant without granting, revoking or touching it', async () => {
      const { w, doc } = await preExisting();
      expect(doc.status).toBe('grant_failed');
      expect(doc.failureReason).toMatch(/already had access/);
      expect(doc.grantAttemptedAt ?? null).toBeNull();
      expect(w.provider.calls.grant).toBe(0);
      expect(w.provider.calls.revoke).toBe(0);
      expect(await w.provider.hasAccess(doc.targetKey)).toBe(true);
    });

    it('closing it goes through revoking, skips the provider and leaves the access alone', async () => {
      const { w, doc } = await preExisting();
      const approver = await makeUser({ role: 'approver' });
      const closing = await transitionRequest({ requestId: doc.id as string, action: 'revoke', ...staffActor(approver) });
      expect(closing.status).toBe('revoking'); // never straight to a final status

      await w.tick();
      const done = await reload(doc._id);
      expect(done).toMatchObject({ status: 'revoked', isOpen: false, lockedUntil: null });
      expect(w.provider.calls.revoke).toBe(0); // revoke() was NOT called
      expect(await w.provider.hasAccess(doc.targetKey)).toBe(true); // their own access is untouched
      expect(done.events.at(-1)).toMatchObject({
        action: 'revoke_skipped',
        fromStatus: 'revoking',
        toStatus: 'revoked',
        meta: { note: expect.stringContaining('never granted anything') },
      });
    });

    it('disabling the user does the same: ends revoked, revoke() is not called, access remains', async () => {
      const { w, owner, doc } = await preExisting();
      const admin = await makeUser({ role: 'admin' });
      await setDisabled(idOf(admin), idOf(owner), true);
      expect((await reload(doc._id)).status).toBe('revoking');

      await w.tick();
      const done = await reload(doc._id);
      expect(done.status).toBe('revoked');
      expect(w.provider.calls.revoke).toBe(0);
      expect(await w.provider.hasAccess(doc.targetKey)).toBe(true);
      expect(done.events.at(-1)?.action).toBe('revoke_skipped');
    });

    it('also skips the provider when a request is closed before the worker ever tried', async () => {
      const w = makeWorld();
      const owner = await makeUser();
      const request = await makeRequest(owner._id, { status: 'provisioning' });
      await w.provider.seedExistingAccess(request.targetKey);
      const approver = await makeUser({ role: 'approver' });
      await transitionRequest({ requestId: request.id as string, action: 'revoke', ...staffActor(approver) });
      await w.tick();
      expect((await reload(request._id)).status).toBe('revoked');
      expect(w.provider.calls.revoke).toBe(0);
      expect(await w.provider.hasAccess(request.targetKey)).toBe(true);
    });
  });

  describe('revoke() is called exactly when grantAttemptedAt is set', () => {
    it('on expiry', async () => {
      const w = makeWorld();
      const request = await grantedRequest(w);
      w.clock.advance(61_000);
      await w.tick();
      expect(w.provider.calls.revoke).toBe(1);
      expect(w.provider.callLog.find((c) => c.operation === 'revoke')?.targetKey).toBe(request.targetKey);
    });

    it('when an approver closes a grant_failed request whose grant may have worked', async () => {
      const w = makeWorld();
      const owner = await makeUser();
      // The grant failed from Lapse's point of view, but it did go through at the provider.
      const request = await makeRequest(owner._id, { status: 'grant_failed', grantAttemptedAt: new Date() });
      await w.provider.seedExistingAccess(request.targetKey);
      const approver = await makeUser({ role: 'approver' });
      await transitionRequest({ requestId: request.id as string, action: 'revoke', ...staffActor(approver) });
      await w.tick();
      expect(w.provider.calls.revoke).toBe(1);
      expect(await w.provider.hasAccess(request.targetKey)).toBe(false);
      expect((await reload(request._id)).status).toBe('revoked');
    });

    it('when the owner is disabled', async () => {
      const w = makeWorld();
      const owner = await makeUser();
      const request = await grantedRequest(w, {}, owner._id);
      const admin = await makeUser({ role: 'admin' });
      await setDisabled(idOf(admin), idOf(owner), true);
      await w.tick();
      expect(w.provider.calls.revoke).toBe(1);
      expect(await w.provider.hasAccess(request.targetKey)).toBe(false);
      const done = await reload(request._id);
      expect(done).toMatchObject({ status: 'revoked', endReason: 'user disabled' });
      expect(done.events.some((e) => e.action === 'revoke_skipped')).toBe(false);
    });

    it('treats access that is already gone as success', async () => {
      const w = makeWorld();
      const owner = await makeUser();
      const request = await makeRequest(owner._id, {
        status: 'active',
        grantAttemptedAt: new Date(),
        expiresAt: new Date(w.clock.now().getTime() - 1),
      });
      // No access exists at the provider at all.
      await w.tick();
      expect(w.provider.calls.revoke).toBe(1);
      expect((await reload(request._id)).status).toBe('expired');
    });
  });

  // ------------------------------------------------------------------ expiry and restart
  describe('expiry', () => {
    it('ends access at the expiry time, not before, and frees the target', async () => {
      const w = makeWorld();
      const request = await grantedRequest(w);

      w.clock.advance(59_000);
      await w.tick();
      expect((await reload(request._id)).status).toBe('active');
      expect(w.provider.calls.revoke).toBe(0);

      w.clock.advance(1_000);
      const summary = await w.tick();
      const doc = await reload(request._id);
      expect(summary).toMatchObject({ expired: 1, revoked: 1 });
      expect(doc).toMatchObject({
        status: 'expired',
        isOpen: false,
        revokeIntent: 'expiry',
        endReason: 'access expired',
        endedBy: { kind: 'system' },
        lockedUntil: null,
      });
      expect(doc.endedAt).toBeInstanceOf(Date);
      expect(await w.provider.hasAccess(doc.targetKey)).toBe(false);
      expect(doc.events.map((e) => e.action)).toEqual(['expire', 'revoke_completed']);
      // The target can be requested again.
      await expect(makeRequest(doc.requester, { targetKey: doc.targetKey })).resolves.toBeDefined();
    });

    it('picks up access that expired while the server was down, however long ago', async () => {
      const clock = makeClock();
      const provider = new SimulatedProvider();
      // Three days of downtime: these expired long before any worker existed in this "process".
      const longAgo = new Date(clock.now().getTime() - 3 * 24 * 3_600_000);
      const owner = await makeUser();
      const requests = [];
      for (let i = 0; i < 3; i += 1) {
        const r = await makeRequest(owner._id, {
          status: 'active',
          grantAttemptedAt: longAgo,
          expiresAt: new Date(longAgo.getTime() + i * 1000),
        });
        await provider.seedExistingAccess(r.targetKey);
        requests.push(r);
      }
      const fresh = makeWorld({ provider, clock }); // a brand new worker: nothing remembered in memory
      const summary = await fresh.tick(); // its very first tick
      expect(summary).toMatchObject({ expired: 3, revoked: 3 });
      for (const r of requests) {
        expect((await reload(r._id)).status).toBe('expired');
        expect(await provider.hasAccess(r.targetKey)).toBe(false);
      }
    });

    it('handles a backlog a bounded amount per tick, oldest first', async () => {
      const w = makeWorld({ config: { batchSize: 2 } });
      const owner = await makeUser();
      const ids = [];
      for (let i = 0; i < 5; i += 1) {
        const r = await grantedRequest(w, { expiresAt: new Date(w.clock.now().getTime() - (10 - i) * 1000) }, owner._id);
        ids.push(r._id);
      }
      expect((await w.tick()).expired).toBe(2);
      expect((await w.tick()).expired).toBe(2);
      expect((await w.tick()).expired).toBe(1);
      expect((await w.tick()).expired).toBe(0);
      for (const id of ids) expect((await reload(id)).status).toBe('expired');
    });

    it.each(['before_provider_revoke', 'after_provider_revoke'] as const)('recovers from a crash at %s while revoking', async (point) => {
      const provider = new SimulatedProvider();
      const clock = makeClock();
      let armed = true;
      const crashing = makeWorld({
        provider,
        clock,
        checkpoint: (p) => {
          if (armed && p === point) {
            armed = false;
            throw new CrashSignal(p);
          }
        },
      });
      const request = await grantedRequest(crashing);
      clock.advance(61_000);

      await expect(crashing.tick()).rejects.toBeInstanceOf(CrashSignal);
      expect((await reload(request._id)).status).toBe('revoking'); // not lost, not finished

      const restarted = makeWorld({ provider, clock });
      await restarted.tick();
      expect((await reload(request._id)).status).toBe('revoking'); // lease still held by the dead worker

      clock.advance(crashing.config.leaseMs + 1);
      await restarted.tick();
      const doc = await reload(request._id);
      expect(doc.status).toBe('expired');
      expect(await provider.hasAccess(doc.targetKey)).toBe(false); // revoke is idempotent: repeating it is safe
    });
  });

  // ------------------------------------------------------------------ failing revocations
  describe('failed revocations never stop being retried', () => {
    async function failingExpiry() {
      const w = makeWorld();
      w.provider.failAlways('revoke');
      const request = await grantedRequest(w, { expiresAt: new Date(w.clock.now().getTime() - 1) });
      return { w, request };
    }

    it('backs off exponentially up to a cap', () => {
      const config = { ...BASE_CONFIG };
      const mid = (attempt: number) => revokeBackoffMs(config, attempt, () => 0.5);
      expect([1, 2, 3, 4, 5, 6, 20].map(mid)).toEqual([1000, 2000, 4000, 8000, 8000, 8000, 8000]);
      expect(revokeBackoffMs(config, 2, () => 0)).toBe(1600); // 20% under
      expect(revokeBackoffMs(config, 2, () => 1)).toBe(2400); // 20% over
      expect(revokeBackoffMs(config, 50, () => 1)).toBe(8000); // never above the cap, even with jitter
    });

    it('records the failure and waits for the backoff before trying again', async () => {
      const { w, request } = await failingExpiry();
      const startedAt = w.clock.now();
      await w.tick();
      let doc = await reload(request._id);
      expect(doc).toMatchObject({ status: 'revocation_failed', isOpen: true, needsAttention: false, lockedUntil: null, lastError: 'Simulated revoke failure' });
      expect(doc.attempts?.revoke).toBe(1);
      expect(doc.nextAttemptAt).toEqual(new Date(startedAt.getTime() + 1000));
      expect(w.provider.calls.revoke).toBe(1);

      await w.tick(); // not due yet
      expect(w.provider.calls.revoke).toBe(1);

      w.clock.advance(1000);
      await w.tick();
      doc = await reload(request._id);
      expect(doc.attempts?.revoke).toBe(2);
      expect(doc.nextAttemptAt).toEqual(new Date(w.clock.now().getTime() + 2000));
      expect(w.provider.calls.revoke).toBe(2);
    });

    it('keeps retrying forever, flags it for attention, and keeps its history short', async () => {
      const { w, request } = await failingExpiry();
      await w.tick();

      for (let round = 0; round < 40; round += 1) {
        const before = await reload(request._id);
        expect(before.status).toBe('revocation_failed'); // never gives up, never reaches a final status
        const wait = (before.nextAttemptAt as Date).getTime() - w.clock.now().getTime();
        expect(wait).toBeLessThanOrEqual(BASE_CONFIG.revokeBackoffCapMs);
        w.clock.advance(wait);
        await w.tick();
      }

      const doc = await reload(request._id);
      expect(doc.status).toBe('revocation_failed');
      expect(doc.isOpen).toBe(true);
      expect(doc.attempts?.revoke).toBe(41);
      expect(w.provider.calls.revoke).toBe(41);
      expect(doc.needsAttention).toBe(true);
      // Retries after the cap are spaced exactly one cap apart.
      expect((doc.nextAttemptAt as Date).getTime() - w.clock.now().getTime()).toBe(BASE_CONFIG.revokeBackoffCapMs);
      // History: the expiry, the first failure, and the moment it was flagged. Not 41 entries.
      expect(doc.events.map((e) => e.action)).toEqual(['expire', 'revoke_failed', 'revoke_failed']);
      expect(doc.events[2]?.meta).toMatchObject({ attempts: BASE_CONFIG.revokeAttentionAfter, needsAttention: true });
    });

    it('flags it after the configured number of attempts, not before', async () => {
      const { w, request } = await failingExpiry();
      const flagged: boolean[] = [];
      for (let attempt = 1; attempt <= 4; attempt += 1) {
        await w.tick();
        flagged.push((await reload(request._id)).needsAttention);
        w.clock.advance(60_000);
      }
      expect(flagged).toEqual([false, false, true, true]); // attention after 3
    });

    it('carries on after a restart, because the schedule lives in the database', async () => {
      const { w, request } = await failingExpiry();
      await w.tick();
      w.clock.advance(1000);
      await w.tick();
      const restarted = makeWorld({ provider: w.provider, clock: w.clock }); // new process, nothing in memory
      w.clock.advance(2000);
      await restarted.tick();
      expect((await reload(request._id)).attempts?.revoke).toBe(3);
    });

    it('succeeds once the provider recovers, and clears the flag and the error', async () => {
      const { w, request } = await failingExpiry();
      for (let i = 0; i < 4; i += 1) {
        await w.tick();
        w.clock.advance(60_000);
      }
      expect((await reload(request._id)).needsAttention).toBe(true);

      w.provider.failAlways('revoke', false);
      await w.tick();
      const doc = await reload(request._id);
      expect(doc).toMatchObject({ status: 'expired', isOpen: false, needsAttention: false, lastError: null, nextAttemptAt: null });
      expect(await w.provider.hasAccess(doc.targetKey)).toBe(false);
      expect(doc.events.at(-1)).toMatchObject({ action: 'revoke_completed', toStatus: 'expired' });
    });

    it('a manual retry resets the backoff but keeps the flag until it succeeds', async () => {
      const { w, request } = await failingExpiry();
      for (let i = 0; i < 4; i += 1) {
        await w.tick();
        w.clock.advance(60_000);
      }
      const approver = await makeUser({ role: 'approver' });
      await retryRequest({ id: idOf(approver), email: approver.email, name: approver.name, role: 'approver' }, request.id as string);
      let doc = await reload(request._id);
      expect(doc).toMatchObject({ status: 'revoking', needsAttention: true });
      expect(doc.attempts?.revoke).toBe(0);

      await w.tick(); // still failing
      doc = await reload(request._id);
      expect(doc).toMatchObject({ status: 'revocation_failed', needsAttention: true });
      expect(doc.attempts?.revoke).toBe(1);
      expect(doc.nextAttemptAt).toEqual(new Date(w.clock.now().getTime() + 1000)); // back to the shortest wait
    });

    it('a user-initiated revoke that fails is retried the same way, and ends revoked not expired', async () => {
      const w = makeWorld();
      w.provider.failAlways('revoke');
      const request = await grantedRequest(w);
      const approver = await makeUser({ role: 'approver' });
      await transitionRequest({ requestId: request.id as string, action: 'revoke', ...staffActor(approver) });
      await w.tick();
      expect((await reload(request._id)).status).toBe('revocation_failed');

      w.provider.failAlways('revoke', false);
      w.clock.advance(1000);
      await w.tick();
      expect((await reload(request._id)).status).toBe('revoked');
    });

    it('keeps retrying while the provider times out too', async () => {
      class Hanging extends SimulatedProvider {
        override async revoke() {
          this.calls.revoke += 1;
          await sleep(300);
        }
      }
      const w = makeWorld({ provider: new Hanging(), config: { providerTimeoutMs: 30 } });
      const request = await grantedRequest(w, { expiresAt: new Date(w.clock.now().getTime() - 1) });
      await w.tick();
      const doc = await reload(request._id);
      expect(doc.status).toBe('revocation_failed');
      expect(doc.lastError).toMatch(/timed out/);
    });
  });

  // ------------------------------------------------------------------ invitations
  describe('invitations that have not been accepted yet', () => {
    it('waits as awaiting_acceptance, then activates when accepted, starting the clock then', async () => {
      const provider = new SimulatedProvider({ inviteOnGrant: true });
      const w = makeWorld({ provider });
      const owner = await makeUser();
      const request = await makeRequest(owner._id, { status: 'provisioning', durationMinutes: 10 });

      await w.tick();
      let doc = await reload(request._id);
      expect(doc).toMatchObject({ status: 'awaiting_acceptance', isOpen: true, lockedUntil: null });
      expect(doc.invitedAt).toEqual(w.clock.now());
      expect(doc.expiresAt ?? null).toBeNull(); // nothing is ticking yet

      await provider.acceptInvitation(doc.targetKey);
      await w.tick(); // too soon: the next look is scheduled
      expect((await reload(request._id)).status).toBe('awaiting_acceptance');

      w.clock.advance(BASE_CONFIG.invitationPollMs);
      await w.tick();
      doc = await reload(request._id);
      expect(doc.status).toBe('active');
      expect(doc.activatedAt).toEqual(w.clock.now());
      expect(doc.expiresAt).toEqual(new Date(w.clock.now().getTime() + 10 * 60_000));
    });

    it('gives up after the window (grant_failed) and cancels the invitation, so it cannot be accepted later', async () => {
      const provider = new SimulatedProvider({ inviteOnGrant: true });
      const w = makeWorld({ provider });
      const owner = await makeUser();
      const request = await makeRequest(owner._id, { status: 'provisioning' });
      await w.tick();

      w.clock.advance(BASE_CONFIG.invitationWindowMs + 1);
      await w.tick();
      let doc = await reload(request._id);
      expect(doc).toMatchObject({ status: 'grant_failed', failureReason: 'The invitation was not accepted in time' });
      expect(await provider.hasAccess(doc.targetKey)).toBe(false); // the invitation is gone

      const approver = await makeUser({ role: 'approver' });
      await transitionRequest({ requestId: request.id as string, action: 'revoke', ...staffActor(approver) });
      await w.tick();
      doc = await reload(request._id);
      expect(doc.status).toBe('revoked');
      expect(provider.calls.revoke).toBe(2);
      expect(await provider.hasAccess(doc.targetKey)).toBe(false);
    });

    it('fails the request if the invitation disappears', async () => {
      const provider = new SimulatedProvider({ inviteOnGrant: true });
      const w = makeWorld({ provider });
      const owner = await makeUser();
      const request = await makeRequest(owner._id, { status: 'provisioning' });
      await w.tick();
      await SimulatedGrant.deleteMany({});
      w.clock.advance(BASE_CONFIG.invitationPollMs);
      await w.tick();
      expect(await reload(request._id)).toMatchObject({ status: 'grant_failed', failureReason: 'The invitation no longer exists' });
    });

    it('closing a request that is still awaiting acceptance cancels the invitation', async () => {
      const provider = new SimulatedProvider({ inviteOnGrant: true });
      const w = makeWorld({ provider });
      const owner = await makeUser();
      const request = await makeRequest(owner._id, { status: 'provisioning' });
      await w.tick();
      await transitionRequest({
        requestId: request.id as string,
        action: 'revoke',
        actor: { kind: 'user', role: 'requester' },
        actorUserId: idOf(owner),
        isOwner: true,
      });
      await w.tick();
      expect((await reload(request._id)).status).toBe('revoked');
      expect(await provider.hasAccess((await reload(request._id)).targetKey)).toBe(false);
    });
  });
});
