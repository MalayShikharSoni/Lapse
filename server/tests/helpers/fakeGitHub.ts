/**
 * A small, stateful imitation of the parts of the GitHub REST API the provider uses.
 * Tests hand its `fetch` to the provider; nothing here (or anywhere in the tests) reaches the
 * real GitHub. It reproduces GitHub's awkward habits on purpose, above all that a repository
 * the token cannot see answers 404 exactly like one that does not exist.
 */
export const FAKE_TOKEN = 'ghp_FAKE0123456789abcdefghijklmnopqrstuv';

export interface RecordedRequest {
  method: string;
  path: string;
  authorization: string | null;
  redirect: string | undefined;
  body: unknown;
}

interface Invitation {
  id: number;
  login: string;
  expired: boolean;
}

export function makeFakeGitHub(repo = { owner: 'acme', name: 'secret-repo' }) {
  const state = {
    /** Which token GitHub accepts. Anything else is a 401. */
    validToken: FAKE_TOKEN as string,
    /** false: the repo exists but this token cannot see it. GitHub answers 404 to everything about it. */
    repoVisible: true,
    /** Who owns the repo: a personal account ("User") or an organisation. undefined: GitHub does not say. */
    ownerType: 'Organization' as 'User' | 'Organization' | undefined,
    /** false: the token can see the repo but cannot manage it. */
    admin: true,
    collaborators: new Set<string>(),
    invitations: [] as Invitation[],
    unknownUsers: new Set<string>(),
    nextInvitationId: 1000,
    /** true: adding someone makes them a collaborator at once (e.g. an organisation member). */
    addDirectly: false,
    /** What DELETE collaborator says when the person is not a collaborator. */
    deleteMissingStatus: 204,
    /** DELETE collaborator claims success but removes nothing. */
    deleteIsBroken: false,
    rateLimit: false as false | '403' | '429',
    serverError: false,
    redirect: false,
    hang: false,
    networkDown: false,
    /** Text GitHub puts in its error messages (to prove a token echoed back is scrubbed). */
    echoInErrors: '',
    /** Runs before each request is answered: lets a test change the world mid-operation. */
    beforeRequest: undefined as undefined | ((req: RecordedRequest) => void),
  };
  const requests: RecordedRequest[] = [];
  // Every login exists unless listed in unknownUsers; ids are handed out when first asked for.
  const ids = new Map<string, number>();
  let nextUserId = 5000;
  const idOf = (login: string) => {
    if (!ids.has(login)) ids.set(login, nextUserId++);
    return ids.get(login) as number;
  };

  const json = (status: number, body?: unknown, headers: Record<string, string> = {}) =>
    new Response(body === undefined ? null : JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json', ...headers },
    });
  const error = (status: number, message: string, headers: Record<string, string> = {}) =>
    json(status, { message: `${message}${state.echoInErrors ? ` ${state.echoInErrors}` : ''}` }, headers);

  const fakeFetch = async (input: string | URL | Request, init: RequestInit = {}): Promise<Response> => {
    const url = new URL(String(input));
    const recorded: RecordedRequest = {
      method: init.method ?? 'GET',
      path: url.pathname + url.search,
      authorization: new Headers(init.headers).get('authorization'),
      redirect: init.redirect,
      body: typeof init.body === 'string' ? (JSON.parse(init.body) as unknown) : undefined,
    };
    requests.push(recorded);

    if (state.networkDown) throw new TypeError('fetch failed: connect ECONNREFUSED');
    if (state.hang) {
      await new Promise<never>((_, reject) => {
        const signal = init.signal;
        if (!signal) return; // would hang forever: the provider must always pass a signal
        if (signal.aborted) reject(signal.reason);
        signal.addEventListener('abort', () => reject(signal.reason));
      });
    }
    state.beforeRequest?.(recorded);

    if (state.redirect) return new Response(null, { status: 301, headers: { location: 'https://api.github.com/repositories/1' } });
    if (state.serverError) return error(503, 'Service Unavailable');
    if (state.rateLimit === '429') return error(429, 'Too many requests', { 'retry-after': '60' });
    if (state.rateLimit === '403') {
      return error(403, 'API rate limit exceeded', { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '1700000000' });
    }
    if (recorded.authorization !== `Bearer ${state.validToken}`) return error(401, 'Bad credentials');

    const byName = /^\/users\/([^/]+)$/.exec(url.pathname);
    if (byName) {
      const login = decodeURIComponent(byName[1] as string).toLowerCase();
      return state.unknownUsers.has(login) ? error(404, 'Not Found') : json(200, { id: idOf(login), login });
    }
    const byId = /^\/user\/(\d+)$/.exec(url.pathname);
    if (byId) {
      const found = [...ids].find(([, id]) => id === Number(byId[1]));
      return found ? json(200, { id: found[1], login: found[0] }) : error(404, 'Not Found');
    }

    const base = `/repos/${repo.owner}/${repo.name}`;
    if (!url.pathname.startsWith(base)) return error(404, 'Not Found');
    // The trap: a repo the token cannot see looks exactly like a repo that is not there.
    if (!state.repoVisible) return error(404, 'Not Found');
    const rest = url.pathname.slice(base.length);

    if (rest === '' && recorded.method === 'GET') {
      return json(200, {
        name: repo.name,
        owner: state.ownerType ? { login: repo.owner, type: state.ownerType } : { login: repo.owner },
        permissions: { admin: state.admin, push: true, pull: true },
      });
    }
    if (!state.admin) return error(403, 'Must have admin rights to Repository.');

    const collab = /^\/collaborators\/([^/]+)$/.exec(rest);
    if (collab) {
      const login = decodeURIComponent(collab[1] as string).toLowerCase();
      if (recorded.method === 'GET') return state.collaborators.has(login) ? json(204) : error(404, 'Not Found');
      if (recorded.method === 'PUT') {
        if (state.unknownUsers.has(login)) return error(404, 'Not Found');
        if (state.collaborators.has(login)) return json(204);
        if (state.addDirectly) {
          state.collaborators.add(login);
          return json(204);
        }
        const existing = state.invitations.find((i) => i.login === login);
        const invitation = existing ?? { id: state.nextInvitationId++, login, expired: false };
        if (!existing) state.invitations.push(invitation);
        return json(201, { id: invitation.id, invitee: { login } });
      }
      if (recorded.method === 'DELETE') {
        if (!state.collaborators.has(login)) {
          return state.deleteMissingStatus === 204 ? json(204) : error(404, 'Not Found');
        }
        if (!state.deleteIsBroken) state.collaborators.delete(login);
        return json(204);
      }
    }

    if (rest === '/invitations' && recorded.method === 'GET') {
      const page = Number(url.searchParams.get('page') ?? '1');
      const perPage = Number(url.searchParams.get('per_page') ?? '30');
      const slice = state.invitations.slice((page - 1) * perPage, page * perPage);
      return json(
        200,
        slice.map((i) => ({ id: i.id, expired: i.expired, invitee: { login: i.login } })),
      );
    }
    const inv = /^\/invitations\/(\d+)$/.exec(rest);
    if (inv && recorded.method === 'DELETE') {
      const id = Number(inv[1]);
      const index = state.invitations.findIndex((i) => i.id === id);
      if (index === -1) return error(404, 'Not Found');
      state.invitations.splice(index, 1);
      return json(204);
    }
    return error(404, 'Not Found');
  };

  return {
    state,
    requests,
    fetch: fakeFetch as typeof fetch,
    /** The person accepts their invitation. */
    accept(login: string) {
      const key = login.toLowerCase();
      const index = state.invitations.findIndex((i) => i.login === key);
      if (index === -1) throw new Error(`no invitation for ${login}`);
      state.invitations.splice(index, 1);
      state.collaborators.add(key);
    },
    /** The person renames their account: access and invitations follow, the old name stops existing. */
    rename(from: string, to: string) {
      ids.set(to, idOf(from));
      ids.delete(from);
      state.unknownUsers.add(from);
      if (state.collaborators.delete(from)) state.collaborators.add(to);
      for (const invitation of state.invitations) if (invitation.login === from) invitation.login = to;
    },
    /** Someone already has access that Lapse did not give. */
    seedCollaborator(login: string) {
      state.collaborators.add(login.toLowerCase());
    },
    seedInvitation(login: string, expired = false) {
      state.invitations.push({ id: state.nextInvitationId++, login: login.toLowerCase(), expired });
    },
    has(login: string) {
      return state.collaborators.has(login.toLowerCase());
    },
    hasInvitation(login: string) {
      return state.invitations.some((i) => i.login === login.toLowerCase());
    },
    /** Requests of one kind, for assertions like "no write was made". */
    writes: () => requests.filter((r) => r.method !== 'GET'),
    reset() {
      requests.length = 0;
    },
  };
}

export type FakeGitHub = ReturnType<typeof makeFakeGitHub>;
