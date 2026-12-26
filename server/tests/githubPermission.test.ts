import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { getEnv, resetEnvCache } from '../src/config/env';
import { GITHUB_PERMISSIONS, permissionProblem } from '../src/domain/githubPermission';
import { AccessRequest, AuditEvent, Resource, SimulatedGrant, User } from '../src/models';
import { GitHubError, GitHubProvider } from '../src/providers/githubProvider';
import { resetProviders } from '../src/providers/registry';
import { transitionRequest } from '../src/services/requestTransition';
import { clearTestDb, startTestDb, stopTestDb } from './helpers/db';
import { FAKE_TOKEN, makeFakeGitHub } from './helpers/fakeGitHub';
import { makeRequest, makeResource, makeUser, signedInAgent } from './helpers/factories';
import { makeWorld } from './helpers/worker';

const CONFIG = { owner: 'acme', repo: 'secret-repo', permission: 'push' };
const NOT_PUSH = GITHUB_PERMISSIONS.filter((p) => p !== 'push');

describe('permissionProblem (pure)', () => {
  it('on a personal account only push is allowed, because GitHub ignores the permission there', () => {
    expect(permissionProblem('personal', 'push')).toBeUndefined();
    for (const permission of NOT_PUSH) {
      expect(permissionProblem('personal', permission)).toMatch(/personal GitHub account.*only "push"/s);
    }
  });

  it('on an organisation every permission is allowed', () => {
    for (const permission of GITHUB_PERMISSIONS) expect(permissionProblem('organization', permission)).toBeUndefined();
  });
});

