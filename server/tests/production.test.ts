import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app';
import { getEnv, loadEnv, resetEnvCache, trustProxyHops } from '../src/config/env';
import { loginThrottle } from '../src/middleware/loginThrottle';
import { AuditEvent, Resource, User } from '../src/models';
import { DEMO_USERS, seedDemoUsers } from '../src/services/seedService';
import { clearTestDb, startTestDb, stopTestDb } from './helpers/db';

const valid = { MONGODB_URI: 'mongodb://127.0.0.1:27017/lapse', JWT_SECRET: 'x'.repeat(32) };

/** Runs a block with NODE_ENV (and anything else) changed, then puts everything back. */
async function withEnv<T>(changes: Record<string, string | undefined>, run: () => Promise<T>): Promise<T> {
  const before = Object.fromEntries(Object.keys(changes).map((k) => [k, process.env[k]]));
  const apply = (values: Record<string, string | undefined>) => {
    for (const [k, v] of Object.entries(values)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    resetEnvCache();
  };
  apply(changes);
  try {
    return await run();
  } finally {
    apply(before);
    expect(getEnv().NODE_ENV).toBe('test');
  }
}

describe('serving the built web app', () => {
  let clientDir: string;
  const app = () => createApp({ clientDir });

  beforeAll(() => {
    clientDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lapse-client-'));
    fs.mkdirSync(path.join(clientDir, 'assets'));
    fs.writeFileSync(path.join(clientDir, 'index.html'), '<!doctype html><title>Lapse app</title>');
    fs.writeFileSync(path.join(clientDir, 'assets', 'index-abc123.js'), 'console.log("app")');
    fs.writeFileSync(path.join(clientDir, 'favicon.svg'), '<svg/>');
  });
  afterAll(() => fs.rmSync(clientDir, { recursive: true, force: true }));

  it('serves the page at /', async () => {
    const res = await request(app()).get('/');
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/html/);
    expect(res.text).toContain('Lapse app');
  });

  it('serves the page for any address that is not a file, so a refresh works anywhere', async () => {
    for (const url of ['/requests', '/requests/66b1f0f0f0f0f0f0f0f0f0f0', '/admin/users', '/login?next=%2Fapprovals']) {
      const res = await request(app()).get(url);
      expect(res.status, url).toBe(200);
      expect(res.text, url).toContain('Lapse app');
    }
  });

  it('never lets the browser keep an old copy of the page, but lets it keep hashed files for a year', async () => {
    expect((await request(app()).get('/requests')).headers['cache-control']).toBe('no-cache');
    const asset = await request(app()).get('/assets/index-abc123.js');
    expect(asset.status).toBe(200);
    expect(asset.headers['content-type']).toMatch(/javascript/);
    expect(asset.headers['cache-control']).toMatch(/max-age=31536000.*immutable/);
  });

  it('serves other files that exist, such as the icon', async () => {
    const res = await request(app()).get('/favicon.svg');
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/svg/);
  });

  it('answers a missing file with a 404, not the page', async () => {
    for (const url of ['/assets/old-file.js', '/missing.png']) {
      const res = await request(app()).get(url);
      expect(res.status, url).toBe(404);
      expect(res.text, url).not.toContain('Lapse app');
    }
  });

  it('answers an unknown /api address with a JSON 404, for every method', async () => {
    for (const method of ['get', 'post', 'patch', 'delete'] as const) {
      const res = await request(app())[method]('/api/nothing/here');
      expect(res.status, method).toBe(404);
      expect(res.headers['content-type'], method).toMatch(/json/);
      expect(res.body.error.code, method).toBe('not_found');
    }
    expect((await request(app()).get('/api')).body.error.code).toBe('not_found');
  });

  it('does not hand the page to a POST to an unknown address', async () => {
    const res = await request(app()).post('/somewhere');
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('not_found');
  });

  it('serves only the API when no web app is given', async () => {
    const res = await request(createApp()).get('/requests');
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('not_found');
  });
});

