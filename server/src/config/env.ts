import { z } from 'zod';

/**
 * Configuration comes from process.env only. This module never reads a file:
 * in development the dev script passes `--env-file`, in production the platform
 * supplies real environment variables.
 */
const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  MONGODB_URI: z.string().min(1, 'MONGODB_URI is required'),
  JWT_SECRET: z.string().min(32, 'JWT_SECRET must be at least 32 characters'),
  // How long a login lasts, in hours.
  SESSION_HOURS: z.coerce.number().positive().max(24 * 30).default(8),
  // bcrypt cost. Lower only in tests, where hashing speed matters more than strength.
  BCRYPT_ROUNDS: z.coerce.number().int().min(4).max(15).default(12),
  // Required only when a github-backed resource is used; checked where it is used.
  GITHUB_TOKEN: z
    .string()
    .optional()
    .transform((value) => (value === '' ? undefined : value)),
});

export type Env = z.infer<typeof envSchema>;

export class EnvError extends Error {
  constructor(public readonly issues: string[]) {
    super(`Invalid environment configuration:\n${issues.map((i) => `  - ${i}`).join('\n')}`);
    this.name = 'EnvError';
  }
}

export function loadEnv(source: NodeJS.ProcessEnv = process.env): Env {
  const parsed = envSchema.safeParse(source);
  if (!parsed.success) {
    throw new EnvError(
      parsed.error.issues.map((issue) => `${issue.path.join('.') || 'env'}: ${issue.message}`),
    );
  }
  return parsed.data;
}

let cached: Env | undefined;

/** The validated process environment, read once. Called at startup so a bad config fails fast. */
export function getEnv(): Env {
  cached ??= loadEnv();
  return cached;
}

/** For tests that change process.env. */
export function resetEnvCache(): void {
  cached = undefined;
}
