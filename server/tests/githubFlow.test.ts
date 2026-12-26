import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { resetEnvCache } from '../src/config/env';
import { AccessRequest, AuditEvent, Resource, SimulatedGrant, User } from '../src/models';
import { getProvider, resetProviders } from '../src/providers/registry';
import { GitHubError, GitHubProvider } from '../src/providers/githubProvider';
import { retryRequest } from '../src/services/requestService';
import { transitionRequest } from '../src/services/requestTransition';
import { CrashSignal } from '../src/worker/processor';
import { clearTestDb, startTestDb, stopTestDb } from './helpers/db';
import { FAKE_TOKEN, makeFakeGitHub } from './helpers/fakeGitHub';
import { makeRequest, makeResource, makeUser, signedInAgent } from './helpers/factories';
import { BASE_CONFIG, makeWorld } from './helpers/worker';

const CONFIG = { owner: 'acme', repo: 'secret-repo', permission: 'push' };

async function reload(id: unknown) {
  const doc = await AccessRequest.findById(id);
  if (!doc) throw new Error('request vanished');
  return doc;
}

const idOf = (doc: { _id: unknown }) => String(doc._id);
const staff = (user: { _id: unknown }) => ({
  actor: { kind: 'user' as const, role: 'approver' as const },
  actorUserId: idOf(user),
});

/** The worker, wired to the real GitHub provider talking to a fake GitHub. */
function setup() {
  const gh = makeFakeGitHub();
  const provider = new GitHubProvider({ getToken: () => FAKE_TOKEN, fetch: gh.fetch, timeoutMs: 800 });
  return { gh, ...makeWorld({ provider }) };
}

function githubRequest(requester: unknown, overrides: Record<string, unknown> = {}) {
  return makeRequest(requester as string, {
    resourceSnapshot: { name: 'Secret repo', provider: 'github', providerConfig: CONFIG },
    githubUsername: 'alice',
    targetKey: 'github:acme/secret-repo/alice',
    ...overrides,
  });
}

/** Active, already granted by Lapse, and past its end time. */
function expiredGrant(requester: unknown, now: Date, overrides: Record<string, unknown> = {}) {
  return githubRequest(requester, {
    status: 'active',
    isOpen: true,
    grantAttemptedAt: now,
    activatedAt: now,
    expiresAt: new Date(now.getTime() - 1),
    ...overrides,
  });
}