describe('GitHub permissions on personal accounts (fake GitHub)', () => {
  const realFetch = globalThis.fetch;
  const realToken = process.env.GITHUB_TOKEN;
  let gh = makeFakeGitHub();

  /** Points the app's real GitHub provider at the fake, for the code paths that build their own provider. */
  function useFakeGitHub() {
    gh = makeFakeGitHub();
    globalThis.fetch = gh.fetch;
    process.env.GITHUB_TOKEN = FAKE_TOKEN;
    resetEnvCache();
    resetProviders();
  }

  beforeAll(async () => {
    await startTestDb();
    await Promise.all([User.init(), Resource.init(), AccessRequest.init(), AuditEvent.init(), SimulatedGrant.init()]);
  });
  afterAll(async () => {
    globalThis.fetch = realFetch;
    if (realToken === undefined) delete process.env.GITHUB_TOKEN;
    else process.env.GITHUB_TOKEN = realToken;
    resetEnvCache();
    resetProviders();
    await stopTestDb();
  });
  beforeEach(async () => {
    await clearTestDb();
    useFakeGitHub();
  });

  const admin = async () => signedInAgent((await makeUser({ role: 'admin' })).email);
  const body = (permission: string) => ({
    name: `Repo ${permission}`,
    provider: 'github',
    providerConfig: { ...CONFIG, permission },
    maxDurationMinutes: 60,
  });

  // ---------------------------------------------------------------- creating a resource
  describe('creating a resource', () => {
    it.each(NOT_PUSH)('refuses "%s" on a personal account and stores nothing', async (permission) => {
      gh.state.ownerType = 'User';
      const res = await (await admin()).post('/api/resources').send(body(permission));
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('permission_not_enforceable');
      expect(res.body.error.details).toMatchObject({ ownerType: 'personal', allowedPermissions: ['push'] });
      expect(await Resource.countDocuments()).toBe(0);
    });

    it('accepts push on a personal account, without needing to ask GitHub at all', async () => {
      gh.state.ownerType = 'User';
      const res = await (await admin()).post('/api/resources').send(body('push'));
      expect(res.status).toBe(201);
      expect(gh.requests).toHaveLength(0);
    });

    it.each(GITHUB_PERMISSIONS)('accepts "%s" on an organisation', async (permission) => {
      gh.state.ownerType = 'Organization';
      const res = await (await admin()).post('/api/resources').send(body(permission));
      expect(res.status).toBe(201);
      expect(res.body.resource.providerConfig.permission).toBe(permission);
    });

    it('does not guess when GitHub does not say who owns the repo', async () => {
      gh.state.ownerType = undefined;
      const res = await (await admin()).post('/api/resources').send(body('pull'));
      expect(res.status).toBe(502);
      expect(res.body.error.code).toBe('github_unverified');
      expect(await Resource.countDocuments()).toBe(0);
    });

    it('does not guess when the token cannot see the repo', async () => {
      gh.state.repoVisible = false;
      const res = await (await admin()).post('/api/resources').send(body('pull'));
      expect(res.status).toBe(502);
      expect(res.body.error.details).toMatchObject({ reason: 'repo_not_reachable' });
      expect(await Resource.countDocuments()).toBe(0);
    });

    it('does not guess when there is no token', async () => {
      delete process.env.GITHUB_TOKEN;
      resetEnvCache();
      resetProviders();
      const res = await (await admin()).post('/api/resources').send(body('pull'));
      expect(res.status).toBe(502);
      expect(res.body.error.details).toMatchObject({ reason: 'not_configured' });
    });

    it('never reports the token in the answer', async () => {
      gh.state.validToken = 'rotated';
      const res = await (await admin()).post('/api/resources').send(body('pull'));
      expect(res.status).toBe(502);
      expect(JSON.stringify(res.body)).not.toContain(FAKE_TOKEN);
    });

    it('does not apply to simulated resources', async () => {
      const res = await (await admin())
        .post('/api/resources')
        .send({ name: 'Sim', provider: 'simulated', maxDurationMinutes: 60 });
      expect(res.status).toBe(201);
      expect(gh.requests).toHaveLength(0);
    });
  });

  // ---------------------------------------------------------------- editing a resource
  describe('editing a resource', () => {
    it.each(NOT_PUSH)('refuses changing it to "%s" on a personal account, leaving the resource as it was', async (permission) => {
      const resource = await makeResource({ provider: 'github', providerConfig: CONFIG });
      gh.state.ownerType = 'User';
      const res = await (await admin()).patch(`/api/resources/${resource.id}`).send({ providerConfig: { ...CONFIG, permission } });
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('permission_not_enforceable');
      expect((await Resource.findById(resource.id))?.providerConfig).toEqual(CONFIG);
    });

    it('refuses pointing a resource at a personal account\'s repo with a non-push permission', async () => {
      const resource = await makeResource({ provider: 'github', providerConfig: { ...CONFIG, permission: 'admin' } });
      gh.state.ownerType = 'User';
      const res = await (await admin())
        .patch(`/api/resources/${resource.id}`)
        .send({ providerConfig: { ...CONFIG, permission: 'admin' } });
      expect(res.status).toBe(400); // the resource predates this rule; saving it again re-checks it
    });

    it('allows push on a personal account, and any permission on an organisation', async () => {
      const resource = await makeResource({ provider: 'github', providerConfig: CONFIG });
      const agent = await admin();
      gh.state.ownerType = 'User';
      expect((await agent.patch(`/api/resources/${resource.id}`).send({ providerConfig: { ...CONFIG, permission: 'push' } })).status).toBe(200);
      gh.state.ownerType = 'Organization';
      const res = await agent.patch(`/api/resources/${resource.id}`).send({ providerConfig: { ...CONFIG, permission: 'maintain' } });
      expect(res.status).toBe(200);
      expect(res.body.resource.providerConfig.permission).toBe('maintain');
    });

    it('does not ask GitHub when the edit does not touch the configuration', async () => {
      const resource = await makeResource({ provider: 'github', providerConfig: { ...CONFIG, permission: 'admin' } });
      const res = await (await admin()).patch(`/api/resources/${resource.id}`).send({ name: 'Renamed', isActive: false });
      expect(res.status).toBe(200);
      expect(gh.requests).toHaveLength(0);
    });
  });

  // ---------------------------------------------------------------- right before granting
  describe('checked again before granting', () => {
    function withWorker() {
      const provider = new GitHubProvider({ getToken: () => getEnv().GITHUB_TOKEN, fetch: gh.fetch, timeoutMs: 800 });
      return makeWorld({ provider });
    }
    const pending = (owner: { _id: unknown }, permission: string) =>
      makeRequest(owner._id as string, {
        status: 'provisioning',
        resourceSnapshot: { name: 'Repo', provider: 'github', providerConfig: { ...CONFIG, permission } },
        githubUsername: 'alice',
        targetKey: 'github:acme/secret-repo/alice',
      });

    it('the worker refuses a "read" grant on a personal repo before recording an attempt or writing anything', async () => {
      // The resource was saved while the repo belonged to an organisation, then it moved to a personal account.
      gh.state.ownerType = 'User';
      const w = withWorker();
      const owner = await makeUser();
      const request = await pending(owner, 'pull');

      await w.tick();
      const doc = await AccessRequest.findById(request._id);
      expect(doc?.status).toBe('grant_failed');
      expect(doc?.grantAttemptedAt ?? null).toBeNull();
      expect(doc?.failureReason).toMatch(/personal GitHub account/);
      expect(gh.writes()).toHaveLength(0);
      expect(gh.hasInvitation('alice')).toBe(false);
    });

    it('closing that request does not call revoke, because Lapse never granted anything', async () => {
      gh.state.ownerType = 'User';
      const w = withWorker();
      const owner = await makeUser();
      const approver = await makeUser({ role: 'approver' });
      const request = await pending(owner, 'pull');
      await w.tick();

      await transitionRequest({
        requestId: request.id as string,
        action: 'revoke',
        actor: { kind: 'user', role: 'approver' },
        actorUserId: String(approver._id),
      });
      await w.tick();
      const doc = await AccessRequest.findById(request._id);
      expect(doc?.status).toBe('revoked');
      expect(doc?.events.map((e) => e.action)).toContain('revoke_skipped');
      expect(gh.writes()).toHaveLength(0);
    });

    it('the worker grants "read" on an organisation repo as asked', async () => {
      gh.state.ownerType = 'Organization';
      const w = withWorker();
      const request = await pending(await makeUser(), 'pull');
      await w.tick();
      expect((await AccessRequest.findById(request._id))?.status).toBe('awaiting_acceptance');
      expect(gh.writes()[0]?.body).toEqual({ permission: 'pull' });
    });

    it('the worker grants push on a personal repo', async () => {
      gh.state.ownerType = 'User';
      const w = withWorker();
      const request = await pending(await makeUser(), 'push');
      await w.tick();
      expect((await AccessRequest.findById(request._id))?.status).toBe('awaiting_acceptance');
    });

    it('does not grant if GitHub will not say who owns the repo', async () => {
      gh.state.ownerType = undefined;
      const w = withWorker();
      const request = await pending(await makeUser(), 'pull');
      await w.tick();
      const doc = await AccessRequest.findById(request._id);
      expect(doc?.status).toBe('grant_failed');
      expect(doc?.grantAttemptedAt ?? null).toBeNull();
      expect(gh.writes()).toHaveLength(0);
    });

    it('the provider itself also refuses in grant(), so it holds even if called without the worker\'s preflight', async () => {
      gh.state.ownerType = 'User';
      const provider = new GitHubProvider({ getToken: () => FAKE_TOKEN, fetch: gh.fetch });
      const target = {
        requestId: 'r',
        targetKey: 'github:acme/secret-repo/alice',
        provider: 'github' as const,
        providerConfig: { ...CONFIG, permission: 'triage' },
        githubUsername: 'alice',
      };
      await expect(provider.grant(target)).rejects.toBeInstanceOf(GitHubError);
      expect(gh.writes()).toHaveLength(0);
      await expect(provider.preflight(target)).rejects.toMatchObject({ kind: 'refused' });
    });

    it('does not block revoking or checking on an old resource that now breaks the rule', async () => {
      gh.state.ownerType = 'User';
      gh.seedCollaborator('alice');
      const provider = new GitHubProvider({ getToken: () => FAKE_TOKEN, fetch: gh.fetch });
      const target = {
        requestId: 'r',
        targetKey: 'github:acme/secret-repo/alice',
        provider: 'github' as const,
        providerConfig: { ...CONFIG, permission: 'pull' },
        githubUsername: 'alice',
      };
      expect(await provider.check(target)).toMatchObject({ state: 'active' });
      await provider.revoke(target);
      expect(gh.has('alice')).toBe(false);
    });
  });
});
