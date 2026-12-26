import { permissionProblem, type GitHubOwnerType } from '../domain/githubPermission';
import type { AccessState, GrantProvider, GrantTarget } from './GrantProvider';

/**
 * Gives and removes access to ONE GitHub repository by adding and removing a collaborator.
 *
 * What makes GitHub awkward, and what this file does about it:
 *
 * - 404 is ambiguous. GitHub answers 404 both for "that thing does not exist" and for "your
 *   token is not allowed to see this repository". So a 404 on a collaborator or invitation is
 *   believed ONLY after a second request confirms the token can still reach the repository
 *   (and has admin rights on it). If it cannot, that is a failure, never "already gone".
 * - Every failure throws: a bad token (401), a missing permission or rate limit (403, 429),
 *   a timeout, a network error, a 5xx. The worker retries revokes forever and sends a failed
 *   grant to `grant_failed`, so nothing is ever mistaken for success.
 * - An invitation that has not been accepted is not access, but it must still be cancelled
 *   when access is revoked, or the person could accept it after the grant has ended.
 * - After removing access, revoke looks again and only succeeds if nothing is left, which
 *   also covers someone accepting an invitation while the revoke was running.
 *
 * The token is held in a private field and a closure, is only ever sent in the Authorization
 * header, and is scrubbed from every error message this file produces.
 */

export type GitHubErrorKind =
  | 'not_configured' // no token
  | 'bad_token' // 401
  | 'missing_permission' // 403 that is not a rate limit, or a repository the token is not admin on
  | 'rate_limited' // 429, or 403 with the limit used up
  | 'repo_not_reachable' // 404 on the repository itself: missing, or hidden from this token
  | 'user_not_found'
  | 'refused' // Lapse will not do this (for example, the user owns the repository)
  | 'timeout'
  | 'network'
  | 'server_error' // 5xx
  | 'redirect' // 3xx: the repository moved; never follow it with a token attached
  | 'unexpected';

export class GitHubError extends Error {
  constructor(
    readonly kind: GitHubErrorKind,
    message: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = 'GitHubError';
  }
}

export interface GitHubProviderOptions {
  /** Read each time it is needed, so a changed token is picked up. Never logged. */
  getToken: () => string | undefined;
  /** The whole of one operation (several requests) must finish within this. */
  timeoutMs?: number;
  /** Injected in tests. Defaults to the global fetch. */
  fetch?: typeof fetch;
  baseUrl?: string;
}

interface RepoConfig {
  owner: string;
  repo: string;
  permission: string;
}

interface Context {
  token: string;
  deadline: number;
}

interface Reply {
  status: number;
  body: unknown;
}

interface Invitation {
  id: number;
  login: string;
  expired: boolean;
}

const PERMISSIONS = ['pull', 'triage', 'push', 'maintain', 'admin'];
const PAGE_SIZE = 100;
const MAX_PAGES = 20;

export class GitHubProvider implements GrantProvider {
  readonly #getToken: () => string | undefined;
  readonly #fetch: typeof fetch;
  readonly #baseUrl: string;
  readonly #timeoutMs: number;

  constructor(options: GitHubProviderOptions) {
    this.#getToken = options.getToken;
    this.#fetch = options.fetch ?? ((...args) => fetch(...args));
    this.#baseUrl = (options.baseUrl ?? 'https://api.github.com').replace(/\/+$/, '');
    this.#timeoutMs = options.timeoutMs ?? 12_000;
  }

  // ------------------------------------------------------------------ GrantProvider

  async check(target: GrantTarget): Promise<AccessState> {
    const cfg = this.configOf(target);
    const username = this.usernameOf(target);
    this.refuseOwner(cfg, username);
    const ctx = this.begin();
    return this.scrubbed(ctx, async () => this.stateOf(cfg, await this.currentLogin(target, username, ctx), ctx));
  }

  async grant(target: GrantTarget): Promise<Exclude<AccessState, { state: 'none' }>> {
    const cfg = this.configOf(target);
    const username = this.usernameOf(target);
    this.refuseOwner(cfg, username);
    const ctx = this.begin();
    return this.scrubbed(ctx, async () => this.doGrant(cfg, await this.currentLogin(target, username, ctx), ctx));
  }

