import { z } from 'zod';
import { ROLES } from '../domain/roles';

export const objectIdParam = z.object({
  id: z.string().regex(/^[a-f0-9]{24}$/i, 'Invalid id'),
});

export const roleBody = z.object({ role: z.enum(ROLES) });

export const disabledBody = z.object({ isDisabled: z.boolean() });

/** GitHub usernames: letters, digits and single hyphens, up to 39 characters. */
export const githubUsername = z
  .string()
  .trim()
  .regex(/^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/, 'Not a valid GitHub username');

/** Send null (or an empty string) to clear the GitHub username. */
export const updateMeBody = z
  .object({
    name: z.string().trim().min(1).max(100).optional(),
    githubUsername: z.union([githubUsername, z.literal('').transform(() => null), z.null()]).optional(),
  })
  .refine((value) => value.name !== undefined || value.githubUsername !== undefined, {
    message: 'Nothing to update',
  });

export type UpdateMeInput = z.infer<typeof updateMeBody>;
