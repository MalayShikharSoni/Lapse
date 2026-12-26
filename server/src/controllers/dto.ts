import type { HydratedDocument } from 'mongoose';
import type { Role } from '../domain/roles';
import type { AccessRequestAttrs } from '../models/AccessRequest';
import type { AuditEventAttrs } from '../models/AuditEvent';
import type { ResourceAttrs } from '../models/Resource';
import type { UserAttrs } from '../models/User';
import type { AuditNames } from '../services/auditQueryService';

export function toResourceDto(resource: HydratedDocument<ResourceAttrs>) {
  return {
    id: resource.id as string,
    name: resource.name,
    description: resource.description,
    maxDurationMinutes: resource.maxDurationMinutes,
    provider: resource.provider,
    providerConfig: resource.providerConfig as Record<string, unknown>,
    isActive: resource.isActive,
    createdAt: resource.createdAt,
    updatedAt: resource.updatedAt,
  };
}

interface PersonRef {
  id: string;
  name?: string;
  email?: string;
}

/** Works whether the reference was populated (a document) or left as an id. */
function personRef(value: unknown): PersonRef | null {
  if (!value) return null;
  const doc = value as { _id?: unknown; id?: string; name?: string; email?: string };
  if (doc._id !== undefined && doc.name !== undefined) {
    return { id: String(doc._id), name: doc.name, ...(doc.email ? { email: doc.email } : {}) };
  }
  return { id: String(value) };
}

/**
 * Error text from the outside system (a GitHub message, a timeout) is for approvers and admins. A
 * requester still sees the plain reasons Lapse writes itself, such as "The invitation was not accepted
 * in time". A grant error is stored in both `failureReason` and `lastError`, which is how it is recognised.
 */
function visibleFailureReason(request: HydratedDocument<AccessRequestAttrs>, privileged: boolean): string | null {
  const reason = request.failureReason ?? null;
  if (privileged || !reason) return reason;
  return reason === request.lastError ? null : reason;
}

function visibleMeta(meta: unknown, privileged: boolean): unknown {
  if (privileged || !meta || typeof meta !== 'object') return meta;
  const copy = { ...(meta as Record<string, unknown>) };
  delete copy.error;
  if (copy.kind === 'grant_error') delete copy.reason;
  return copy;
}

/**
 * How a request leaves the server. Internal bookkeeping (worker lease, provider
 * references) is never included, and provider error text is shown only to
 * approvers and admins.
 */
export function toRequestDto(
  request: HydratedDocument<AccessRequestAttrs>,
  viewerRole: Role,
  options: { includeEvents?: boolean } = {},
) {
  const privileged = viewerRole !== 'requester';
  return {
    id: request.id as string,
    status: request.status,
    isOpen: request.isOpen,
    requester: personRef(request.requester),
    resource: String(request.resource),
    resourceSnapshot: request.resourceSnapshot,
    githubUsername: request.githubUsername ?? null,
    reason: request.reason,
    durationMinutes: request.durationMinutes,
    decidedBy: personRef(request.decidedBy),
    decidedAt: request.decidedAt ?? null,
    decisionNote: request.decisionNote ?? null,
    activatedAt: request.activatedAt ?? null,
    expiresAt: request.expiresAt ?? null,
    endedAt: request.endedAt ?? null,
    endedBy: request.endedBy?.kind ? { kind: request.endedBy.kind, userId: request.endedBy.userId ? String(request.endedBy.userId) : null } : null,
    endReason: request.endReason ?? null,
    failureReason: visibleFailureReason(request, privileged),
    needsAttention: request.needsAttention,
    attempts: request.attempts,
    lastError: privileged ? (request.lastError ?? null) : null,
    createdAt: request.createdAt,
    updatedAt: request.updatedAt,
    ...(options.includeEvents
      ? {
          events: request.events.map((event) => {
            const person = personRef(event.actor?.userId);
            return {
              at: event.at,
              // `name` is there when the history was loaded with the people populated.
              actor: { kind: event.actor?.kind, userId: person?.id ?? null, name: person?.name ?? null },
              action: event.action,
              fromStatus: event.fromStatus ?? null,
              toStatus: event.toStatus ?? null,
              meta: visibleMeta(event.meta, privileged),
            };
          }),
        }
      : {}),
  };
}

export function toAuditEventDto(event: HydratedDocument<AuditEventAttrs>, names?: AuditNames) {
  const actorId = event.actor?.userId ? String(event.actor.userId) : null;
  const entityName =
    event.entityType === 'user'
      ? (names?.users.get(event.entityId)?.name ?? null)
      : event.entityType === 'resource'
        ? (names?.resources.get(event.entityId) ?? null)
        : null;
  return {
    id: event.id as string,
    at: event.at,
    actor: {
      kind: event.actor?.kind,
      userId: actorId,
      name: actorId ? (names?.users.get(actorId)?.name ?? null) : null,
    },
    action: event.action,
    entityType: event.entityType,
    entityId: event.entityId,
    entityName,
    meta: event.meta,
  };
}

/** The only shape in which a user leaves the server. Never includes the password hash. */
export function toUserDto(user: HydratedDocument<UserAttrs>) {
  return {
    id: user.id as string,
    email: user.email,
    name: user.name,
    role: user.role,
    githubUsername: user.githubUsername ?? null,
    isDisabled: user.isDisabled,
    createdAt: user.createdAt,
  };
}