  private async doGrant(cfg: RepoConfig, username: string, ctx: Context): Promise<Exclude<AccessState, { state: 'none' }>> {

    // Idempotent: access or a pending invitation that is already there is reported, not repeated.
    const existing = await this.stateOf(cfg, username, ctx);
    if (existing.state !== 'none') return existing;

    // Checked again right before writing, in case the repo moved to another kind of owner since.
    await this.enforcePermissionPolicy(cfg, ctx);

    const reply = await this.send('PUT', `${this.collaborator(cfg, username)}`, ctx, { permission: cfg.permission });
    if (reply.status === 201) {
      // An invitation was sent; it is not access until the person accepts.
      const id = (reply.body as { id?: unknown } | undefined)?.id;
      if (typeof id !== 'number') throw this.unexpected('PUT', reply, 'the invitation had no id');
      return { state: 'invited', ref: `invitation:${id}` };
    }
    if (reply.status === 204) return { state: 'active', ref: `collaborator:${username.toLowerCase()}` };
    if (reply.status === 404) {
      await this.confirmReachable(cfg, ctx); // throws if the token cannot see the repository
      throw new GitHubError('user_not_found', `GitHub user "${username}" was not found`, 404);
    }
    throw this.unexpected('PUT', reply);
  }

  async revoke(target: GrantTarget): Promise<void> {
    const cfg = this.configOf(target);
    const username = this.usernameOf(target);
    // The owner cannot be removed, and Lapse never added them: nothing to undo.
    if (!target.githubAccountId && username.toLowerCase() === cfg.owner.toLowerCase()) return;
    const ctx = this.begin();
    return this.scrubbed(ctx, async () => {
      // An account that cannot be found is a failure, never "already gone": access follows a
      // renamed account, while its old name answers 404 like someone who has no access.
      const { login } = await this.account(target.githubAccountId ?? username, ctx);
      if (login.toLowerCase() === cfg.owner.toLowerCase()) return;
      await this.doRevoke(cfg, login, ctx);
    });
  }

  /** The account's name today. Without a saved id, the name on the request is all there is. */
  private async currentLogin(target: GrantTarget, username: string, ctx: Context): Promise<string> {
    return target.githubAccountId ? (await this.account(target.githubAccountId, ctx)).login : username;
  }

  /** Looks an account up by durable id (number) or by username (string). Throws if there is none. */
  private async account(who: number | string, ctx: Context): Promise<{ id: number; login: string }> {
    const path = typeof who === 'number' ? `/user/${who}` : `/users/${encodeURIComponent(who)}`;
    const reply = await this.send('GET', path, ctx);
    if (reply.status === 404) {
      const name = typeof who === 'number' ? `account ${who}` : `"${who}"`;
      throw new GitHubError(
        'user_not_found',
        `GitHub user ${name} was not found (renamed or deleted?); check the repository's collaborators by hand`,
        404,
      );
    }
    const { id, login } = (reply.body ?? {}) as { id?: unknown; login?: unknown };
    if (reply.status !== 200 || typeof id !== 'number' || typeof login !== 'string') throw this.unexpected('GET', reply);
    return { id, login };
  }

  private async doRevoke(cfg: RepoConfig, username: string, ctx: Context): Promise<void> {

    // 1. Remove the collaborator. 404 means "not a collaborator" only once the repo is confirmed reachable.
    const removed = await this.send('DELETE', this.collaborator(cfg, username), ctx);
    if (removed.status === 404) await this.confirmReachable(cfg, ctx);
    else if (removed.status !== 204) throw this.unexpected('DELETE', removed);

    // 2. Cancel a pending (or expired) invitation, so it cannot be accepted later.
    for (const invitation of await this.invitations(cfg, ctx)) {
      if (invitation.login.toLowerCase() !== username.toLowerCase()) continue;
      const cancelled = await this.send('DELETE', `${this.repoPath(cfg)}/invitations/${invitation.id}`, ctx);
      if (cancelled.status === 404) await this.confirmReachable(cfg, ctx);
      else if (cancelled.status !== 204) throw this.unexpected('DELETE', cancelled);
    }

    // 3. Only succeed if nothing is left (someone may have accepted while we were working).
    const after = await this.stateOf(cfg, username, ctx);
    if (after.state !== 'none') {
      throw new GitHubError('unexpected', `${username} still has ${after.state === 'active' ? 'access' : 'a pending invitation'} after removal`);
    }
  }

  // ------------------------------------------------------------------ what GitHub says now

  /** Collaborator, else pending invitation, else nothing. Every 404 is checked before it is believed. */
  private async stateOf(cfg: RepoConfig, username: string, ctx: Context): Promise<AccessState> {
    const reply = await this.send('GET', this.collaborator(cfg, username), ctx);
    if (reply.status === 204) return { state: 'active', ref: `collaborator:${username.toLowerCase()}` };
    if (reply.status !== 404) throw this.unexpected('GET', reply);

    await this.confirmReachable(cfg, ctx);
    const invitation = (await this.invitations(cfg, ctx)).find(
      (candidate) => candidate.login.toLowerCase() === username.toLowerCase() && !candidate.expired,
    );
    return invitation ? { state: 'invited', ref: `invitation:${invitation.id}` } : { state: 'none' };
  }

