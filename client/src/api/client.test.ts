import { afterEach, describe, expect, it, vi } from 'vitest';
import { api, ApiError, serverNow, setSignedOutHandler } from './client';

function reply(status: number, body?: unknown, headers: Record<string, string> = {}) {
  return new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
}

afterEach(() => {
  vi.unstubAllGlobals();
  setSignedOutHandler(undefined);
});

describe('api client', () => {
  it('sends the login cookie and JSON, and returns the parsed answer', async () => {
    const fetchMock = vi.fn(async () => reply(200, { ok: true }));
    vi.stubGlobal('fetch', fetchMock);
    expect(await api('/things', { method: 'POST', body: { a: 1 } })).toEqual({ ok: true });
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('/api/things');
    expect(init).toMatchObject({ method: 'POST', credentials: 'same-origin', body: '{"a":1}' });
  });

  it('turns the server\'s error shape into an ApiError', async () => {
    vi.stubGlobal('fetch', async () => reply(409, { error: { code: 'duplicate_open_request', message: 'There is already one', details: { x: 1 } } }));
    await expect(api('/requests')).rejects.toMatchObject({ status: 409, code: 'duplicate_open_request', message: 'There is already one', details: { x: 1 } });
  });

  it('copes with an error that is not JSON at all (a proxy page, say)', async () => {
    vi.stubGlobal('fetch', async () => new Response('<html>Bad gateway</html>', { status: 502 }));
    await expect(api('/requests')).rejects.toMatchObject({ status: 502, code: 'unknown' });
  });

  it('reports an unreachable server as a "network" problem', async () => {
    vi.stubGlobal('fetch', async () => {
      throw new TypeError('Failed to fetch');
    });
    const err = await api('/requests').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ status: 0, code: 'network' });
  });

  it('returns nothing for 204', async () => {
    vi.stubGlobal('fetch', async () => new Response(null, { status: 204 }));
    expect(await api('/auth/logout', { method: 'POST' })).toBeUndefined();
  });

  it('signs the person out when a page they were using answers 401, but not while signing in', async () => {
    const handler = vi.fn();
    setSignedOutHandler(handler);
    vi.stubGlobal('fetch', async () => reply(401, { error: { code: 'unauthenticated', message: 'Please sign in' } }));
    await api('/requests').catch(() => undefined);
    expect(handler).toHaveBeenCalledTimes(1);
    await api('/auth/login', { method: 'POST', body: {}, allowUnauthenticated: true }).catch(() => undefined);
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it('follows the server\'s clock, so a countdown is right even if this device\'s clock is wrong', async () => {
    const serverTime = Date.now() + 5 * 60_000; // the server is five minutes ahead
    vi.stubGlobal('fetch', async () => reply(200, {}, { date: new Date(serverTime).toUTCString() }));
    await api('/health');
    expect(Math.abs(serverNow() - serverTime)).toBeLessThan(3000); // the Date header only has whole seconds
  });
});
