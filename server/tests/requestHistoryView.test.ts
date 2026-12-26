import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { loginThrottle } from '../src/middleware/loginThrottle';
import { AccessRequest, AuditEvent, Resource, User } from '../src/models';
import { clearTestDb, startTestDb, stopTestDb } from './helpers/db';
import { makeRequest, makeUser, signedInAgent } from './helpers/factories';

describe('what a requester and an approver see in a request\'s history', () => {
  beforeAll(async () => {
    await startTestDb();
    await Promise.all([User.init(), Resource.init(), AccessRequest.init(), AuditEvent.init()]);
  });
  afterAll(stopTestDb);
  beforeEach(async () => {
    await clearTestDb();
    loginThrottle.clear();
  });

  async function setup() {
    const requester = await makeUser({ name: 'Rita Requester' });
    const approver = await makeUser({ role: 'approver', name: 'Alex Approver' });
    const at = new Date('2026-06-01T12:00:00Z');
    const request = await makeRequest(requester._id, {
      status: 'revocation_failed',
      lastError: 'GitHub rejected the token (401): Bad credentials',
      failureReason: null,
      events: [
        { at, actor: { kind: 'user', userId: requester._id }, action: 'create', toStatus: 'pending', meta: {} },
        { at, actor: { kind: 'user', userId: approver._id }, action: 'approve', fromStatus: 'pending', toStatus: 'provisioning', meta: { note: 'ok' } },
        { at, actor: { kind: 'system' }, action: 'grant_failed', meta: { kind: 'grant_error', reason: 'The token cannot see acme/secret-repo' } },
        { at, actor: { kind: 'system' }, action: 'revoke_failed', meta: { error: 'GitHub rejected the token (401)', attempts: 1 } },
      ],
    });
    return {
      request,
      requester: await signedInAgent(requester.email),
      approver: await signedInAgent(approver.email),
    };
  }

  it('names the people in the history, and leaves the system without a name', async () => {
    const { request, requester } = await setup();
    const { events } = (await requester.get(`/api/requests/${request.id}`)).body.request;
    expect(events[0].actor).toEqual({ kind: 'user', userId: expect.any(String), name: 'Rita Requester' });
    expect(events[1].actor).toMatchObject({ kind: 'user', name: 'Alex Approver' });
    expect(events[2].actor).toEqual({ kind: 'system', userId: null, name: null });
  });

  it('keeps error text from GitHub out of a requester\'s view, but keeps the plain parts', async () => {
    const { request, requester } = await setup();
    const body = (await requester.get(`/api/requests/${request.id}`)).body.request;
    expect(body.lastError).toBeNull();
    expect(JSON.stringify(body)).not.toMatch(/Bad credentials|cannot see acme|rejected the token/);
    expect(body.events[1].meta).toEqual({ note: 'ok' });
    expect(body.events[2].meta).toEqual({ kind: 'grant_error' });
    expect(body.events[3].meta).toEqual({ attempts: 1 });
  });

  it('shows an approver all of it', async () => {
    const { request, approver } = await setup();
    const body = (await approver.get(`/api/requests/${request.id}`)).body.request;
    expect(body.lastError).toMatch(/Bad credentials/);
    expect(body.events[2].meta.reason).toMatch(/cannot see acme/);
    expect(body.events[3].meta.error).toMatch(/rejected the token/);
  });

  it('still shows a requester the reasons Lapse writes itself', async () => {
    const requester = await makeUser();
    const request = await makeRequest(requester._id, {
      status: 'grant_failed',
      failureReason: 'The invitation was not accepted in time',
      failureKind: 'lapse',
      lastError: null,
    });
    const agent = await signedInAgent(requester.email);
    expect((await agent.get(`/api/requests/${request.id}`)).body.request.failureReason).toBe('The invitation was not accepted in time');
  });

  it('keeps hiding a grant error after lastError has moved on, as it does once the request is closed', async () => {
    const requester = await makeUser();
    const request = await makeRequest(requester._id, {
      status: 'revoked',
      failureReason: 'The token cannot see acme/secret-repo',
      failureKind: 'provider',
      lastError: null,
    });
    const agent = await signedInAgent(requester.email);
    expect((await agent.get(`/api/requests/${request.id}`)).body.request.failureReason).toBeNull();
  });

  it('hides a grant error that is also the failure reason', async () => {
    const requester = await makeUser();
    const request = await makeRequest(requester._id, {
      status: 'grant_failed',
      failureReason: 'GitHub rate limit reached (403)',
      lastError: 'GitHub rate limit reached (403)',
    });
    const agent = await signedInAgent(requester.email);
    expect((await agent.get(`/api/requests/${request.id}`)).body.request.failureReason).toBeNull();
  });
});