describe('behind the host\'s proxy', () => {
  beforeAll(startTestDb);
  afterAll(stopTestDb);
  beforeEach(async () => {
    await clearTestDb();
    loginThrottle.clear();
  });

  const wrongLogin = (agent: ReturnType<typeof createApp>, ip: string, email = 'nobody@example.com') =>
    request(agent).post('/api/auth/login').set('X-Forwarded-For', ip).send({ email, password: 'wrong-password-123' });

  it('trusts one proxy by default in production and none otherwise, and the setting wins', () => {
    expect(trustProxyHops(loadEnv({ ...valid, NODE_ENV: 'production' }))).toBe(1);
    expect(trustProxyHops(loadEnv({ ...valid, NODE_ENV: 'development' }))).toBe(0);
    expect(trustProxyHops(loadEnv({ ...valid, NODE_ENV: 'production', TRUST_PROXY_HOPS: '2' }))).toBe(2);
    expect(trustProxyHops(loadEnv({ ...valid, NODE_ENV: 'production', TRUST_PROXY_HOPS: '0' }))).toBe(0);
    expect(() => loadEnv({ ...valid, TRUST_PROXY_HOPS: '-1' })).toThrow(/TRUST_PROXY_HOPS/);
  });

  it('throttles the visitor\'s own address, not the proxy\'s, so one bad visitor does not lock everyone out', async () => {
    const app = createApp({ trustProxyHops: 1 });
    for (let i = 0; i < 10; i += 1) expect((await wrongLogin(app, '203.0.113.7')).status).toBe(401);
    expect((await wrongLogin(app, '203.0.113.7')).status).toBe(429);
    // A different visitor, arriving through the same proxy, is not affected.
    expect((await wrongLogin(app, '198.51.100.9')).status).toBe(401);
  });

  it('cannot be dodged by sending a made-up X-Forwarded-For', async () => {
    const app = createApp({ trustProxyHops: 1 });
    // The proxy appends the real address on the right. Whatever the visitor put on the left is ignored.
    for (let i = 0; i < 10; i += 1) expect((await wrongLogin(app, `10.0.0.${i}, 203.0.113.7`)).status).toBe(401);
    expect((await wrongLogin(app, '10.9.9.9, 203.0.113.7')).status).toBe(429);
  });

  it('without a proxy, the header is ignored and the socket address is used', async () => {
    const app = createApp({ trustProxyHops: 0 });
    for (let i = 0; i < 10; i += 1) expect((await wrongLogin(app, `10.0.0.${i}`)).status).toBe(401);
    expect((await wrongLogin(app, '10.9.9.9')).status).toBe(429);
  });

  it('marks the login cookie Secure in production, even though the proxy talks to the app over plain http', async () => {
    await withEnv({ NODE_ENV: 'production' }, async () => {
      await User.create({ email: 'rita@example.com', name: 'Rita', passwordHash: await (await import('bcryptjs')).default.hash('correct-password-1', 4), role: 'requester' });
      const res = await request(createApp({ trustProxyHops: 1 }))
        .post('/api/auth/login')
        .set('X-Forwarded-For', '203.0.113.7')
        .send({ email: 'rita@example.com', password: 'correct-password-1' });
      expect(res.status).toBe(200);
      const cookie = String(res.headers['set-cookie']);
      expect(cookie).toMatch(/Secure/);
      expect(cookie).toMatch(/HttpOnly/);
    });
  });
});

describe('demo seed in production', () => {
  beforeAll(async () => {
    await startTestDb();
    await User.init();
    await Resource.init();
  });
  afterAll(stopTestDb);
  beforeEach(clearTestDb);

  it('refuses unless the flag is set, and creates nothing', async () => {
    await withEnv({ NODE_ENV: 'production', ALLOW_DEMO_SEED_IN_PRODUCTION: undefined }, async () => {
      await expect(seedDemoUsers('demo-password')).rejects.toThrow(/ALLOW_DEMO_SEED_IN_PRODUCTION/);
    });
    for (const value of ['false', '']) {
      await withEnv({ NODE_ENV: 'production', ALLOW_DEMO_SEED_IN_PRODUCTION: value || undefined }, async () => {
        await expect(seedDemoUsers('demo-password')).rejects.toThrow(/production/);
      });
    }
    expect(await User.countDocuments()).toBe(0);
    expect(await Resource.countDocuments()).toBe(0);
  });

  it('with the flag, creates one requester, one approver, no admin, and two simulated resources', async () => {
    await withEnv({ NODE_ENV: 'production', ALLOW_DEMO_SEED_IN_PRODUCTION: 'true' }, async () => {
      const results = await seedDemoUsers('demo-password');
      expect(Object.values(results)).toHaveLength(4);
      expect(Object.values(results).every((r) => r === 'created')).toBe(true);
    });
    const users = await User.find().sort({ role: 1 });
    expect(users.map((u) => [u.email, u.role])).toEqual([
      ['approver@lapse.test', 'approver'],
      ['requester@lapse.test', 'requester'],
    ]);
    expect(await User.countDocuments({ role: 'admin' })).toBe(0);

    const resources = await Resource.find();
    expect(resources).toHaveLength(2);
    expect(resources.every((r) => r.provider === 'simulated' && r.isActive)).toBe(true);
    expect(await AuditEvent.countDocuments({ action: 'resource_created', 'actor.kind': 'system' })).toBe(2);
  });

  it('can be run again without making duplicates', async () => {
    await withEnv({ NODE_ENV: 'production', ALLOW_DEMO_SEED_IN_PRODUCTION: 'true' }, async () => {
      await seedDemoUsers('demo-password');
      const again = await seedDemoUsers('demo-password');
      expect(Object.values(again).every((r) => r === 'exists')).toBe(true);
    });
    expect(await User.countDocuments()).toBe(2);
    expect(await Resource.countDocuments()).toBe(2);
    expect(await AuditEvent.countDocuments({ action: 'resource_created' })).toBe(2);
  });

  it('the flag changes nothing outside production: the usual accounts, no resources', async () => {
    await withEnv({ ALLOW_DEMO_SEED_IN_PRODUCTION: 'true' }, async () => {
      await seedDemoUsers('demo-password');
    });
    expect(await User.countDocuments()).toBe(DEMO_USERS.length);
    expect(await Resource.countDocuments()).toBe(0);
  });
});
