import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app';
import { loginThrottle } from '../src/middleware/loginThrottle';
import { AccessRequest, AuditEvent, Resource, User } from '../src/models';
import { clearTestDb, startTestDb, stopTestDb } from './helpers/db';
import { makeRequest, makeResource, makeUser, signedInAgent } from './helpers/factories';

type Agent = Awaited<ReturnType<typeof signedInAgent>>;

async function person(role: 'requester' | 'approver' | 'admin', extra: { githubUsername?: string } = {}) {
  const user = await makeUser({ role, ...extra });
  return { user, agent: await signedInAgent(user.email) };
}

const body = (resourceId: string, overrides: Record<string, unknown> = {}) => ({
  resourceId,
  reason: 'Investigating an incident',
  durationMinutes: 60,
  ...overrides,
});

async function createVia(agent: Agent, resourceId: string, overrides: Record<string, unknown> = {}) {
  const res = await agent.post('/api/requests').send(body(resourceId, overrides));
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.request as { id: string };
}

describe('access requests', () => {
  beforeAll(async () => {
    await startTestDb();
    await Promise.all([User.init(), Resource.init(), AccessRequest.init(), AuditEvent.init()]);
  });
  afterAll(stopTestDb);
  beforeEach(async () => {
    await clearTestDb();
    loginThrottle.clear();
  });

  describe('create', () => {
    it('creates a pending request with a snapshot, a create event and a target key', async () => {
      const resource = await makeResource({ name: 'Prod DB', maxDurationMinutes: 120 });
      const { user, agent } = await person('requester');
      const res = await agent.post('/api/requests').send(body(resource.id));

      expect(res.status).toBe(201);
      expect(res.body.request).toMatchObject({
        status: 'pending',
        isOpen: true,
        reason: 'Investigating an incident',
        durationMinutes: 60,
        resourceSnapshot: { name: 'Prod DB', provider: 'simulated', providerConfig: {} },
        requester: { id: user.id },
      });
      expect(res.body.request.events).toHaveLength(1);
      expect(res.body.request.events[0]).toMatchObject({ action: 'create', toStatus: 'pending', actor: { kind: 'user', userId: user.id } });

      const stored = await AccessRequest.findById(res.body.request.id);
      expect(stored?.targetKey).toBe(`simulated:${resource.id}/${user.id}`);
    });

    it('ignores fields a client should not control', async () => {
      const resource = await makeResource();
      const { user, agent } = await person('requester');
      const other = await makeUser();
      const res = await agent
        .post('/api/requests')
        .send(body(resource.id, { status: 'active', isOpen: false, requester: other.id, targetKey: 'x', decidedBy: other.id }));
      expect(res.status).toBe(201);
      const stored = await AccessRequest.findById(res.body.request.id);
      expect(stored).toMatchObject({ status: 'pending', isOpen: true });
      expect(String(stored?.requester)).toBe(user.id);
      expect(stored?.decidedBy).toBeUndefined();
    });

    it('rejects a duration over the maximum, a bad body and unknown or inactive resources', async () => {
      const resource = await makeResource({ maxDurationMinutes: 60 });
      const inactive = await makeResource({ isActive: false });
      const { agent } = await person('requester');
      expect((await agent.post('/api/requests').send(body(resource.id, { durationMinutes: 61 }))).body.error.code).toBe('duration_too_long');
      expect((await agent.post('/api/requests').send(body(resource.id, { durationMinutes: 0 }))).status).toBe(400);
      expect((await agent.post('/api/requests').send(body(resource.id, { reason: '  ' }))).status).toBe(400);
      expect((await agent.post('/api/requests').send(body('aaaaaaaaaaaaaaaaaaaaaaaa'))).status).toBe(404);
      const off = await agent.post('/api/requests').send(body(inactive.id));
      expect(off.status).toBe(409);
      expect(off.body.error.code).toBe('resource_inactive');
      expect(await AccessRequest.countDocuments()).toBe(0);
    });

    it('needs a signed-in user', async () => {
      const resource = await makeResource();
      expect((await request(createApp()).post('/api/requests').send(body(resource.id))).status).toBe(401);
    });

    describe('GitHub resources', () => {
      it('requires a GitHub username on the profile', async () => {
        const resource = await makeResource({ provider: 'github' });
        const { agent } = await person('requester');
        const res = await agent.post('/api/requests').send(body(resource.id));
        expect(res.status).toBe(400);
        expect(res.body.error.code).toBe('github_username_required');
      });

      it('copies the username onto the request, so later profile edits change nothing', async () => {
        const resource = await makeResource({ provider: 'github' });
        const { user, agent } = await person('requester', { githubUsername: 'Octo-Cat' });
        const created = await createVia(agent, resource.id);

        await agent.patch('/api/users/me').send({ githubUsername: 'someone-else' });

        const detail = await agent.get(`/api/requests/${created.id}`);
        expect(detail.body.request.githubUsername).toBe('Octo-Cat');
        const stored = await AccessRequest.findById(created.id);
        expect(stored?.targetKey).toBe('github:acme/secret-repo/octo-cat');
        expect((await User.findById(user._id))?.githubUsername).toBe('someone-else');
      });

      it('shows the approver the GitHub username', async () => {
        const resource = await makeResource({ provider: 'github' });
        const { agent } = await person('requester', { githubUsername: 'octo-cat' });
        const approver = await person('approver');
        const created = await createVia(agent, resource.id);
        const seen = await approver.agent.get(`/api/requests/${created.id}`);
        expect(seen.body.request.githubUsername).toBe('octo-cat');
      });

      it('blocks two people claiming the same GitHub username on the same repo', async () => {
        const resource = await makeResource({ provider: 'github' });
        const a = await person('requester', { githubUsername: 'Octo-Cat' });
        const b = await person('requester', { githubUsername: 'octo-cat' });
        await createVia(a.agent, resource.id);
        const second = await b.agent.post('/api/requests').send(body(resource.id));
        expect(second.status).toBe(409);
        expect(second.body.error.code).toBe('duplicate_open_request');
      });
    });

    describe('one open request per target', () => {
      it('refuses a second open request for the same access', async () => {
        const resource = await makeResource();
        const { agent } = await person('requester');
        await createVia(agent, resource.id);
        const again = await agent.post('/api/requests').send(body(resource.id));
        expect(again.status).toBe(409);
        expect(again.body.error.code).toBe('duplicate_open_request');
      });

      it('lets two different people request the same resource', async () => {
        const resource = await makeResource();
        await createVia((await person('requester')).agent, resource.id);
        await createVia((await person('requester')).agent, resource.id);
      });

      it('lets the same person request again once the first request is finished', async () => {
        const resource = await makeResource();
        const requester = await person('requester');
        const approver = await person('approver');
        const first = await createVia(requester.agent, resource.id);
        expect((await approver.agent.post(`/api/requests/${first.id}/reject`).send({ note: 'no' })).status).toBe(200);
        await createVia(requester.agent, resource.id);
      });

      it('lets exactly one of several simultaneous requests through', async () => {
        const resource = await makeResource();
        const { agent } = await person('requester');
        const results = await Promise.all(
          Array.from({ length: 6 }, () => agent.post('/api/requests').send(body(resource.id))),
        );
        expect(results.filter((r) => r.status === 201)).toHaveLength(1);
        expect(results.filter((r) => r.status === 409)).toHaveLength(5);
        expect(await AccessRequest.countDocuments()).toBe(1);
      });
    });
  });

  describe('a requester never sees someone else\'s request', () => {
    async function setup() {
      const resource = await makeResource();
      const a = await person('requester');
      const b = await person('requester');
      const approver = await person('approver');
      const admin = await person('admin');
      const aReq = await createVia(a.agent, resource.id);
      const bReq = await createVia(b.agent, resource.id);
      return { resource, a, b, approver, admin, aReq, bReq };
    }

    it('lists only their own requests', async () => {
      const { a, b, aReq, bReq } = await setup();
      const listA = await a.agent.get('/api/requests');
      const listB = await b.agent.get('/api/requests');
      expect(listA.body.requests.map((r: { id: string }) => r.id)).toEqual([aReq.id]);
      expect(listB.body.requests.map((r: { id: string }) => r.id)).toEqual([bReq.id]);
      expect(listA.body.total).toBe(1);
    });

    it('refuses scope=all, and ignores attempts to filter by another requester', async () => {
      const { a, b, aReq } = await setup();
      const all = await a.agent.get('/api/requests?scope=all');
      expect(all.status).toBe(403);
      const sneaky = await a.agent.get(`/api/requests?requester=${b.user.id}&scope=mine`);
      expect(sneaky.status).toBe(200);
      expect(sneaky.body.requests.map((r: { id: string }) => r.id)).toEqual([aReq.id]);
    });

    it('answers 404, as if it did not exist, for another requester\'s request on every route', async () => {
      const { a, bReq } = await setup();
      const probes = [
        a.agent.get(`/api/requests/${bReq.id}`),
        a.agent.post(`/api/requests/${bReq.id}/cancel`),
        a.agent.post(`/api/requests/${bReq.id}/revoke`).send({ reason: 'x' }),
      ];
      for (const res of await Promise.all(probes)) {
        expect(res.status).toBe(404);
        expect(res.body.error.code).toBe('not_found');
      }
      const stored = await AccessRequest.findById(bReq.id);
      expect(stored?.status).toBe('pending');
      expect(stored?.events).toHaveLength(1);
    });

    it('gives a nonexistent id and someone else\'s id the same answer', async () => {
      const { a, bReq } = await setup();
      const other = await a.agent.get(`/api/requests/${bReq.id}`);
      const missing = await a.agent.get('/api/requests/aaaaaaaaaaaaaaaaaaaaaaaa');
      expect(other.status).toBe(missing.status);
      expect(other.body).toEqual(missing.body);
    });

    it('does not let a requester decide or retry anything', async () => {
      const { a, aReq, bReq } = await setup();
      for (const id of [aReq.id, bReq.id]) {
        expect((await a.agent.post(`/api/requests/${id}/approve`).send({})).status).toBe(403);
        expect((await a.agent.post(`/api/requests/${id}/reject`).send({ note: 'x' })).status).toBe(403);
        expect((await a.agent.post(`/api/requests/${id}/retry`)).status).toBe(403);
      }
    });

    it('lets approvers and admins see everyone\'s requests, with the requester\'s name', async () => {
      const { approver, admin, a, aReq, bReq } = await setup();
      for (const viewer of [approver, admin]) {
        const list = await viewer.agent.get('/api/requests?scope=all');
        expect(list.body.requests.map((r: { id: string }) => r.id).sort()).toEqual([aReq.id, bReq.id].sort());
        const one = list.body.requests.find((r: { id: string }) => r.id === aReq.id);
        expect(one.requester).toMatchObject({ id: a.user.id, name: a.user.name });
        expect((await viewer.agent.get(`/api/requests/${bReq.id}`)).status).toBe(200);
      }
    });

    it('limits scope=mine for an approver to their own requests', async () => {
      const { approver, resource } = await setup();
      const own = await createVia(approver.agent, resource.id);
      const list = await approver.agent.get('/api/requests?scope=mine');
      expect(list.body.requests.map((r: { id: string }) => r.id)).toEqual([own.id]);
    });

    it('hides provider error text from the requester but shows it to approvers', async () => {
      const { a, approver, aReq } = await setup();
      await AccessRequest.updateOne({ _id: aReq.id }, { lastError: 'GitHub 401: bad credentials for token ghp_abc' });
      const mine = await a.agent.get(`/api/requests/${aReq.id}`);
      const staff = await approver.agent.get(`/api/requests/${aReq.id}`);
      expect(mine.body.request.lastError).toBeNull();
      expect(JSON.stringify(mine.body)).not.toContain('ghp_abc');
      expect(staff.body.request.lastError).toContain('bad credentials');
    });

    it('keeps the event history out of list responses but in the detail', async () => {
      const { a, aReq } = await setup();
      const list = await a.agent.get('/api/requests');
      expect(list.body.requests[0]).not.toHaveProperty('events');
      const detail = await a.agent.get(`/api/requests/${aReq.id}`);
      expect(detail.body.request.events).toHaveLength(1);
    });

    it('never exposes internal bookkeeping', async () => {
      const { a, aReq } = await setup();
      const text = JSON.stringify((await a.agent.get(`/api/requests/${aReq.id}`)).body);
      for (const internal of ['lockedUntil', 'targetKey', 'providerGrantRef', 'grantAttemptedAt']) {
        expect(text).not.toContain(internal);
      }
    });
  });

  describe('list filters and paging', () => {
    it('filters by status and needsAttention, newest first, with paging', async () => {
      const { user, agent } = await person('requester');
      const viewer = await person('admin');
      const first = await makeRequest(user._id, { status: 'active' });
      const second = await makeRequest(user._id, { status: 'revocation_failed', needsAttention: true });
      const third = await makeRequest(user._id, { status: 'pending' });

      const all = await agent.get('/api/requests');
      expect(all.body.requests.map((r: { id: string }) => r.id)).toEqual([third.id, second.id, first.id]);

      const active = await viewer.agent.get('/api/requests?scope=all&status=active');
      expect(active.body.requests.map((r: { id: string }) => r.id)).toEqual([first.id]);

      const attention = await viewer.agent.get('/api/requests?scope=all&needsAttention=true');
      expect(attention.body.requests.map((r: { id: string }) => r.id)).toEqual([second.id]);

      const page2 = await agent.get('/api/requests?limit=2&page=2');
      expect(page2.body).toMatchObject({ total: 3, page: 2, limit: 2 });
      expect(page2.body.requests.map((r: { id: string }) => r.id)).toEqual([first.id]);
    });

    it('rejects bad query values', async () => {
      const { agent } = await person('requester');
      expect((await agent.get('/api/requests?status=nonsense')).status).toBe(400);
      expect((await agent.get('/api/requests?limit=1000')).status).toBe(400);
      expect((await agent.get('/api/requests?page=0')).status).toBe(400);
    });
  });

  describe('approve and reject', () => {
    async function pending() {
      const resource = await makeResource();
      const requester = await person('requester');
      const approver = await person('approver');
      const created = await createVia(requester.agent, resource.id);
      return { resource, requester, approver, id: created.id };
    }

    it('approves: provisioning, decision recorded, history event added', async () => {
      const { approver, id } = await pending();
      const res = await approver.agent.post(`/api/requests/${id}/approve`).send({ note: 'ok, go ahead' });
      expect(res.status).toBe(200);
      expect(res.body.request).toMatchObject({
        status: 'provisioning',
        isOpen: true,
        decisionNote: 'ok, go ahead',
        decidedBy: { id: approver.user.id },
      });
      expect(res.body.request.decidedAt).toBeTruthy();
      const last = res.body.request.events.at(-1);
      expect(last).toMatchObject({ action: 'approve', fromStatus: 'pending', toStatus: 'provisioning', actor: { userId: approver.user.id } });
    });

    it('rejects: needs a note, ends the request and frees the target', async () => {
      const { approver, id } = await pending();
      expect((await approver.agent.post(`/api/requests/${id}/reject`).send({})).status).toBe(400);
      const res = await approver.agent.post(`/api/requests/${id}/reject`).send({ note: 'not justified' });
      expect(res.status).toBe(200);
      expect(res.body.request).toMatchObject({ status: 'rejected', isOpen: false, decisionNote: 'not justified' });
      expect(res.body.request.endedAt).toBeTruthy();
    });

    it('never lets anyone approve or reject their own request, admins included', async () => {
      const resource = await makeResource();
      for (const role of ['approver', 'admin'] as const) {
        const me = await person(role);
        const created = await createVia(me.agent, resource.id);
        const approve = await me.agent.post(`/api/requests/${created.id}/approve`).send({});
        const reject = await me.agent.post(`/api/requests/${created.id}/reject`).send({ note: 'x' });
        expect(approve.status).toBe(403);
        expect(approve.body.error.code).toBe('self_approval');
        expect(reject.status).toBe(403);
        expect(reject.body.error.code).toBe('self_approval');
        expect((await AccessRequest.findById(created.id))?.status).toBe('pending');
      }
    });

    it('lets a different admin approve an admin\'s request', async () => {
      const resource = await makeResource();
      const owner = await person('admin');
      const other = await person('admin');
      const created = await createVia(owner.agent, resource.id);
      expect((await other.agent.post(`/api/requests/${created.id}/approve`).send({})).status).toBe(200);
    });

    it('cannot approve or reject something that is no longer pending', async () => {
      const { approver, id } = await pending();
      await approver.agent.post(`/api/requests/${id}/approve`).send({});
      const again = await approver.agent.post(`/api/requests/${id}/approve`).send({});
      const reject = await approver.agent.post(`/api/requests/${id}/reject`).send({ note: 'late' });
      expect(again.status).toBe(409);
      expect(reject.status).toBe(409);
      expect((await AccessRequest.findById(id))?.events).toHaveLength(2); // create + the one approve
    });

    it('refuses to approve for a disabled requester or a deactivated resource, and leaves the request pending', async () => {
      const a = await pending();
      await User.updateOne({ _id: a.requester.user._id }, { isDisabled: true });
      const disabled = await a.approver.agent.post(`/api/requests/${a.id}/approve`).send({});
      expect(disabled.status).toBe(409);
      expect(disabled.body.error.code).toBe('requester_disabled');

      const b = await pending();
      await Resource.updateOne({ _id: b.resource._id }, { isActive: false });
      const inactive = await b.approver.agent.post(`/api/requests/${b.id}/approve`).send({});
      expect(inactive.status).toBe(409);
      expect(inactive.body.error.code).toBe('resource_inactive');
      expect((await AccessRequest.findById(b.id))?.status).toBe('pending');
    });

    it('still lets an approver reject a request for a deactivated resource', async () => {
      const { resource, approver, id } = await pending();
      await Resource.updateOne({ _id: resource._id }, { isActive: false });
      expect((await approver.agent.post(`/api/requests/${id}/reject`).send({ note: 'closing out' })).status).toBe(200);
    });
  });

  describe('when two people act at the same moment, only one wins', () => {
    async function pendingWithApprovers(count: number) {
      const resource = await makeResource();
      const requester = await person('requester');
      const approvers = await Promise.all(Array.from({ length: count }, () => person('approver')));
      const created = await createVia(requester.agent, resource.id);
      return { requester, approvers, id: created.id };
    }

    it('lets exactly one of several simultaneous approvals through', async () => {
      for (let round = 0; round < 5; round += 1) {
        await clearTestDb();
        const { approvers, id } = await pendingWithApprovers(8);
        const results = await Promise.all(approvers.map((a) => a.agent.post(`/api/requests/${id}/approve`).send({})));

        expect(results.filter((r) => r.status === 200)).toHaveLength(1);
        const losers = results.filter((r) => r.status !== 200);
        expect(losers).toHaveLength(7);
        for (const loser of losers) {
          expect(loser.status).toBe(409);
          expect(['state_changed', 'invalid_transition']).toContain(loser.body.error.code);
        }

        const stored = await AccessRequest.findById(id);
        expect(stored?.status).toBe('provisioning');
        expect(stored?.events.filter((e) => e.action === 'approve')).toHaveLength(1);
        const winner = results.find((r) => r.status === 200)?.body.request.decidedBy.id;
        expect(String(stored?.decidedBy)).toBe(winner);
      }
    });

    it('lets exactly one of an approve and a reject through, and the history matches the winner', async () => {
      for (let round = 0; round < 5; round += 1) {
        await clearTestDb();
        const { approvers, id } = await pendingWithApprovers(2);
        const [approve, reject] = await Promise.all([
          approvers[0]?.agent.post(`/api/requests/${id}/approve`).send({}),
          approvers[1]?.agent.post(`/api/requests/${id}/reject`).send({ note: 'no' }),
        ]);
        expect([approve?.status, reject?.status].filter((s) => s === 200)).toHaveLength(1);

        const stored = await AccessRequest.findById(id);
        const decisions = stored?.events.filter((e) => e.action === 'approve' || e.action === 'reject') ?? [];
        expect(decisions).toHaveLength(1);
        const winnerAction = approve?.status === 200 ? 'approve' : 'reject';
        expect(decisions[0]?.action).toBe(winnerAction);
        expect(stored?.status).toBe(winnerAction === 'approve' ? 'provisioning' : 'rejected');
        expect(stored?.isOpen).toBe(winnerAction === 'approve');
      }
    });

    it('lets exactly one of an approval and the requester cancelling through', async () => {
      for (let round = 0; round < 5; round += 1) {
        await clearTestDb();
        const { requester, approvers, id } = await pendingWithApprovers(1);
        const [approve, cancel] = await Promise.all([
          approvers[0]?.agent.post(`/api/requests/${id}/approve`).send({}),
          requester.agent.post(`/api/requests/${id}/cancel`),
        ]);
        expect([approve?.status, cancel?.status].filter((s) => s === 200)).toHaveLength(1);
        const stored = await AccessRequest.findById(id);
        expect(stored?.status).toBe(approve?.status === 200 ? 'provisioning' : 'cancelled');
        expect(stored?.events).toHaveLength(2); // create + exactly one more
      }
    });
  });

  describe('cancel', () => {
    it('lets the owner cancel while pending, and records who and why', async () => {
      const resource = await makeResource();
      const me = await person('requester');
      const created = await createVia(me.agent, resource.id);
      const res = await me.agent.post(`/api/requests/${created.id}/cancel`);
      expect(res.status).toBe(200);
      expect(res.body.request).toMatchObject({
        status: 'cancelled',
        isOpen: false,
        endReason: 'cancelled by requester',
        endedBy: { kind: 'user', userId: me.user.id },
      });
    });

    it('refuses once it is no longer pending', async () => {
      const me = await person('requester');
      const active = await makeRequest(me.user._id, { status: 'active' });
      const res = await me.agent.post(`/api/requests/${active.id}/cancel`);
      expect(res.status).toBe(409);
      expect((await AccessRequest.findById(active._id))?.status).toBe('active');
    });

    it('refuses an approver who is not the owner', async () => {
      const resource = await makeResource();
      const me = await person('requester');
      const approver = await person('approver');
      const created = await createVia(me.agent, resource.id);
      const res = await approver.agent.post(`/api/requests/${created.id}/cancel`);
      expect(res.status).toBe(403);
      expect((await AccessRequest.findById(created.id))?.status).toBe('pending');
    });
  });

  describe('revoke', () => {
    it('lets the owner end their own access: revoking, never straight to revoked', async () => {
      const me = await person('requester');
      const active = await makeRequest(me.user._id, { status: 'active' });
      const res = await me.agent.post(`/api/requests/${active.id}/revoke`).send({ reason: 'done early' });
      expect(res.status).toBe(200);
      expect(res.body.request).toMatchObject({
        status: 'revoking',
        isOpen: true,
        endReason: 'done early',
        endedBy: { kind: 'user', userId: me.user.id },
      });
      expect((await AccessRequest.findById(active._id))?.revokeIntent).toBe('revoke');
    });

    it('lets an approver or admin revoke anyone\'s active access', async () => {
      const owner = await makeUser();
      for (const role of ['approver', 'admin'] as const) {
        const staff = await person(role);
        const active = await makeRequest(owner._id, { status: 'active' });
        const res = await staff.agent.post(`/api/requests/${active.id}/revoke`).send({ reason: 'policy' });
        expect(res.status).toBe(200);
        expect(res.body.request.status).toBe('revoking');
        expect(res.body.request.endedBy.userId).toBe(staff.user.id);
      }
    });

    it.each(['provisioning', 'awaiting_acceptance', 'grant_failed'] as const)(
      'goes through revoking when closing a request that is %s',
      async (status) => {
        const staff = await person('approver');
        const owner = await makeUser();
        const doc = await makeRequest(owner._id, { status });
        const res = await staff.agent.post(`/api/requests/${doc.id}/revoke`).send({ reason: 'close it' });
        expect(res.status).toBe(200);
        expect(res.body.request).toMatchObject({ status: 'revoking', isOpen: true });
      },
    );

    it.each(['pending', 'revoking', 'revocation_failed', 'rejected', 'cancelled', 'expired', 'revoked'] as const)(
      'refuses to revoke a request that is %s',
      async (status) => {
        const staff = await person('admin');
        const owner = await makeUser();
        const doc = await makeRequest(owner._id, { status, revokeIntent: 'revoke' });
        const res = await staff.agent.post(`/api/requests/${doc.id}/revoke`).send({ reason: 'x' });
        expect(res.status).toBe(409);
        expect((await AccessRequest.findById(doc._id))?.status).toBe(status);
      },
    );

    it('needs a reason', async () => {
      const me = await person('requester');
      const active = await makeRequest(me.user._id, { status: 'active' });
      expect((await me.agent.post(`/api/requests/${active.id}/revoke`).send({})).status).toBe(400);
      expect((await me.agent.post(`/api/requests/${active.id}/revoke`).send({ reason: '  ' })).status).toBe(400);
    });
  });

  describe('retry', () => {
    it('moves a failed grant back to provisioning without forgetting that a grant was attempted', async () => {
      const staff = await person('approver');
      const owner = await makeUser();
      const attempted = new Date('2026-01-01T00:00:00Z');
      const doc = await makeRequest(owner._id, { status: 'grant_failed', grantAttemptedAt: attempted, 'attempts.grant': 3 });
      const res = await staff.agent.post(`/api/requests/${doc.id}/retry`);
      expect(res.status).toBe(200);
      expect(res.body.request.status).toBe('provisioning');
      const stored = await AccessRequest.findById(doc._id);
      expect(stored?.grantAttemptedAt).toEqual(attempted);
      expect(stored?.attempts?.grant).toBe(0);
    });

    it('moves a failed revoke back to revoking and resets the backoff, keeping the flag until it succeeds', async () => {
      const staff = await person('admin');
      const owner = await makeUser();
      const doc = await makeRequest(owner._id, {
        status: 'revocation_failed',
        revokeIntent: 'expiry',
        needsAttention: true,
        'attempts.revoke': 9,
        nextAttemptAt: new Date('2099-01-01T00:00:00Z'),
      });
      const res = await staff.agent.post(`/api/requests/${doc.id}/retry`);
      expect(res.status).toBe(200);
      expect(res.body.request).toMatchObject({ status: 'revoking', needsAttention: true });
      const stored = await AccessRequest.findById(doc._id);
      expect(stored?.attempts?.revoke).toBe(0);
      expect((stored?.nextAttemptAt as Date).getTime()).toBeLessThan(Date.now() + 5_000);
      expect(stored?.revokeIntent).toBe('expiry'); // not overwritten
    });

    it.each(['pending', 'active', 'revoking', 'revoked'] as const)('refuses to retry a request that is %s', async (status) => {
      const staff = await person('admin');
      const owner = await makeUser();
      const doc = await makeRequest(owner._id, { status });
      expect((await staff.agent.post(`/api/requests/${doc.id}/retry`)).status).toBe(409);
    });
  });

  describe('editing a resource later does not affect existing requests', () => {
    it('keeps the snapshot, and the access the request is for, when the resource is changed', async () => {
      const resource = await makeResource({ provider: 'github', name: 'Original repo', maxDurationMinutes: 240 });
      const admin = await person('admin');
      const first = await person('requester', { githubUsername: 'first-user' });
      const created = await createVia(first.agent, resource.id);
      const before = await AccessRequest.findById(created.id);

      const edit = await admin.agent.patch(`/api/resources/${resource.id}`).send({
        name: 'Renamed repo',
        description: 'now different',
        maxDurationMinutes: 5,
        providerConfig: { owner: 'other-org', repo: 'other-repo', permission: 'admin' },
      });
      expect(edit.status).toBe(200);

      const after = await AccessRequest.findById(created.id);
      expect(after?.resourceSnapshot).toMatchObject({
        name: 'Original repo',
        provider: 'github',
        providerConfig: { owner: 'acme', repo: 'secret-repo', permission: 'push' },
      });
      expect(after?.targetKey).toBe(before?.targetKey);
      expect(after?.durationMinutes).toBe(60); // not re-checked against the new, lower maximum

      const detail = await first.agent.get(`/api/requests/${created.id}`);
      expect(detail.body.request.resourceSnapshot.name).toBe('Original repo');
      expect(detail.body.request.resourceSnapshot.providerConfig).toMatchObject({ owner: 'acme', repo: 'secret-repo' });
    });

    it('applies the new settings only to requests made afterwards', async () => {
      const resource = await makeResource({ provider: 'github', name: 'Original repo' });
      const admin = await person('admin');
      const first = await person('requester', { githubUsername: 'first-user' });
      const second = await person('requester', { githubUsername: 'second-user' });
      const old = await createVia(first.agent, resource.id);

      await admin.agent.patch(`/api/resources/${resource.id}`).send({
        name: 'Renamed repo',
        providerConfig: { owner: 'other-org', repo: 'other-repo', permission: 'admin' },
      });
      const fresh = await createVia(second.agent, resource.id);

      expect((await AccessRequest.findById(old.id))?.resourceSnapshot?.name).toBe('Original repo');
      const stored = await AccessRequest.findById(fresh.id);
      expect(stored?.resourceSnapshot).toMatchObject({
        name: 'Renamed repo',
        providerConfig: { owner: 'other-org', repo: 'other-repo', permission: 'admin' },
      });
      expect(stored?.targetKey).toBe('github:other-org/other-repo/second-user');
    });

    it('does not change a request that is already active when the resource is deactivated', async () => {
      const resource = await makeResource({ name: 'Going away' });
      const admin = await person('admin');
      const me = await person('requester');
      const active = await makeRequest(me.user._id, {
        resource: resource._id,
        status: 'active',
        resourceSnapshot: { name: 'Going away', provider: 'simulated', providerConfig: {} },
      });
      await admin.agent.patch(`/api/resources/${resource.id}`).send({ isActive: false });

      const stored = await AccessRequest.findById(active._id);
      expect(stored?.status).toBe('active');
      expect(stored?.resourceSnapshot?.name).toBe('Going away');
      // The owner can still end it, and nothing needs the live resource to do so.
      const revoke = await me.agent.post(`/api/requests/${active.id}/revoke`).send({ reason: 'done' });
      expect(revoke.status).toBe(200);
    });

    it('does not share objects with the resource: a later edit cannot reach into the snapshot', async () => {
      const resource = await makeResource({ provider: 'github' });
      const me = await person('requester', { githubUsername: 'someone' });
      const created = await createVia(me.agent, resource.id);
      await Resource.updateOne({ _id: resource._id }, { $set: { 'providerConfig.repo': 'changed-underneath' } });
      expect((await AccessRequest.findById(created.id))?.resourceSnapshot?.providerConfig).toMatchObject({
        repo: 'secret-repo',
      });
    });
  });

  describe('audit log route', () => {
    it('is for admins only, newest first, and filterable', async () => {
      const admin = await person('admin');
      const target = await makeUser();
      await admin.agent.patch(`/api/users/${target.id}/role`).send({ role: 'approver' });
      await admin.agent.post('/api/resources').send({ name: 'R', provider: 'simulated', maxDurationMinutes: 60 });

      const all = await admin.agent.get('/api/audit');
      expect(all.status).toBe(200);
      expect(all.body.events.map((e: { action: string }) => e.action)).toEqual(['resource_created', 'role_changed']);

      const byEntity = await admin.agent.get(`/api/audit?entityId=${target.id}`);
      expect(byEntity.body.events.map((e: { action: string }) => e.action)).toEqual(['role_changed']);
      const byAction = await admin.agent.get('/api/audit?action=resource_created');
      expect(byAction.body.total).toBe(1);
      const byActor = await admin.agent.get(`/api/audit?actor=${admin.user.id}`);
      expect(byActor.body.total).toBe(2);

      for (const role of ['requester', 'approver'] as const) {
        expect((await (await person(role)).agent.get('/api/audit')).status).toBe(403);
      }
      expect((await request(createApp()).get('/api/audit')).status).toBe(401);
    });
  });
});
