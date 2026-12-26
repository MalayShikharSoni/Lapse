import { describe, expect, it } from 'vitest';
import type { AuditEvent } from '../api/types';
import { makeRequest } from '../test/fixtures';
import { describeAudit } from './audit';
import { homeFor, navFor } from './access';
import { buildQueue, queueSize } from './queue';

const me = { id: 'staff' };
const req = (id: string, o: Parameters<typeof makeRequest>[0] = {}) => makeRequest({ id, requester: { id: 'someone', name: 'Sam' }, ...o });

describe('the approvals queue', () => {
  it('puts failed removals first, the ones needing attention before the rest, then failed set-ups', () => {
    const q = buildQueue(
      [
        req('setup', { status: 'grant_failed' }),
        req('removing', { status: 'revocation_failed' }),
        req('urgent', { status: 'revocation_failed', needsAttention: true, createdAt: '2026-06-02T00:00:00Z' }),
      ],
      me,
    );
    expect(q.attention.map((r) => r.id)).toEqual(['urgent', 'removing', 'setup']);
  });

  it('lists other people\'s pending requests oldest first and keeps the viewer\'s own apart', () => {
    const q = buildQueue(
      [
        req('new', { createdAt: '2026-06-03T00:00:00Z' }),
        req('old', { createdAt: '2026-06-01T00:00:00Z' }),
        req('mine', { requester: { id: 'staff', name: 'Me' } }),
      ],
      me,
    );
    expect(q.toDecide.map((r) => r.id)).toEqual(['old', 'new']);
    expect(q.ownPending.map((r) => r.id)).toEqual(['mine']);
  });

  it('orders access in progress by when it ends and counts only what needs the viewer', () => {
    const q = buildQueue(
      [
        req('late', { status: 'active', expiresAt: '2026-06-02T00:00:00Z' }),
        req('soon', { status: 'active', expiresAt: '2026-06-01T13:00:00Z' }),
        req('p', {}),
        req('mine', { requester: { id: 'staff', name: 'Me' } }),
      ],
      me,
    );
    expect(q.inProgress.map((r) => r.id)).toEqual(['soon', 'late']);
    expect(queueSize(q)).toBe(1);
  });

  it('does not list a request twice when it comes back from two queries', () => {
    const q = buildQueue([req('a'), req('a')], me);
    expect(q.toDecide).toHaveLength(1);
  });
});

describe('who sees which menu', () => {
  it('sends approvers and admins to the queue and requesters to their requests', () => {
    expect(homeFor('requester')).toBe('/requests');
    expect(homeFor('approver')).toBe('/approvals');
    expect(homeFor('admin')).toBe('/approvals');
  });

  it('shows admin pages to admins only, and the queue first to staff', () => {
    const labels = (r: 'requester' | 'approver' | 'admin') => navFor(r).map((i) => i.label);
    expect(labels('requester')).toEqual(['My requests', 'New request']);
    expect(labels('approver')).toEqual(['Approvals', 'My requests', 'New request']);
    expect(labels('admin')).toEqual(['Approvals', 'My requests', 'New request', 'Resources', 'Users', 'Audit log']);
  });
});

const event = (o: Partial<AuditEvent> & { action: string }): AuditEvent => ({
  id: 'e',
  at: '2026-06-01T12:00:00Z',
  actor: { kind: 'user', userId: 'a1', name: 'Alex Admin' },
  entityType: 'user',
  entityId: 'u1',
  entityName: 'Una User',
  meta: {},
  ...o,
});

describe('audit wording', () => {
  it('names who did what to whom', () => {
    const line = describeAudit(event({ action: 'role_changed', meta: { from: 'requester', to: 'approver' } }), 'someone-else');
    expect(line.sentence).toBe('Alex Admin changed Una User’s role');
    expect(line.detail).toBe('From requester to approver.');
  });

  it('says "You" for the viewer and "Lapse" for the system', () => {
    expect(describeAudit(event({ action: 'user_enabled' }), 'a1').sentence).toMatch(/^You enabled/);
    expect(describeAudit(event({ action: 'user_enabled', actor: { kind: 'system', userId: null, name: null } }), 'a1').sentence).toMatch(/^Lapse enabled/);
  });

  it('says disabling also ended their access', () => {
    expect(describeAudit(event({ action: 'user_disabled' }), 'x').detail).toMatch(/all their access was ended/);
  });

  it('still reads sensibly for an unknown action or a deleted entity', () => {
    expect(describeAudit(event({ action: 'something_new', entityName: null }), 'x').sentence).toBe('Alex Admin: something new');
    expect(describeAudit(event({ action: 'resource_created', entityType: 'resource', entityName: null }), 'x').sentence).toBe('Alex Admin created the resource a resource');
  });
});
