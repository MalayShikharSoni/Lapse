export type Role = 'requester' | 'approver' | 'admin';

export interface User {
  id: string;
  email: string;
  name: string;
  role: Role;
  githubUsername: string | null;
  isDisabled: boolean;
  createdAt: string;
}

export const STATUSES = [
  'pending',
  'rejected',
  'cancelled',
  'provisioning',
  'awaiting_acceptance',
  'grant_failed',
  'active',
  'revoking',
  'revocation_failed',
  'expired',
  'revoked',
] as const;
export type Status = (typeof STATUSES)[number];

export type ProviderName = 'simulated' | 'github';

export interface ProviderConfig {
  owner?: string;
  repo?: string;
  permission?: string;
}

export interface Resource {
  id: string;
  name: string;
  description: string;
  maxDurationMinutes: number;
  provider: ProviderName;
  providerConfig: ProviderConfig;
  isActive: boolean;
}

export interface PersonRef {
  id: string;
  name?: string;
  email?: string;
}

export interface RequestSummary {
  id: string;
  status: Status;
  isOpen: boolean;
  requester: PersonRef | null;
  resource: string;
  resourceSnapshot: { name: string; provider: ProviderName; providerConfig: ProviderConfig };
  githubUsername: string | null;
  reason: string;
  durationMinutes: number;
  decidedBy: PersonRef | null;
  decidedAt: string | null;
  decisionNote: string | null;
  activatedAt: string | null;
  expiresAt: string | null;
  endedAt: string | null;
  endedBy: { kind: 'user' | 'system'; userId: string | null } | null;
  endReason: string | null;
  failureReason: string | null;
  needsAttention: boolean;
  attempts?: { grant?: number; revoke?: number };
  /** Provider error text. Only approvers and admins ever receive it. */
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface HistoryEvent {
  at: string;
  actor: { kind: 'user' | 'system'; userId: string | null; name: string | null };
  action: string;
  fromStatus: Status | null;
  toStatus: Status | null;
  meta: Record<string, unknown>;
}

export interface RequestDetail extends RequestSummary {
  events: HistoryEvent[];
}

export interface RequestList {
  requests: RequestSummary[];
  total: number;
  page: number;
  limit: number;
}

export interface AuditEvent {
  id: string;
  at: string;
  actor: { kind: 'user' | 'system'; userId: string | null; name: string | null };
  action: string;
  entityType: string;
  entityId: string;
  /** The user's or resource's name, when it still exists. */
  entityName: string | null;
  meta: Record<string, unknown>;
}

export interface AuditList {
  events: AuditEvent[];
  total: number;
  page: number;
  limit: number;
}
