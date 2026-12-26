import type { HistoryEvent, RequestDetail, Role, Status, User } from '../api/types';

export function makeUser(role: Role = 'requester', id = 'u-me'): User {
  return { id, email: `${id}@example.com`, name: `User ${id}`, role, githubUsername: null, isDisabled: false, createdAt: '2026-01-01T00:00:00Z' };
}

export function makeRequest(overrides: Partial<RequestDetail> & { status?: Status } = {}): RequestDetail {
  const status = overrides.status ?? 'pending';
  const open = !['rejected', 'cancelled', 'expired', 'revoked'].includes(status);
  return {
    id: 'r1',
    status,
    isOpen: open,
    requester: { id: 'u-me', name: 'Rita Requester' },
    resource: 'res1',
    resourceSnapshot: { name: 'Production logs', provider: 'simulated', providerConfig: {} },
    githubUsername: null,
    reason: 'Investigating an outage',
    durationMinutes: 60,
    decidedBy: null,
    decidedAt: null,
    decisionNote: null,
    activatedAt: null,
    expiresAt: null,
    endedAt: null,
    endedBy: null,
    endReason: null,
    failureReason: null,
    needsAttention: false,
    lastError: null,
    createdAt: '2026-06-01T12:00:00Z',
    updatedAt: '2026-06-01T12:00:00Z',
    events: [],
    ...overrides,
  };
}

export function makeEvent(overrides: Partial<HistoryEvent> & { action: string }): HistoryEvent {
  return {
    at: '2026-06-01T12:00:00Z',
    actor: { kind: 'system', userId: null, name: null },
    fromStatus: null,
    toStatus: null,
    meta: {},
    ...overrides,
  };
}
