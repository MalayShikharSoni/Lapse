/**
 * A small in-process brake on password guessing: after `max` failed logins for
 * the same (ip, email) within `windowMs`, further attempts are refused until the
 * window ends. In memory only, so it resets on restart and is per server
 * instance; that is acceptable for this app's size.
 */
export interface LoginThrottleOptions {
  max?: number;
  windowMs?: number;
  now?: () => number;
}

export interface ThrottleState {
  blocked: boolean;
  retryAfterSeconds: number;
}

export function createLoginThrottle(options: LoginThrottleOptions = {}) {
  const max = options.max ?? 10;
  const windowMs = options.windowMs ?? 15 * 60_000;
  const now = options.now ?? Date.now;
  const entries = new Map<string, { count: number; first: number }>();

  function current(key: string): { count: number; first: number } | undefined {
    const entry = entries.get(key);
    if (entry && now() - entry.first >= windowMs) {
      entries.delete(key);
      return undefined;
    }
    return entry;
  }

  return {
    check(key: string): ThrottleState {
      const entry = current(key);
      if (entry && entry.count >= max) {
        return { blocked: true, retryAfterSeconds: Math.ceil((entry.first + windowMs - now()) / 1000) };
      }
      return { blocked: false, retryAfterSeconds: 0 };
    },
    fail(key: string): void {
      const entry = current(key);
      if (entry) {
        entry.count += 1;
        return;
      }
      if (entries.size > 10_000) {
        for (const k of entries.keys()) current(k); // drop expired entries
      }
      entries.set(key, { count: 1, first: now() });
    },
    reset(key: string): void {
      entries.delete(key);
    },
    clear(): void {
      entries.clear();
    },
  };
}

export const loginThrottle = createLoginThrottle();