describe('the worker with the GitHub provider (fake GitHub)', () => {
  beforeAll(async () => {
    await startTestDb();
    await Promise.all([User.init(), Resource.init(), AccessRequest.init(), AuditEvent.init(), SimulatedGrant.init()]);
  });
  afterAll(stopTestDb);
  beforeEach(clearTestDb);

  describe('granting', () => {
    it('sends an invitation, waits as awaiting_acceptance, and starts the clock when it is accepted', async () => {
      const w = setup();
      const owner = await makeUser();
      const request = await githubRequest(owner._id, { status: 'provisioning', durationMinutes: 10 });

      await w.tick();
      let doc = await reload(request._id);
      expect(doc).toMatchObject({ status: 'awaiting_acceptance', isOpen: true });
      expect(doc.grantAttemptedAt).toBeTruthy();
      expect(doc.expiresAt ?? null).toBeNull(); // nothing ticks until she accepts
      expect(w.gh.hasInvitation('alice')).toBe(true);

      w.gh.accept('alice');
      w.clock.advance(BASE_CONFIG.invitationPollMs);
      await w.tick();
      doc = await reload(request._id);
      expect(doc.status).toBe('active');
      expect(doc.expiresAt).toEqual(new Date(w.clock.now().getTime() + 10 * 60_000));
    });

    it('does not claim access that was there before Lapse, and closing the request leaves it alone', async () => {
      const w = setup();
      w.gh.seedCollaborator('alice');
      const owner = await makeUser();
      const approver = await makeUser({ role: 'approver' });
      const request = await githubRequest(owner._id, { status: 'provisioning' });

      await w.tick();
      let doc = await reload(request._id);
      expect(doc.status).toBe('grant_failed');
      expect(doc.grantAttemptedAt ?? null).toBeNull();
      expect(w.gh.writes()).toHaveLength(0);

      await transitionRequest({ requestId: request.id as string, action: 'revoke', ...staff(approver) });
      await w.tick();
      doc = await reload(request._id);
      expect(doc.status).toBe('revoked');
      expect(doc.events.map((e) => e.action)).toContain('revoke_skipped');
      expect(w.gh.has('alice')).toBe(true); // still there: it was never ours to remove
      expect(w.gh.writes()).toHaveLength(0);
    });

    it('a repo the token cannot see fails the grant before anything is recorded as attempted', async () => {
      const w = setup();
      w.gh.state.repoVisible = false;
      const owner = await makeUser();
      const request = await githubRequest(owner._id, { status: 'provisioning' });

      await w.tick();
      const doc = await reload(request._id);
      expect(doc.status).toBe('grant_failed');
      expect(doc.grantAttemptedAt ?? null).toBeNull();
      expect(doc.failureReason).toMatch(/cannot see acme\/secret-repo/);
      expect(w.gh.writes()).toHaveLength(0);
    });

    it('a rate limit fails the grant visibly, and an approver can retry it once GitHub allows', async () => {
      const w = setup();
      w.gh.state.rateLimit = '403';
      const owner = await makeUser();
      const approver = await makeUser({ role: 'approver' });
      const request = await githubRequest(owner._id, { status: 'provisioning' });

      await w.tick();
      let doc = await reload(request._id);
      expect(doc).toMatchObject({ status: 'grant_failed' });
      expect(doc.lastError).toMatch(/rate limit/i);
      expect(doc.lastError).not.toContain(FAKE_TOKEN);

      w.gh.state.rateLimit = false;
      await retryRequest({ id: idOf(approver), email: approver.email, name: approver.name, role: 'approver' }, request.id as string);
      await w.tick();
      doc = await reload(request._id);
      expect(doc.status).toBe('awaiting_acceptance');
    });

    it('survives a crash right after GitHub took the invitation: the retry does not invite twice', async () => {
      const gh = makeFakeGitHub();
      const provider = new GitHubProvider({ getToken: () => FAKE_TOKEN, fetch: gh.fetch, timeoutMs: 800 });
      const crashing = makeWorld({
        provider,
        checkpoint: (point) => {
          if (point === 'after_provider_grant') throw new CrashSignal(point);
        },
      });
      const owner = await makeUser();
      const request = await githubRequest(owner._id, { status: 'provisioning' });

      await expect(crashing.tick()).rejects.toBeInstanceOf(CrashSignal);
      expect((await reload(request._id)).status).toBe('provisioning');
      expect(gh.writes()).toHaveLength(1);

      // A new server instance, after the dead one's lease has run out.
      const restarted = makeWorld({ provider, clock: crashing.clock });
      restarted.clock.advance(BASE_CONFIG.leaseMs + 1);
      await restarted.tick();
      expect((await reload(request._id)).status).toBe('awaiting_acceptance');
      expect(gh.writes()).toHaveLength(1); // still the one invitation
    });
  });

  describe('a renamed account', () => {
    it('is still removed when the access ends', async () => {
      const w = setup();
      w.gh.state.addDirectly = true;
      const owner = await makeUser();
      const request = await githubRequest(owner._id, { status: 'provisioning', durationMinutes: 1 });
      await w.tick();
      expect((await reload(request._id)).githubAccountId).toBeTruthy();

      w.gh.rename('alice', 'alice-renamed');
      w.clock.advance(61_000);
      await w.tick();
      expect((await reload(request._id)).status).toBe('expired');
      expect(w.gh.has('alice-renamed')).toBe(false);
    });

    it('without a saved id is never reported as removed', async () => {
      const w = setup();
      const owner = await makeUser();
      const request = await expiredGrant(owner._id, w.clock.now());
      w.gh.seedCollaborator('alice');
      w.gh.rename('alice', 'alice-renamed');

      await w.tick();
      expect((await reload(request._id)).status).toBe('revocation_failed');
      expect(w.gh.has('alice-renamed')).toBe(true);
    });
  });

  describe('revoking', () => {
    it('removes the collaborator when the access expires', async () => {
      const w = setup();
      const owner = await makeUser();
      w.gh.seedCollaborator('alice');
      const request = await expiredGrant(owner._id, w.clock.now());

      await w.tick();
      expect((await reload(request._id)).status).toBe('expired');
      expect(w.gh.has('alice')).toBe(false);
    });

    it('cancels the invitation when a request is closed before it was accepted', async () => {
      const w = setup();
      const owner = await makeUser();
      const approver = await makeUser({ role: 'approver' });
      const request = await githubRequest(owner._id, { status: 'provisioning' });
      await w.tick();
      expect(w.gh.hasInvitation('alice')).toBe(true);

      await transitionRequest({ requestId: request.id as string, action: 'revoke', ...staff(approver) });
      await w.tick();
      expect((await reload(request._id)).status).toBe('revoked');
      expect(w.gh.hasInvitation('alice')).toBe(false); // she cannot accept it any more
      expect(w.gh.has('alice')).toBe(false);
    });

    it('never gives up while the token cannot see the repo, and finishes once it can', async () => {
      const w = setup();
      const owner = await makeUser();
      w.gh.seedCollaborator('alice');
      w.gh.state.repoVisible = false;
      w.gh.state.deleteMissingStatus = 404; // exactly what GitHub does for a repo it hides
      const request = await expiredGrant(owner._id, w.clock.now());

      await w.tick();
      for (let round = 0; round < 8; round += 1) {
        const doc = await reload(request._id);
        expect(doc.status).toBe('revocation_failed'); // NOT "expired": a 404 is not proof it is gone
        w.clock.advance((doc.nextAttemptAt as Date).getTime() - w.clock.now().getTime());
        await w.tick();
      }
      let doc = await reload(request._id);
      expect(doc).toMatchObject({ status: 'revocation_failed', needsAttention: true });
      expect(doc.lastError).toMatch(/cannot see acme\/secret-repo/);
      expect(doc.lastError).not.toContain(FAKE_TOKEN);
      expect(w.gh.has('alice')).toBe(true);

      w.gh.state.repoVisible = true; // the token is fixed
      w.clock.advance((doc.nextAttemptAt as Date).getTime() - w.clock.now().getTime());
      await w.tick();
      doc = await reload(request._id);
      expect(doc).toMatchObject({ status: 'expired', needsAttention: false, isOpen: false });
      expect(w.gh.has('alice')).toBe(false);
    });

    it.each([
      ['a bad token', (gh: ReturnType<typeof makeFakeGitHub>) => (gh.state.validToken = 'rotated'), /rejected the token/],
      ['a missing permission', (gh: ReturnType<typeof makeFakeGitHub>) => (gh.state.admin = false), /admin rights/],
      ['a rate limit', (gh: ReturnType<typeof makeFakeGitHub>) => (gh.state.rateLimit = '429'), /rate limit/],
      ['a timeout', (gh: ReturnType<typeof makeFakeGitHub>) => (gh.state.hang = true), /timed out/],
    ])('%s makes the revoke fail and be retried, never completed', async (_name, breakIt, message) => {
      const w = setup();
      const owner = await makeUser();
      w.gh.seedCollaborator('alice');
      breakIt(w.gh);
      const request = await expiredGrant(owner._id, w.clock.now());

      await w.tick();
      let doc = await reload(request._id);
      expect(doc.status).toBe('revocation_failed');
      expect(doc.lastError).toMatch(message);
      expect(w.gh.has('alice')).toBe(true);

      // Later, the problem is fixed: the very same request finishes by itself.
      w.gh.state.validToken = FAKE_TOKEN;
      w.gh.state.admin = true;
      w.gh.state.rateLimit = false;
      w.gh.state.hang = false;
      w.clock.advance((doc.nextAttemptAt as Date).getTime() - w.clock.now().getTime());
      await w.tick();
      doc = await reload(request._id);
      expect(doc.status).toBe('expired');
      expect(w.gh.has('alice')).toBe(false);
    });
  });
});

