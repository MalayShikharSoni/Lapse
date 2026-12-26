import { z } from 'zod';
import { STATUSES } from '../domain/statuses';

export const createRequestBody = z.object({
  resourceId: z.string().regex(/^[a-f0-9]{24}$/i, 'Invalid resource id'),
  reason: z.string().trim().min(1, 'A reason is required').max(1000),
  durationMinutes: z.number().int().min(1).max(60 * 24 * 365),
});

export const listRequestsQuery = z.object({
  scope: z.enum(['mine', 'all']).default('mine'),
  status: z.enum(STATUSES).optional(),
  needsAttention: z
    .enum(['true', 'false'])
    .transform((value) => value === 'true')
    .optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

export const approveBody = z.object({ note: z.string().trim().max(1000).optional() });
export const rejectBody = z.object({ note: z.string().trim().min(1, 'A note is required').max(1000) });
export const revokeBody = z.object({ reason: z.string().trim().min(1, 'A reason is required').max(1000) });

export const auditQuery = z.object({
  entityId: z.string().trim().min(1).max(100).optional(),
  actor: z.string().regex(/^[a-f0-9]{24}$/i, 'Invalid user id').optional(),
  action: z.string().trim().min(1).max(100).optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

export type CreateRequestInput = z.infer<typeof createRequestBody>;
export type ListRequestsQuery = z.infer<typeof listRequestsQuery>;
export type AuditQuery = z.infer<typeof auditQuery>;
