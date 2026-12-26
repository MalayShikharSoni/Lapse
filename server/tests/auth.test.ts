import jwt from 'jsonwebtoken';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app';
import { loginThrottle } from '../src/middleware/loginThrottle';
import { User } from '../src/models';
import { COOKIE_NAME } from '../src/services/authService';
import { clearTestDb, startTestDb, stopTestDb } from './helpers/db';
import { PASSWORD, makeUser, signedInAgent } from './helpers/factories';

const app = () => createApp();

describe('auth', () => {
  beforeAll(async () => {
    await startTestDb();
    await User.init();
  });
  afterAll(stopTestDb);
  beforeEach(async () => {
    await clearTestDb();
    loginThrottle.clear();
  });

  describe('signup', () => {
    const body = { email: 'New@Example.com', password: 'long-enough-pw', name: 'New Person' };

    it('creates a requester, signs them in and never returns the hash', async () => {
      const res = await request(app()).post('/api/auth/signup').send(body);
      expect(res.status).toBe(201);
      expect(res.body.user).toMatchObject({ email: 'new@example.com', role: 'requester', isDisabled: false });
      expect(JSON.stringify(res.body)).not.toContain('passwordHash');
      expect(res.headers['set-cookie']?.[0]).toContain(`${COOKIE_NAME}=`);

      const stored = await User.findOne({ email: 'new@example.com' });
      expect(stored?.passwordHash).toBeTruthy();
      expect(stored?.passwordHash).not.toBe(body.password);
      expect(stored?.passwordHash.startsWith('$2')).toBe(true);
    });

    it.each(['admin', 'approver'])('ignores a role of "%s" sent in the body', async (role) => {
      const res = await request(app()).post('/api/auth/signup').send({ ...body, role });
      expect(res.status).toBe(201);
      expect(res.body.user.role).toBe('requester');
      expect((await User.findOne({ email: 'new@example.com' }))?.role).toBe('requester');
    });

    it('ignores other privileged fields too', async () => {
      const res = await request(app()).post('/api/auth/signup').send({ ...body, isDisabled: true, passwordHash: 'x' });
      expect(res.status).toBe(201);
      expect(res.body.user.isDisabled).toBe(false);
    });

    it('rejects a duplicate email in any letter case', async () => {
      await request(app()).post('/api/auth/signup').send(body);
      const res = await request(app()).post('/api/auth/signup').send({ ...body, email: 'new@example.COM' });
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('email_taken');
    });

    it.each([
      ['short password', { password: 'short' }],
      ['password over 72 bytes', { password: 'x'.repeat(73) }],
      ['bad email', { email: 'not-an-email' }],
      ['empty name', { name: '  ' }],
    ])('rejects %s with 400', async (_label, patch) => {
      const res = await request(app()).post('/api/auth/signup').send({ ...body, ...patch });
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('validation_error');
    });
  });

  describe('login, me and logout', () => {
    it('answers a malformed body with 400 and keeps it, password and all, out of the log', async () => {
      const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      const res = await request(createApp())
        .post('/api/auth/login')
        .set('Content-Type', 'application/json')
        .send('{"email":"a@b.co","password":"do-not-log-me",}');
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('invalid_body');
      expect(log).not.toHaveBeenCalled();
      log.mockRestore();
    });

    it('sets an httpOnly, SameSite=Lax session cookie', async () => {
      const user = await makeUser();
      const res = await request(app()).post('/api/auth/login').send({ email: user.email, password: PASSWORD });
      expect(res.status).toBe(200);
      const cookie = res.headers['set-cookie']?.[0] ?? '';
      expect(cookie).toContain('HttpOnly');
      expect(cookie).toContain('SameSite=Lax');
      expect(cookie).toContain('Path=/');
      expect(cookie).not.toContain('Secure'); // only in production
      // The token holds the id only, not the role.
      const token = decodeURIComponent(cookie.split(';')[0]?.split('=')[1] ?? '');
      const payload = jwt.decode(token) as Record<string, unknown>;
      expect(payload.sub).toBe(user.id);
      expect(payload).not.toHaveProperty('role');
    });

    it('gives the same answer for a wrong password and an unknown email', async () => {
      const user = await makeUser();
      const wrong = await request(app()).post('/api/auth/login').send({ email: user.email, password: 'wrong-password' });
      const unknown = await request(app()).post('/api/auth/login').send({ email: 'nobody@example.com', password: 'wrong-password' });
      expect(wrong.status).toBe(401);
      expect(unknown.status).toBe(401);
      expect(wrong.body).toEqual(unknown.body);
    });

    it('does not let a disabled user log in', async () => {
      const user = await makeUser({ isDisabled: true });
      const res = await request(app()).post('/api/auth/login').send({ email: user.email, password: PASSWORD });
      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('account_disabled');
      expect(res.headers['set-cookie']).toBeUndefined();
    });

    it('returns the current user from /me and 401 without a cookie', async () => {
      const user = await makeUser({ role: 'approver' });
      const agent = await signedInAgent(user.email);
      const me = await agent.get('/api/auth/me');
      expect(me.status).toBe(200);
      expect(me.body.user).toMatchObject({ email: user.email, role: 'approver' });

      expect((await request(app()).get('/api/auth/me')).status).toBe(401);
    });

    it('logout clears the cookie', async () => {
      const user = await makeUser();
      const agent = await signedInAgent(user.email);
      const out = await agent.post('/api/auth/logout');
      expect(out.status).toBe(204);
      expect(out.headers['set-cookie']?.[0]).toMatch(new RegExp(`${COOKIE_NAME}=;`));
      expect((await agent.get('/api/auth/me')).status).toBe(401);
    });

    it('throttles repeated failed logins for the same email, then recovers', async () => {
      const user = await makeUser();
      for (let i = 0; i < 10; i += 1) {
        const res = await request(app()).post('/api/auth/login').send({ email: user.email, password: 'nope-nope-nope' });
        expect(res.status).toBe(401);
      }
      const blocked = await request(app()).post('/api/auth/login').send({ email: user.email, password: PASSWORD });
      expect(blocked.status).toBe(429);
      expect(blocked.headers['retry-after']).toBeDefined();
      loginThrottle.clear();
      const ok = await request(app()).post('/api/auth/login').send({ email: user.email, password: PASSWORD });
      expect(ok.status).toBe(200);
    });
  });

  describe('the database, not the token, decides who you are', () => {
    it('rejects a token signed with another secret', async () => {
      const user = await makeUser();
      const forged = jwt.sign({}, 'some-other-secret-some-other-secret-1234', { subject: user.id });
      const res = await request(app()).get('/api/auth/me').set('Cookie', `${COOKIE_NAME}=${forged}`);
      expect(res.status).toBe(401);
    });

    it('rejects an expired token', async () => {
      const user = await makeUser();
      const expired = jwt.sign({}, process.env.JWT_SECRET as string, { subject: user.id, expiresIn: -10 });
      const res = await request(app()).get('/api/auth/me').set('Cookie', `${COOKIE_NAME}=${expired}`);
      expect(res.status).toBe(401);
    });

    it('rejects an unsigned token', async () => {
      const user = await makeUser();
      const none = jwt.sign({ sub: user.id }, '', { algorithm: 'none' });
      const res = await request(app()).get('/api/auth/me').set('Cookie', `${COOKIE_NAME}=${none}`);
      expect(res.status).toBe(401);
    });

    it('rejects a valid token whose user no longer exists', async () => {
      const user = await makeUser();
      const agent = await signedInAgent(user.email);
      await User.deleteOne({ _id: user._id });
      expect((await agent.get('/api/auth/me')).status).toBe(401);
    });

    it('applies a role change immediately, with the same cookie', async () => {
      const user = await makeUser({ role: 'admin' });
      const agent = await signedInAgent(user.email);
      expect((await agent.get('/api/users')).status).toBe(200);

      await User.updateOne({ _id: user._id }, { role: 'requester' }); // demoted behind the cookie's back
      expect((await agent.get('/api/users')).status).toBe(403);
      expect((await agent.get('/api/auth/me')).body.user.role).toBe('requester');
    });

    it('refuses an existing cookie as soon as the user is disabled', async () => {
      const user = await makeUser();
      const agent = await signedInAgent(user.email);
      expect((await agent.get('/api/auth/me')).status).toBe(200);
      await User.updateOne({ _id: user._id }, { isDisabled: true });
      expect((await agent.get('/api/auth/me')).status).toBe(401);
    });
  });
});
