import { z } from 'zod';

const githubName = /^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/;

/**
 * Per-provider settings. `.strict()` rejects unknown keys, so a token or any
 * other secret cannot be tucked into a resource: credentials come from the
 * environment only.
 */
export const providerConfigSchemas = {
  simulated: z.object({}).strict(),
  github: z
    .object({
      owner: z.string().regex(githubName, 'Not a valid GitHub owner'),
      repo: z
        .string()
        .regex(/^[A-Za-z0-9._-]{1,100}$/, 'Not a valid repository name')
        .refine((repo) => repo !== '.' && repo !== '..', 'Not a valid repository name'),
      permission: z.enum(['pull', 'triage', 'push', 'maintain', 'admin']),
    })
    .strict(),
} as const;

export type ProviderName = keyof typeof providerConfigSchemas;

const MAX_DURATION_MINUTES = 60 * 24 * 365;

const common = {
  name: z.string().trim().min(1).max(100),
  description: z.string().trim().max(1000).default(''),
  maxDurationMinutes: z.number().int().min(1).max(MAX_DURATION_MINUTES),
  isActive: z.boolean().default(true),
};

export const createResourceBody = z.discriminatedUnion('provider', [
  z.object({
    ...common,
    provider: z.literal('simulated'),
    providerConfig: providerConfigSchemas.simulated.default({}),
  }),
  z.object({
    ...common,
    provider: z.literal('github'),
    providerConfig: providerConfigSchemas.github,
  }),
]);

/**
 * `provider` is deliberately not editable: it is strict, so sending it is a 400.
 * `providerConfig` is checked against the resource's own provider in the service.
 */
export const updateResourceBody = z
  .object({
    name: common.name.optional(),
    description: z.string().trim().max(1000).optional(),
    maxDurationMinutes: common.maxDurationMinutes.optional(),
    providerConfig: z.record(z.unknown()).optional(),
    isActive: z.boolean().optional(),
  })
  .strict()
  .refine((value) => Object.keys(value).length > 0, { message: 'Nothing to update' });

export type CreateResourceInput = z.infer<typeof createResourceBody>;
export type UpdateResourceInput = z.infer<typeof updateResourceBody>;
