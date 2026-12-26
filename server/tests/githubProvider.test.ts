import { inspect } from 'node:util';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { GrantTarget } from '../src/providers/GrantProvider';
import { GitHubError, GitHubProvider } from '../src/providers/githubProvider';
import { FAKE_TOKEN, makeFakeGitHub, type FakeGitHub } from './helpers/fakeGitHub';

const target = (overrides: Partial<GrantTarget> = {}): GrantTarget => ({
  requestId: 'r1',
  targetKey: 'github:acme/secret-repo/alice',
  provider: 'github',
  providerConfig: { owner: 'acme', repo: 'secret-repo', permission: 'push' },
  githubUsername: 'alice',
  ...overrides,
});

function make(gh: FakeGitHub, options: { timeoutMs?: number; token?: string | undefined } = {}) {
  return new GitHubProvider({
    getToken: () => ('token' in options ? options.token : FAKE_TOKEN),
    fetch: gh.fetch,
    ...(options.timeoutMs ? { timeoutMs: options.timeoutMs } : {}),
  });
}

/** Runs something that must fail, and returns the failure. */
async function failure(work: Promise<unknown>): Promise<GitHubError> {
  try {
    await work;
  } catch (err) {
    expect(err).toBeInstanceOf(GitHubError);
    return err as GitHubError;
  }
  throw new Error('expected a failure, but it succeeded');
}

afterEach(() => vi.restoreAllMocks());