  /**
   * The check that makes a 404 mean something: the token can see the repository and may
   * manage it. Throws otherwise, so "gone" is never concluded from a token that is blind.
   */
  private async confirmReachable(cfg: RepoConfig, ctx: Context): Promise<GitHubOwnerType | undefined> {
    const reply = await this.send('GET', this.repoPath(cfg), ctx);
    if (reply.status === 404) {
      throw new GitHubError(
        'repo_not_reachable',
        `The token cannot see ${cfg.owner}/${cfg.repo} (GitHub answers 404 for a missing repository and for one the token cannot access)`,
        404,
      );
    }
    if (reply.status !== 200) throw this.unexpected('GET', reply);
    const permissions = (reply.body as { permissions?: { admin?: unknown } } | undefined)?.permissions;
    if (permissions && permissions.admin !== true) {
      throw new GitHubError('missing_permission', `The token does not have admin rights on ${cfg.owner}/${cfg.repo}`, 200);
    }
    const type = (reply.body as { owner?: { type?: unknown } } | undefined)?.owner?.type;
    if (type === 'Organization') return 'organization';
    return typeof type === 'string' ? 'personal' : undefined; // "User" (or anything that is not an organisation)
  }

  // ------------------------------------------------------------------ permission policy

  /**
   * Whether the repository belongs to a personal account or an organisation. This matters because
   * GitHub ignores the requested permission on personal repositories (see domain/githubPermission).
   * Anything that stops us finding out is a failure: an unknown owner type is never assumed to be fine.
   */
  async ownerType(config: { owner: string; repo: string }): Promise<GitHubOwnerType> {
    const cfg: RepoConfig = { ...config, permission: 'push' };
    const ctx = this.begin();
    return this.scrubbed(ctx, () => this.requireOwnerType(cfg, ctx));
  }

  private async requireOwnerType(cfg: RepoConfig, ctx: Context): Promise<GitHubOwnerType> {
    const type = await this.confirmReachable(cfg, ctx);
    if (!type) throw new GitHubError('unexpected', `GitHub did not say what kind of account owns ${cfg.owner}/${cfg.repo}`);
    return type;
  }

  /** Throws if this resource's permission would be shown but not enforced by GitHub. */
  private async enforcePermissionPolicy(cfg: RepoConfig, ctx: Context): Promise<void> {
    const problem = permissionProblem(await this.requireOwnerType(cfg, ctx), cfg.permission);
    if (problem) throw new GitHubError('refused', `${cfg.owner}/${cfg.repo}: ${problem}`);
  }

  /** Called by the worker before it records that a grant was attempted: a refusal here changes nothing at GitHub. */
  async preflight(target: GrantTarget): Promise<{ accountId: number }> {
    const cfg = this.configOf(target);
    const username = this.usernameOf(target);
    this.refuseOwner(cfg, username);
    const ctx = this.begin();
    return this.scrubbed(ctx, async () => {
      await this.enforcePermissionPolicy(cfg, ctx);
      const account = await this.account(target.githubAccountId ?? username, ctx);
      this.refuseOwner(cfg, account.login);
      return { accountId: account.id };
    });
  }

  private async invitations(cfg: RepoConfig, ctx: Context): Promise<Invitation[]> {
    const found: Invitation[] = [];
    for (let page = 1; page <= MAX_PAGES; page += 1) {
      const reply = await this.send('GET', `${this.repoPath(cfg)}/invitations?per_page=${PAGE_SIZE}&page=${page}`, ctx);
      if (reply.status !== 200 || !Array.isArray(reply.body)) throw this.unexpected('GET', reply);
      for (const item of reply.body as Array<{ id?: unknown; invitee?: { login?: unknown } | null; expired?: unknown }>) {
        if (typeof item.id === 'number' && typeof item.invitee?.login === 'string') {
          found.push({ id: item.id, login: item.invitee.login, expired: item.expired === true });
        }
      }
      if (reply.body.length < PAGE_SIZE) return found;
    }
    // Too many to be sure the person is not further down the list: do not guess.
    throw new GitHubError('unexpected', `More than ${MAX_PAGES * PAGE_SIZE} pending invitations; cannot list them all`);
  }

  // ------------------------------------------------------------------ HTTP

  /** Whatever goes wrong, the secret never leaves in an error message. */
  private async scrubbed<T>(ctx: Context, work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (err) {
      if (err instanceof GitHubError && err.message.includes(ctx.token)) {
        throw new GitHubError(err.kind, this.scrub(err.message, ctx), err.status);
      }
      throw err;
    }
  }