describe('where the GitHub provider meets the rest of the app', () => {
  beforeAll(async () => {
    await startTestDb();
    await Promise.all([User.init(), Resource.init(), AccessRequest.init(), AuditEvent.init()]);
  });
  afterAll(async () => {
    await stopTestDb();
    resetEnvCache();
    resetProviders();
  });
  beforeEach(clearTestDb);

  it('refuses a request when the requester owns the repository, whatever the letter case', async () => {
    const resource = await makeResource({ provider: 'github', providerConfig: CONFIG });
    const user = await makeUser({ githubUsername: 'ACME' });
    const agent = await signedInAgent(user.email);
    const res = await agent.post('/api/requests').send({ resourceId: idOf(resource), reason: 'mine', durationMinutes: 30 });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('github_username_is_owner');
    expect(await AccessRequest.countDocuments()).toBe(0);
  });

  it('still accepts a request from anyone else', async () => {
    const resource = await makeResource({ provider: 'github', providerConfig: CONFIG });
    const user = await makeUser({ githubUsername: 'alice' });
    const agent = await signedInAgent(user.email);
    const res = await agent.post('/api/requests').send({ resourceId: idOf(resource), reason: 'work', durationMinutes: 30 });
    expect(res.status).toBe(201);
  });

  it('the registry gives the real GitHub provider, which fails clearly without GITHUB_TOKEN (and never touches the network)', async () => {
    resetEnvCache();
    resetProviders();
    const provider = getProvider('github');
    expect(provider).toBeInstanceOf(GitHubProvider);
    const err = await provider
      .check({ requestId: 'r', targetKey: 'k', provider: 'github', providerConfig: CONFIG, githubUsername: 'alice' })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(GitHubError);
    expect((err as GitHubError).kind).toBe('not_configured');
  });
});
