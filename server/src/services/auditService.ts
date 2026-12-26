import type { Types } from 'mongoose';
import { AuditEvent } from '../models';

export type AuditActor = { kind: 'system' } | { kind: 'user'; userId: string | Types.ObjectId };

export interface AuditInput {
  actor: AuditActor;
  action: string;
  entityType: string;
  entityId: string;
  meta?: Record<string, unknown>;
}

/** Records an event that is not part of a request (role changes, user disable, resource edits). */
export async function recordAudit(input: AuditInput): Promise<void> {
  await AuditEvent.create({
    actor: input.actor,
    action: input.action,
    entityType: input.entityType,
    entityId: input.entityId,
    meta: input.meta ?? {},
  });
}
