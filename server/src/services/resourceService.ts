import { HttpError } from '../middleware/errorHandler';
import { Resource } from '../models';
import type { Role } from '../domain/roles';
import {
  providerConfigSchemas,
  type CreateResourceInput,
  type UpdateResourceInput,
} from '../validation/resources';
import { recordAudit } from './auditService';

/** Admins see every resource; everyone else sees only active ones. */
export async function listResources(role: Role) {
  return Resource.find(role === 'admin' ? {} : { isActive: true }).sort({ name: 1 });
}

export async function getResource(id: string, role: Role) {
  const resource = await Resource.findById(id);
  if (!resource || (!resource.isActive && role !== 'admin')) {
    throw new HttpError(404, 'not_found', 'Resource not found');
  }
  return resource;
}

function nameTaken(err: unknown): boolean {
  return (err as { code?: number }).code === 11000;
}

export async function createResource(actorId: string, input: CreateResourceInput) {
  let resource;
  try {
    resource = await Resource.create(input);
  } catch (err) {
    if (nameTaken(err)) throw new HttpError(409, 'name_taken', 'A resource with that name already exists');
    throw err;
  }
  await recordAudit({
    actor: { kind: 'user', userId: actorId },
    action: 'resource_created',
    entityType: 'resource',
    entityId: resource.id as string,
    meta: { name: resource.name, provider: resource.provider },
  });
  return resource;
}

/**
 * Edits a resource. Existing requests are not affected: each request keeps its
 * own snapshot of the resource taken when it was made, and everything that
 * grants or revokes access reads that snapshot, never this document.
 */
export async function updateResource(actorId: string, id: string, input: UpdateResourceInput) {
  const existing = await Resource.findById(id);
  if (!existing) throw new HttpError(404, 'not_found', 'Resource not found');

  const changes: Record<string, unknown> = { ...input };
  if (input.providerConfig !== undefined) {
    const parsed = providerConfigSchemas[existing.provider].safeParse(input.providerConfig);
    if (!parsed.success) {
      throw new HttpError(400, 'validation_error', 'Invalid provider configuration', {
        where: 'body',
        issues: parsed.error.issues.map((i) => ({ path: `providerConfig.${i.path.join('.')}`, message: i.message })),
      });
    }
    changes.providerConfig = parsed.data;
  }

  const diff: Record<string, { from: unknown; to: unknown }> = {};
  for (const [field, to] of Object.entries(changes)) {
    const from = (existing.toObject() as Record<string, unknown>)[field];
    if (JSON.stringify(from) !== JSON.stringify(to)) diff[field] = { from, to };
  }
  if (Object.keys(diff).length === 0) return existing;

  let updated;
  try {
    updated = await Resource.findByIdAndUpdate(id, { $set: changes }, { new: true });
  } catch (err) {
    if (nameTaken(err)) throw new HttpError(409, 'name_taken', 'A resource with that name already exists');
    throw err;
  }
  if (!updated) throw new HttpError(404, 'not_found', 'Resource not found');

  const actor = { kind: 'user' as const, userId: actorId };
  const base = { entityType: 'resource', entityId: id, actor };
  if (diff.isActive) {
    await recordAudit({ ...base, action: diff.isActive.to ? 'resource_activated' : 'resource_deactivated' });
  }
  const { isActive: _isActive, ...otherChanges } = diff;
  if (Object.keys(otherChanges).length > 0) {
    await recordAudit({ ...base, action: 'resource_updated', meta: { changes: otherChanges } });
  }
  return updated;
}
