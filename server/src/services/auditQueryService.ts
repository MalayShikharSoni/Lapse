import type { FilterQuery } from 'mongoose';
import { AuditEvent, Resource, User } from '../models';
import type { AuditEventAttrs } from '../models/AuditEvent';
import type { AuditQuery } from '../validation/requests';

/** Display names for the people and resources an audit page mentions, so it can say "Dana" and not an id. */
export interface AuditNames {
  users: Map<string, { name: string; email: string }>;
  resources: Map<string, string>;
}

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

  const isId = (value: string) => /^[a-f0-9]{24}$/i.test(value);
  const userIds = new Set<string>();
  const resourceIds = new Set<string>();
  for (const event of events) {
    if (event.actor?.userId) userIds.add(String(event.actor.userId));
    if (event.entityType === 'user' && isId(event.entityId)) userIds.add(event.entityId);
    if (event.entityType === 'resource' && isId(event.entityId)) resourceIds.add(event.entityId);
  }
  const [users, resources] = await Promise.all([
    User.find({ _id: { $in: [...userIds] } }, { name: 1, email: 1 }),
    Resource.find({ _id: { $in: [...resourceIds] } }, { name: 1 }),
  ]);
  const names: AuditNames = {
    users: new Map(users.map((u) => [u.id as string, { name: u.name, email: u.email }])),
    resources: new Map(resources.map((r) => [r.id as string, r.name])),
  };
  return { events, total, page: query.page, limit: query.limit, names };
}
