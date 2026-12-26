import { describe, expect, it } from 'vitest';
import { EnvError, loadEnv } from '../src/config/env';

const valid = {
  MONGODB_URI: 'mongodb://127.0.0.1:27017/lapse',
  JWT_SECRET: 'x'.repeat(32),
};

describe('loadEnv', () => {
  it('loads from a plain object with no .env file involved', () => {
    const env = loadEnv({ ...valid });
    expect(env.MONGODB_URI).toBe(valid.MONGODB_URI);
    expect(env.PORT).toBe(4000);
    expect(env.NODE_ENV).toBe('development');
    expect(env.GITHUB_TOKEN).toBeUndefined();
    expect(env.SESSION_HOURS).toBe(8);
    expect(env.BCRYPT_ROUNDS).toBe(12);
  });

  it('rejects a bcrypt cost that is too low to be safe', () => {
    expect(() => loadEnv({ ...valid, BCRYPT_ROUNDS: '2' })).toThrow(/BCRYPT_ROUNDS/);
  });

  describe('worker settings', () => {
    it('have safe defaults: the worker is on, ticks every 5s, and the demo switch is off', () => {
      const env = loadEnv({ ...valid });
      expect(env).toMatchObject({
        WORKER_ENABLED: true,
        WORKER_INTERVAL_SECONDS: 5,
        WORKER_LEASE_SECONDS: 60,
        PROVIDER_TIMEOUT_SECONDS: 15,
        REVOKE_BACKOFF_BASE_SECONDS: 30,
        REVOKE_BACKOFF_CAP_SECONDS: 900,
        REVOKE_ATTENTION_AFTER_ATTEMPTS: 5,
        SIMULATED_REVOKE_FAILS: false,
      });
    });

    it('can be turned off', () => {
      expect(loadEnv({ ...valid, WORKER_ENABLED: 'false' }).WORKER_ENABLED).toBe(false);
      expect(() => loadEnv({ ...valid, WORKER_ENABLED: 'maybe' })).toThrow(/WORKER_ENABLED/);
    });

    it('refuses a lease that is not comfortably longer than the provider timeout', () => {
      expect(() => loadEnv({ ...valid, WORKER_LEASE_SECONDS: '20', PROVIDER_TIMEOUT_SECONDS: '15' })).toThrow(
        /WORKER_LEASE_SECONDS.*twice/,
      );
      expect(loadEnv({ ...valid, WORKER_LEASE_SECONDS: '30', PROVIDER_TIMEOUT_SECONDS: '15' }).WORKER_LEASE_SECONDS).toBe(30);
    });

    it('refuses a backoff cap below its base', () => {
      expect(() => loadEnv({ ...valid, REVOKE_BACKOFF_BASE_SECONDS: '60', REVOKE_BACKOFF_CAP_SECONDS: '30' })).toThrow(
        /REVOKE_BACKOFF_CAP_SECONDS/,
      );
    });
  });

  describe('SIMULATED_REVOKE_FAILS (development only)', () => {
    it.each(['development', 'test'])('can be turned on in %s', (NODE_ENV) => {
      expect(loadEnv({ ...valid, NODE_ENV, SIMULATED_REVOKE_FAILS: 'true' }).SIMULATED_REVOKE_FAILS).toBe(true);
    });

    it('is refused in production, so the server will not start with it', () => {
      expect(() => loadEnv({ ...valid, NODE_ENV: 'production', SIMULATED_REVOKE_FAILS: 'true' })).toThrow(
        /SIMULATED_REVOKE_FAILS.*development only/,
      );
    });

    it('is fine to leave off, or set to false, in production', () => {
      expect(loadEnv({ ...valid, NODE_ENV: 'production' }).SIMULATED_REVOKE_FAILS).toBe(false);
      expect(loadEnv({ ...valid, NODE_ENV: 'production', SIMULATED_REVOKE_FAILS: 'false' }).SIMULATED_REVOKE_FAILS).toBe(false);
    });

    it('only accepts true or false', () => {
      expect(() => loadEnv({ ...valid, SIMULATED_REVOKE_FAILS: 'yes' })).toThrow(/SIMULATED_REVOKE_FAILS/);
    });
  });

  it('fails clearly, naming every missing required variable', () => {
    expect(() => loadEnv({})).toThrow(EnvError);
    try {
      loadEnv({});
    } catch (err) {
      const message = (err as Error).message;
      expect(message).toContain('MONGODB_URI');
      expect(message).toContain('JWT_SECRET');
    }
  });

  it('rejects a short JWT secret', () => {
    expect(() => loadEnv({ ...valid, JWT_SECRET: 'short' })).toThrow(/at least 32/);
  });

  it('treats an empty GITHUB_TOKEN as unset and coerces PORT', () => {
    const env = loadEnv({ ...valid, GITHUB_TOKEN: '', PORT: '5000' });
    expect(env.GITHUB_TOKEN).toBeUndefined();
    expect(env.PORT).toBe(5000);
  });
});
