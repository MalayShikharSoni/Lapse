import { z } from 'zod';

const email = z.string().trim().toLowerCase().email().max(254);

// bcrypt only uses the first 72 bytes, so longer passwords are refused rather than silently cut.
const password = z
  .string()
  .min(8, 'Password must be at least 8 characters')
  .refine((value) => Buffer.byteLength(value, 'utf8') <= 72, 'Password must be at most 72 bytes');

/** `role` is not in this schema, so zod strips it: signup always creates a requester. */
export const signupBody = z.object({
  email,
  password,
  name: z.string().trim().min(1).max(100),
});

export const loginBody = z.object({
  email,
  password: z.string().min(1).max(1000),
});

export type SignupInput = z.infer<typeof signupBody>;
export type LoginInput = z.infer<typeof loginBody>;
