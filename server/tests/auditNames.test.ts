import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { loginThrottle } from '../src/middleware/loginThrottle';
import { AuditEvent, Resource, User } from '../src/models';
import { clearTestDb, startTestDb, stopTestDb } from './helpers/db';
import { makeUser, signedInAgent } from './helpers/factories';

describe('the audit log names the people and resources it mentions', () => {
  beforeAll(async () => {
    await startTestDb();
    await Promise.all([User.init(), Resource.init(), AuditEvent.init()]);
  });
  afterAll(stopTestDb);
  beforeEach(async () => {
    await clearTestDb();
    loginThrottle.clear();
  });

  it('shows who did it, and the name of the user or resource it was done to', async () => {
    const admin = await makeUser({ role: 'admin', name: 'Ada Admin' });
    const target = await makeUser({ name: 'Sam Subject' });
    const agent = await signedInAgent(admin.email);

    await agent.patch(`/api/users/${target.id}/role`).send({ role: 'approver' });
    const created = await agent.post('/api/resources').send({ name: 'Billing database', provider: 'simulated', maxDurationMinutes: 60 });
    expect(created.status).toBe(201);

    const { events } = (await agent.get('/api/audit')).body;
    const role = events.find((e: { action: string }) => e.action === 'role_changed');
    expect(role).toMatchObject({ actor: { name: 'Ada Admin' }, entityType: 'user', entityName: 'Sam Subject', meta: { from: 'requester', to: 'approver' } });
    const resource = events.find((e: { action: string }) => e.action === 'resource_created');
    expect(resource).toMatchObject({ actor: { name: 'Ada Admin' }, entityType: 'resource', entityName: 'Billing database' });
  });

  it('copes with a person or resource that no longer exists', async () => {
    const admin = await makeUser({ role: 'admin' });
    await AuditEvent.create({ actor: { kind: 'user', userId: admin._id }, action: 'resource_updated', entityType: 'resource', entityId: '0123456789abcdef01234567', meta: {} });
    await AuditEvent.create({ actor: { kind: 'system' }, action: 'admin_restored', entityType: 'user', entityId: 'not-an-object-id', meta: {} });
    const { events } = (await (await signedInAgent(admin.email)).get('/api/audit')).body;
    expect(events).toHaveLength(2);
    for (const event of events) expect(event.entityName).toBeNull();
    expect(events.find((e: { action: string }) => e.action === 'admin_restored').actor).toMatchObject({ kind: 'system', userId: null, name: null });
  });
});
