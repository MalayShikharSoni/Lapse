import type { FilterQuery } from 'mongoose';
import { AuditEvent } from '../models';
import type { AuditEventAttrs } from '../models/AuditEvent';
import type { AuditQuery } from '../validation/requests';

/** Non-request events only (role changes, user disable, resource changes). Newest first. */
export async function listAudit(query: AuditQuery) {
  const filter: FilterQuery<AuditEventAttrs> = {};
  if (query.entityId) filter.entityId = query.entityId;
  if (query.action) filter.action = query.action;
  if (query.actor) filter['actor.userId'] = query.actor;

  const [events, total] = await Promise.all([
    AuditEvent.find(filter)
      .sort({ at: -1, _id: -1 })
      .skip((query.page - 1) * query.limit)
      .limit(query.limit),
    AuditEvent.countDocuments(filter),
  ]);
  return { events, total, page: query.page, limit: query.limit };
}