  private begin(): Context {
    const token = this.#getToken();
    if (!token) throw new GitHubError('not_configured', 'GITHUB_TOKEN is not set');
    return { token, deadline: Date.now() + this.#timeoutMs };
  }

  /**
   * One request. Returns the reply for any status the caller may want to interpret
   * (2xx, 404, 422, other 4xx); throws for the ones that are always a failure.
   */
  private async send(method: string, path: string, ctx: Context, body?: unknown): Promise<Reply> {
    const remaining = ctx.deadline - Date.now();
    if (remaining <= 0) throw new GitHubError('timeout', `GitHub ${method} ${path} timed out`);

    let response: Response;
    try {
      response = await this.#fetch(`${this.#baseUrl}${path}`, {
        method,
        redirect: 'manual', // never send the token anywhere GitHub did not name
        signal: AbortSignal.timeout(remaining),
        headers: {
          Accept: 'application/vnd.github+json',
          Authorization: `Bearer ${ctx.token}`,
          'X-GitHub-Api-Version': '2022-11-28',
          'User-Agent': 'lapse-access-worker',
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    } catch (err) {
      const name = err instanceof Error ? err.name : '';
      if (name === 'TimeoutError' || name === 'AbortError') {
        throw new GitHubError('timeout', `GitHub ${method} ${path} timed out`);
      }
      throw new GitHubError('network', this.scrub(`GitHub ${method} ${path} failed: ${err instanceof Error ? err.message : String(err)}`, ctx));
    }

    const parsed = await this.readBody(response);
    const status = response.status;
    const detail = this.describe(parsed, ctx);

    if (status === 401) throw new GitHubError('bad_token', `GitHub rejected the token (401)${detail}`, status);
    if (status === 429 || (status === 403 && this.isRateLimited(response, parsed))) {
      throw new GitHubError('rate_limited', `GitHub rate limit reached (${status})${this.retryHint(response)}`, status);
    }
    if (status === 403) {
      throw new GitHubError('missing_permission', `GitHub refused ${method} ${path}: the token lacks permission (403)${detail}`, status);
    }
    if (status >= 500) throw new GitHubError('server_error', `GitHub had a problem (${status}) on ${method} ${path}`, status);
    if (status >= 300 && status < 400) {
      throw new GitHubError('redirect', `GitHub redirected ${method} ${path} (${status}); the repository may have moved`, status);
    }
    return { status, body: parsed };
  }

  private async readBody(response: Response): Promise<unknown> {
    if (response.status === 204) return undefined;
    try {
      return (await response.json()) as unknown;
    } catch {
      return undefined;
    }
  }

  private isRateLimited(response: Response, body: unknown): boolean {
    if (response.headers.get('x-ratelimit-remaining') === '0') return true;
    if (response.headers.get('retry-after')) return true;
    const message = (body as { message?: unknown } | undefined)?.message;
    return typeof message === 'string' && /rate limit|abuse/i.test(message);
  }

  private retryHint(response: Response): string {
    const after = response.headers.get('retry-after');
    return after ? `; retry after ${after}s` : '';
  }

  private describe(body: unknown, ctx: Context): string {
    const message = (body as { message?: unknown } | undefined)?.message;
    return typeof message === 'string' ? `: ${this.scrub(message, ctx).slice(0, 200)}` : '';
  }

  private unexpected(method: string, reply: Reply, why = ''): GitHubError {
    const message = (reply.body as { message?: unknown } | undefined)?.message;
    const text = typeof message === 'string' ? `: ${message.slice(0, 200)}` : '';
    return new GitHubError('unexpected', `Unexpected GitHub answer to ${method} (${reply.status})${why ? `, ${why}` : ''}${text}`, reply.status);
  }

  /** Belt and braces: the token is never in a message, whatever GitHub or the network said. */
  private scrub(text: string, ctx: Context): string {
    return ctx.token ? text.split(ctx.token).join('[token]') : text;
  }

  // ------------------------------------------------------------------ the target

  private configOf(target: GrantTarget): RepoConfig {
    const { owner, repo, permission } = target.providerConfig as Partial<RepoConfig>;
    if (typeof owner !== 'string' || typeof repo !== 'string' || typeof permission !== 'string' || !PERMISSIONS.includes(permission)) {
      throw new GitHubError('refused', 'The resource has no valid GitHub owner, repo and permission');
    }
    return { owner, repo, permission };
  }

  private usernameOf(target: GrantTarget): string {
    if (!target.githubUsername) throw new GitHubError('refused', 'The request has no GitHub username');
    return target.githubUsername;
  }

  private refuseOwner(cfg: RepoConfig, username: string): void {
    if (username.toLowerCase() === cfg.owner.toLowerCase()) {
      throw new GitHubError('refused', `${username} owns ${cfg.owner}/${cfg.repo}; the owner already has full access and cannot be added`);
    }
  }

  private repoPath(cfg: RepoConfig): string {
    return `/repos/${encodeURIComponent(cfg.owner)}/${encodeURIComponent(cfg.repo)}`;
  }

  private collaborator(cfg: RepoConfig, username: string): string {
    return `${this.repoPath(cfg)}/collaborators/${encodeURIComponent(username)}`;
  }
}
