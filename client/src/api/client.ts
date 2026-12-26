/**
 * The one place the browser talks to the server. Always the same origin (Vite proxies /api in
 * development, Express serves both in production), so the login cookie is sent automatically.
 */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

/** How far the server's clock is ahead of this device's, so countdowns are right on a wrong clock. */
let serverOffsetMs = 0;
export const serverNow = (): number => Date.now() + serverOffsetMs;

let onSignedOut: (() => void) | undefined;
/** The auth context registers here, so any 401 sends the person back to the sign-in page. */
export function setSignedOutHandler(handler: (() => void) | undefined): void {
  onSignedOut = handler;
}

interface Options {
  method?: 'GET' | 'POST' | 'PATCH';
  body?: unknown;
  signal?: AbortSignal;
  /** A 401 is an expected answer here (signing in, or checking whether anyone is). */
  allowUnauthenticated?: boolean;
}

export async function api<T>(path: string, options: Options = {}): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`/api${path}`, {
      method: options.method ?? 'GET',
      credentials: 'same-origin',
      headers: options.body === undefined ? { Accept: 'application/json' } : { Accept: 'application/json', 'Content-Type': 'application/json' },
      ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
      ...(options.signal ? { signal: options.signal } : {}),
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') throw err;
    throw new ApiError(0, 'network', 'Cannot reach the server');
  }

  const date = response.headers.get('date');
  if (date) {
    const server = Date.parse(date);
    if (!Number.isNaN(server)) serverOffsetMs = server - Date.now();
  }

  if (response.status === 204) return undefined as T;

  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    payload = undefined;
  }

  if (!response.ok) {
    const error = (payload as { error?: { code?: string; message?: string; details?: unknown } } | undefined)?.error;
    const apiError = new ApiError(response.status, error?.code ?? 'unknown', error?.message ?? 'Something went wrong', error?.details);
    if (response.status === 401 && !options.allowUnauthenticated) onSignedOut?.();
    throw apiError;
  }
  return payload as T;
}