describe('GitHub provider (against a fake GitHub)', () => {
  // ---------------------------------------------------------------- check
  describe('check', () => {
    it('reports a collaborator as active', async () => {
      const gh = makeFakeGitHub();
      gh.seedCollaborator('Alice');
      expect(await make(gh).check(target())).toEqual({ state: 'active', ref: 'collaborator:alice' });
    });

    it('reports a pending invitation as invited, not active', async () => {
      const gh = makeFakeGitHub();
      gh.seedInvitation('alice');
      expect(await make(gh).check(target())).toMatchObject({ state: 'invited' });
    });

    it('reports nothing when the person is not there, but only after confirming the repo is reachable', async () => {
      const gh = makeFakeGitHub();
      expect(await make(gh).check(target())).toEqual({ state: 'none' });
      // The 404 on the collaborator was followed by a look at the repository itself.
      const paths = gh.requests.map((r) => `${r.method} ${r.path.split('?')[0]}`);
      expect(paths).toEqual([
        'GET /repos/acme/secret-repo/collaborators/alice',
        'GET /repos/acme/secret-repo',
        'GET /repos/acme/secret-repo/invitations',
      ]);
    });

    it('ignores an expired invitation: it can no longer be accepted', async () => {
      const gh = makeFakeGitHub();
      gh.seedInvitation('alice', true);
      expect(await make(gh).check(target())).toEqual({ state: 'none' });
    });

    it('finds an invitation on a later page', async () => {
      const gh = makeFakeGitHub();
      for (let i = 0; i < 150; i += 1) gh.seedInvitation(`someone${i}`);
      gh.seedInvitation('alice');
      expect(await make(gh).check(target())).toMatchObject({ state: 'invited' });
    });
  });

  // ---------------------------------------------------------------- the 404 trap
  describe('a 404 is not believed until the repository is confirmed reachable', () => {
    it('check: a repo the token cannot see is a failure, never "no access"', async () => {
      const gh = makeFakeGitHub();
      gh.seedCollaborator('alice'); // she really does have access
      gh.state.repoVisible = false;
      const err = await failure(make(gh).check(target()));
      expect(err.kind).toBe('repo_not_reachable');
    });

    it('revoke: a hidden repo is a failure, so the revoke is retried instead of being called done', async () => {
      const gh = makeFakeGitHub();
      gh.seedCollaborator('alice');
      gh.state.repoVisible = false;
      gh.state.deleteMissingStatus = 404;
      const err = await failure(make(gh).revoke(target()));
      expect(err.kind).toBe('repo_not_reachable');
      expect(gh.has('alice')).toBe(true); // she still has access, and Lapse knows it did not finish
    });

    it('revoke: a 404 from DELETE means "already gone" only once the repo is confirmed reachable', async () => {
      const gh = makeFakeGitHub();
      gh.state.deleteMissingStatus = 404;
      await expect(make(gh).revoke(target())).resolves.toBeUndefined();
      const paths = gh.requests.map((r) => `${r.method} ${r.path.split('?')[0]}`);
      expect(paths.slice(0, 3)).toEqual([
        'GET /users/alice',
        'DELETE /repos/acme/secret-repo/collaborators/alice',
        'GET /repos/acme/secret-repo',
      ]);
    });

    it('revoke: a token that can see the repo but not manage it is a failure', async () => {
      const gh = makeFakeGitHub();
      gh.seedCollaborator('alice');
      gh.state.admin = false;
      const err = await failure(make(gh).revoke(target()));
      expect(err.kind).toBe('missing_permission');
      expect(gh.has('alice')).toBe(true);
    });

    it('grant: a 404 on PUT with a hidden repo is "repo not reachable", not "user not found"', async () => {
      const gh = makeFakeGitHub();
      gh.state.repoVisible = false;
      expect((await failure(make(gh).grant(target()))).kind).toBe('repo_not_reachable');
    });

    it('grant: a 404 on PUT with a reachable repo means the GitHub user does not exist', async () => {
      const gh = makeFakeGitHub();
      gh.state.unknownUsers.add('alice');
      expect((await failure(make(gh).grant(target()))).kind).toBe('user_not_found');
    });
  });

  // ---------------------------------------------------------------- failures that must be retried
  describe('every kind of failure throws, so it is retried', () => {
    const operations: Array<[string, (p: GitHubProvider) => Promise<unknown>]> = [
      ['check', (p) => p.check(target())],
      ['grant', (p) => p.grant(target())],
      ['revoke', (p) => p.revoke(target())],
    ];

    describe.each(operations)('%s', (_name, run) => {
      it('a bad token (401)', async () => {
        const gh = makeFakeGitHub();
        gh.state.validToken = 'some-other-token';
        expect((await failure(run(make(gh)))).kind).toBe('bad_token');
      });

      it('no token configured', async () => {
        const gh = makeFakeGitHub();
        expect((await failure(run(make(gh, { token: undefined })))).kind).toBe('not_configured');
        expect(gh.requests).toHaveLength(0);
      });

      it('a missing permission (403)', async () => {
        const gh = makeFakeGitHub();
        gh.state.admin = false;
        expect((await failure(run(make(gh)))).kind).toBe('missing_permission');
      });

      it('a rate limit, as 403 with the limit used up', async () => {
        const gh = makeFakeGitHub();
        gh.state.rateLimit = '403';
        expect((await failure(run(make(gh)))).kind).toBe('rate_limited');
      });

      it('a rate limit, as 429', async () => {
        const gh = makeFakeGitHub();
        gh.state.rateLimit = '429';
        expect((await failure(run(make(gh)))).kind).toBe('rate_limited');
      });

      it('a timeout', async () => {
        const gh = makeFakeGitHub();
        gh.state.hang = true;
        expect((await failure(run(make(gh, { timeoutMs: 60 })))).kind).toBe('timeout');
      });

      it('a network error', async () => {
        const gh = makeFakeGitHub();
        gh.state.networkDown = true;
        expect((await failure(run(make(gh)))).kind).toBe('network');
      });

      it('a GitHub outage (5xx)', async () => {
        const gh = makeFakeGitHub();
        gh.state.serverError = true;
        expect((await failure(run(make(gh)))).kind).toBe('server_error');
      });

      it('a redirect, which is never followed with the token attached', async () => {
        const gh = makeFakeGitHub();
        gh.state.redirect = true;
        expect((await failure(run(make(gh)))).kind).toBe('redirect');
        expect(gh.requests.every((r) => r.redirect === 'manual')).toBe(true);
      });
    });

    it('a timeout part-way through an operation counts the whole operation, not each request', async () => {
      const gh = makeFakeGitHub();
      gh.state.repoVisible = true;
      const slow = vi.fn(gh.fetch);
      const provider = new GitHubProvider({
        getToken: () => FAKE_TOKEN,
        timeoutMs: 120,
        fetch: async (...args) => {
          await new Promise((resolve) => setTimeout(resolve, 70));
          return slow(...args);
        },
      });
      // check = collaborator GET (70ms) + repo GET (70ms): over the 120 ms budget.
      expect((await failure(provider.check(target()))).kind).toBe('timeout');
    });
  });

  // ---------------------------------------------------------------- grant
  describe('grant', () => {
    it('sends an invitation, and reports it as invited with the permission from the resource', async () => {
      const gh = makeFakeGitHub();
      const result = await make(gh).grant(target());
      expect(result).toMatchObject({ state: 'invited', ref: expect.stringMatching(/^invitation:\d+$/) });
      expect(gh.writes()).toEqual([
        expect.objectContaining({ method: 'PUT', path: '/repos/acme/secret-repo/collaborators/alice', body: { permission: 'push' } }),
      ]);
      expect(gh.hasInvitation('alice')).toBe(true);
      expect(gh.has('alice')).toBe(false); // an invitation is not access
    });

    it('reports active when GitHub adds the person straight away', async () => {
      const gh = makeFakeGitHub();
      gh.state.addDirectly = true;
      expect(await make(gh).grant(target())).toEqual({ state: 'active', ref: 'collaborator:alice' });
    });

    it('is idempotent: existing access or a pending invitation is reported without another write', async () => {
      const gh = makeFakeGitHub();
      gh.seedCollaborator('alice');
      expect(await make(gh).grant(target())).toMatchObject({ state: 'active' });
      expect(gh.writes()).toHaveLength(0);

      const other = makeFakeGitHub();
      other.seedInvitation('alice');
      expect(await make(other).grant(target())).toMatchObject({ state: 'invited' });
      expect(other.writes()).toHaveLength(0);
    });

    it('twice in a row sends one invitation', async () => {
      const gh = makeFakeGitHub();
      const provider = make(gh);
      const first = await provider.grant(target());
      const second = await provider.grant(target());
      expect(second).toEqual(first);
      expect(gh.writes()).toHaveLength(1);
    });

    it('refuses when the username is the repository owner, before any request is made', async () => {
      const gh = makeFakeGitHub();
      for (const name of ['acme', 'ACME', 'Acme']) {
        const err = await failure(make(gh).grant(target({ githubUsername: name })));
        expect(err.kind).toBe('refused');
        expect(err.message).toMatch(/owns acme\/secret-repo/);
      }
      expect(gh.requests).toHaveLength(0);
    });

    it('check refuses the owner too, so a request for it fails before anything is recorded as attempted', async () => {
      const gh = makeFakeGitHub();
      expect((await failure(make(gh).check(target({ githubUsername: 'acme' })))).kind).toBe('refused');
      expect(gh.requests).toHaveLength(0);
    });

    it('refuses an invalid resource configuration', async () => {
      const gh = makeFakeGitHub();
      const bad = target({ providerConfig: { owner: 'acme', repo: 'secret-repo', permission: 'god' } });
      expect((await failure(make(gh).grant(bad))).kind).toBe('refused');
      expect((await failure(make(gh).grant(target({ githubUsername: undefined as unknown as string })))).kind).toBe('refused');
    });

    it('a username with odd characters cannot change which URL is called', async () => {
      const gh = makeFakeGitHub();
      await make(gh).grant(target({ githubUsername: '../../admin' }));
      expect(gh.requests.every((r) => r.path.startsWith('/repos/acme/secret-repo'))).toBe(true);
      expect(gh.requests[0]?.path).toContain('..%2F..%2Fadmin');
    });
  });

  // ---------------------------------------------------------------- revoke
  describe('revoke', () => {
    it('removes a collaborator', async () => {
      const gh = makeFakeGitHub();
      gh.seedCollaborator('alice');
      await make(gh).revoke(target());
      expect(gh.has('alice')).toBe(false);
    });

    it('cancels a pending invitation, so it cannot be accepted after the grant ended', async () => {
      const gh = makeFakeGitHub();
      gh.seedInvitation('alice');
      await make(gh).revoke(target());
      expect(gh.hasInvitation('alice')).toBe(false);
      expect(gh.writes().some((r) => /\/invitations\/\d+$/.test(r.path) && r.method === 'DELETE')).toBe(true);
    });

    it('cancels an expired invitation as well', async () => {
      const gh = makeFakeGitHub();
      gh.seedInvitation('alice', true);
      await make(gh).revoke(target());
      expect(gh.hasInvitation('alice')).toBe(false);
    });

    it('leaves other people and their invitations alone', async () => {
      const gh = makeFakeGitHub();
      gh.seedCollaborator('alice');
      gh.seedCollaborator('bob');
      gh.seedInvitation('carol');
      await make(gh).revoke(target());
      expect(gh.has('bob')).toBe(true);
      expect(gh.hasInvitation('carol')).toBe(true);
    });

    it('is idempotent: already gone is success', async () => {
      const gh = makeFakeGitHub();
      await make(gh).revoke(target());
      await make(gh).revoke(target());
    });

    it('finds the invitation on a later page', async () => {
      const gh = makeFakeGitHub();
      for (let i = 0; i < 150; i += 1) gh.seedInvitation(`someone${i}`);
      gh.seedInvitation('alice');
      await make(gh).revoke(target());
      expect(gh.hasInvitation('alice')).toBe(false);
      expect(gh.hasInvitation('someone0')).toBe(true);
    });

    it('fails, to be retried, if access is still there afterwards', async () => {
      const gh = makeFakeGitHub();
      gh.seedCollaborator('alice');
      gh.state.deleteIsBroken = true; // GitHub says 204 but nothing was removed
      const err = await failure(make(gh).revoke(target()));
      expect(err.message).toMatch(/still has access/);
    });

    it('catches an invitation accepted while the revoke was running, and the retry then removes them', async () => {
      const gh = makeFakeGitHub();
      gh.seedInvitation('alice');
      let accepted = false;
      gh.state.beforeRequest = (req) => {
        // Alice accepts just as Lapse tries to cancel the invitation.
        if (!accepted && req.method === 'DELETE' && /\/invitations\/\d+$/.test(req.path)) {
          accepted = true;
          gh.accept('alice');
        }
      };
      const provider = make(gh);
      const err = await failure(provider.revoke(target()));
      expect(err.message).toMatch(/still has access/);
      expect(gh.has('alice')).toBe(true);

      await provider.revoke(target()); // the retry
      expect(gh.has('alice')).toBe(false);
    });

    it('does nothing for the repository owner: they cannot be removed and Lapse never added them', async () => {
      const gh = makeFakeGitHub();
      await make(gh).revoke(target({ githubUsername: 'acme' }));
      expect(gh.requests).toHaveLength(0);
    });

    it('a failure half-way (invitations cannot be listed) is reported, not swallowed', async () => {
      const gh = makeFakeGitHub();
      gh.seedCollaborator('alice');
      const original = gh.fetch;
      const flaky = new GitHubProvider({
        getToken: () => FAKE_TOKEN,
        fetch: (async (input: string | URL | Request, init?: RequestInit) => {
          if (String(input).includes('/invitations')) return new Response(JSON.stringify({ message: 'Server Error' }), { status: 502 });
          return original(input, init);
        }) as typeof fetch,
      });
      expect((await failure(flaky.revoke(target()))).kind).toBe('server_error');
      expect(gh.has('alice')).toBe(false); // the collaborator was removed; the invitation step then failed and is retried
    });
  });

  // ---------------------------------------------------------------- secrets
  describe('the token', () => {
    it('is sent only as a bearer header to the GitHub API', async () => {
      const gh = makeFakeGitHub();
      await make(gh).check(target());
      expect(gh.requests.every((r) => r.authorization === `Bearer ${FAKE_TOKEN}`)).toBe(true);
    });

    it('never appears in any error message, even if GitHub or the network repeats it back', async () => {
      const gh = makeFakeGitHub();
      gh.state.echoInErrors = `(you sent ${FAKE_TOKEN})`;
      const messages: string[] = [];
      const scenarios: Array<(g: FakeGitHub) => void> = [
        (g) => (g.state.validToken = 'other'),
        (g) => (g.state.admin = false),
        (g) => (g.state.rateLimit = '403'),
        (g) => (g.state.rateLimit = '429'),
        (g) => (g.state.serverError = true),
        (g) => (g.state.repoVisible = false),
        (g) => (g.state.redirect = true),
        (g) => (g.state.networkDown = true),
        (g) => (g.state.unknownUsers = new Set(['alice'])),
      ];
      for (const scenario of scenarios) {
        const world = makeFakeGitHub();
        world.state.echoInErrors = gh.state.echoInErrors;
        scenario(world);
        for (const run of [
          (p: GitHubProvider) => p.check(target()),
          (p: GitHubProvider) => p.grant(target()),
          (p: GitHubProvider) => p.revoke(target()),
        ]) {
          try {
            await run(make(world));
          } catch (err) {
            messages.push(`${(err as Error).message} ${(err as Error).stack ?? ''}`);
          }
        }
      }
      expect(messages.length).toBeGreaterThan(10);
      expect(messages.filter((m) => m.includes(FAKE_TOKEN))).toEqual([]);
    });

    it('is not printed by the provider, or visible when the provider is logged or serialised', async () => {
      const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((level) => vi.spyOn(console, level).mockImplementation(() => undefined));
      const gh = makeFakeGitHub();
      const provider = make(gh);
      gh.seedCollaborator('alice');
      await provider.check(target());
      await provider.grant(target());
      await provider.revoke(target());
      gh.state.validToken = 'nope';
      await failure(provider.check(target()));

      const printed = spies.flatMap((spy) => spy.mock.calls.flat().map(String)).join('\n');
      expect(printed).not.toContain(FAKE_TOKEN);
      expect(inspect(provider, { depth: 5, showHidden: true })).not.toContain(FAKE_TOKEN);
      expect(JSON.stringify(provider)).not.toContain(FAKE_TOKEN);
    });
  });
});
