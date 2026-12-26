import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app';
import { loginThrottle } from '../src/middleware/loginThrottle';
import { AuditEvent, Resource, User } from '../src/models';
import { clearTestDb, startTestDb, stopTestDb } from './helpers/db';
import { makeResource, makeUser, signedInAgent } from './helpers/factories';

const github = { owner: 'acme', repo: 'secret-repo', permission: 'push' };

describe('resource catalog', () => {
  beforeAll(async () => {
    await startTestDb();
    await Promise.all([User.init(), Resource.init(), AuditEvent.init()]);
  });
  afterAll(stopTestDb);
  beforeEach(async () => {
    await clearTestDb();
    loginThrottle.clear();
  });

  async function admin() {
    return signedInAgent((await makeUser({ role: 'admin' })).email);
  }

  describe('who can see and change what', () => {
    it('needs a signed-in user', async () => {
      expect((await request(createApp()).get('/api/resources')).status).toBe(401);
    });

    it('shows requesters and approvers only active resources, and admins all of them', async () => {
      const active = await makeResource({ name: 'Active' });
      const inactive = await makeResource({ name: 'Inactive', isActive: false });

      for (const role of ['requester', 'approver'] as const) {
        const agent = await signedInAgent((await makeUser({ role })).email);
        const list = await agent.get('/api/resources');
        expect(list.body.resources.map((r: { name: string }) => r.name)).toEqual(['Active']);
        expect((await agent.get(`/api/resources/${active.id}`)).status).toBe(200);
        expect((await agent.get(`/api/resources/${inactive.id}`)).status).toBe(404);
      }

      const adminAgent = await admin();
      const all = await adminAgent.get('/api/resources');
      expect(all.body.resources.map((r: { name: string }) => r.name)).toEqual(['Active', 'Inactive']);
      expect((await adminAgent.get(`/api/resources/${inactive.id}`)).status).toBe(200);
    });

    it.each(['requester', 'approver'] as const)('refuses a %s creating or editing', async (role) => {
      const resource = await makeResource();
      const agent = await signedInAgent((await makeUser({ role })).email);
      const create = await agent.post('/api/resources').send({ name: 'X', provider: 'simulated', maxDurationMinutes: 60 });
      const edit = await agent.patch(`/api/resources/${resource.id}`).send({ name: 'Y' });
      expect(create.status).toBe(403);
      expect(edit.status).toBe(403);
      expect(await Resource.countDocuments()).toBe(1);
    });
  });

  describe('create', () => {
    it('creates a simulated resource with an empty config and records an audit event', async () => {
      const agent = await admin();
      const res = await agent
        .post('/api/resources')
        .send({ name: 'Sim', provider: 'simulated', maxDurationMinutes: 60, description: 'for tests' });
      expect(res.status).toBe(201);
      expect(res.body.resource).toMatchObject({
        name: 'Sim',
        provider: 'simulated',
        providerConfig: {},
        isActive: true,
        maxDurationMinutes: 60,
      });
      const [event] = await AuditEvent.find({ action: 'resource_created' });
      expect(event).toMatchObject({ entityId: res.body.resource.id, meta: { name: 'Sim', provider: 'simulated' } });
    });

    it('creates a GitHub resource with owner, repo and permission', async () => {
      const res = await (await admin())
        .post('/api/resources')
        .send({ name: 'Repo', provider: 'github', providerConfig: github, maxDurationMinutes: 120 });
      expect(res.status).toBe(201);
      expect(res.body.resource.providerConfig).toEqual(github);
    });

    it.each([
      ['a missing permission', { owner: 'acme', repo: 'r' }],
      ['an unknown permission', { ...github, permission: 'root' }],
      ['a bad owner', { ...github, owner: '-bad' }],
      ['a bad repo name', { ...github, repo: '..' }],
      ['a token stored on the resource', { ...github, token: 'ghp_secret' }],
      ['any other unknown key', { ...github, apiKey: 'x' }],
    ])('rejects a GitHub config with %s', async (_label, providerConfig) => {
      const res = await (await admin())
        .post('/api/resources')
        .send({ name: 'Repo', provider: 'github', providerConfig, maxDurationMinutes: 60 });
      expect(res.status).toBe(400);
      expect(await Resource.countDocuments()).toBe(0);
    });

    it('rejects any settings on a simulated resource, and a GitHub resource with none', async () => {
      const agent = await admin();
      const sim = await agent
        .post('/api/resources')
        .send({ name: 'S', provider: 'simulated', providerConfig: { token: 'x' }, maxDurationMinutes: 60 });
      const gh = await agent.post('/api/resources').send({ name: 'G', provider: 'github', maxDurationMinutes: 60 });
      expect(sim.status).toBe(400);
      expect(gh.status).toBe(400);
    });

    it.each([
      ['an unknown provider', { provider: 'aws' }],
      ['zero duration', { maxDurationMinutes: 0 }],
      ['a fractional duration', { maxDurationMinutes: 1.5 }],
      ['an empty name', { name: '  ' }],
    ])('rejects %s', async (_label, patch) => {
      const res = await (await admin())
        .post('/api/resources')
        .send({ name: 'R', provider: 'simulated', maxDurationMinutes: 60, ...patch });
      expect(res.status).toBe(400);
    });

    it('rejects a duplicate name', async () => {
      const agent = await admin();
      const body = { name: 'Same', provider: 'simulated', maxDurationMinutes: 60 };
      expect((await agent.post('/api/resources').send(body)).status).toBe(201);
      const again = await agent.post('/api/resources').send(body);
      expect(again.status).toBe(409);
      expect(again.body.error.code).toBe('name_taken');
    });
  });

  describe('edit', () => {
    it('changes fields and records what changed', async () => {
      const resource = await makeResource({ name: 'Old name', maxDurationMinutes: 60 });
      const res = await (await admin())
        .patch(`/api/resources/${resource.id}`)
        .send({ name: 'New name', maxDurationMinutes: 90, description: 'updated' });
      expect(res.status).toBe(200);
      expect(res.body.resource).toMatchObject({ name: 'New name', maxDurationMinutes: 90, description: 'updated' });
      const [event] = await AuditEvent.find({ action: 'resource_updated' });
      expect(event?.meta).toMatchObject({
        changes: { name: { from: 'Old name', to: 'New name' }, maxDurationMinutes: { from: 60, to: 90 } },
      });
    });

    it('checks the provider config against the resource own provider', async () => {
      const gh = await makeResource({ provider: 'github' });
      const sim = await makeResource({ provider: 'simulated' });
      const agent = await admin();
      expect((await agent.patch(`/api/resources/${gh.id}`).send({ providerConfig: { owner: 'x' } })).status).toBe(400);
      expect(
        (await agent.patch(`/api/resources/${gh.id}`).send({ providerConfig: { ...github, token: 'x' } })).status,
      ).toBe(400);
      expect((await agent.patch(`/api/resources/${sim.id}`).send({ providerConfig: github })).status).toBe(400);
      const ok = await agent.patch(`/api/resources/${gh.id}`).send({ providerConfig: { ...github, repo: 'other' } });
      expect(ok.status).toBe(200);
      expect(ok.body.resource.providerConfig.repo).toBe('other');
    });

    it('does not allow changing the provider, or sending unknown fields', async () => {
      const resource = await makeResource();
      const agent = await admin();
      expect((await agent.patch(`/api/resources/${resource.id}`).send({ provider: 'github' })).status).toBe(400);
      expect((await agent.patch(`/api/resources/${resource.id}`).send({ _id: 'x' })).status).toBe(400);
      expect((await Resource.findById(resource._id))?.provider).toBe('simulated');
    });

    it('deactivates and reactivates, with their own audit events', async () => {
      const resource = await makeResource();
      const agent = await admin();
      const off = await agent.patch(`/api/resources/${resource.id}`).send({ isActive: false });
      expect(off.body.resource.isActive).toBe(false);
      await agent.patch(`/api/resources/${resource.id}`).send({ isActive: true });
      expect(await AuditEvent.countDocuments({ action: 'resource_deactivated' })).toBe(1);
      expect(await AuditEvent.countDocuments({ action: 'resource_activated' })).toBe(1);
    });

    it('does nothing and writes no audit event when nothing changes', async () => {
      const resource = await makeResource({ name: 'Same' });
      const res = await (await admin()).patch(`/api/resources/${resource.id}`).send({ name: 'Same' });
      expect(res.status).toBe(200);
      expect(await AuditEvent.countDocuments()).toBe(0);
    });

    it('rejects an empty update, a duplicate name and an unknown id', async () => {
      const a = await makeResource({ name: 'A' });
      await makeResource({ name: 'B' });
      const agent = await admin();
      expect((await agent.patch(`/api/resources/${a.id}`).send({})).status).toBe(400);
      expect((await agent.patch(`/api/resources/${a.id}`).send({ name: 'B' })).status).toBe(409);
      expect((await agent.patch('/api/resources/aaaaaaaaaaaaaaaaaaaaaaaa').send({ name: 'Z' })).status).toBe(404);
      expect((await agent.patch('/api/resources/not-an-id').send({ name: 'Z' })).status).toBe(400);
    });
  });
});
