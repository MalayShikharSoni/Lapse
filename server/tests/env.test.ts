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
