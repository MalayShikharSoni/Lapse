import { z } from 'zod';

/**
 * Configuration comes from process.env only. This module never reads a file:
 * in development the dev script passes `--env-file`, in production the platform
 * supplies real environment variables.
 */
const flag = z
  .enum(['true', 'false'])
  .default('false')
  .transform((value) => value === 'true');

const envSchema = z
  .object({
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

  // --- Background worker (grants, expiry, revocation retries) ---
  WORKER_ENABLED: z
    .enum(['true', 'false'])
    .default('true')
    .transform((value) => value === 'true'),
  // Pause between the end of one tick and the start of the next.
  WORKER_INTERVAL_SECONDS: z.coerce.number().min(1).max(3600).default(5),
  // How long a worker owns a request it is processing. After a crash, the request is
  // picked up again once this has passed. Must be well above the provider timeout.
  WORKER_LEASE_SECONDS: z.coerce.number().min(2).max(3600).default(60),
  PROVIDER_TIMEOUT_SECONDS: z.coerce.number().min(1).max(600).default(15),
  // Failed revocations retry forever: wait base * 2^(n-1) seconds, never more than the cap.
  REVOKE_BACKOFF_BASE_SECONDS: z.coerce.number().min(1).max(3600).default(30),
  REVOKE_BACKOFF_CAP_SECONDS: z.coerce.number().min(1).max(86400).default(900),
  // After this many failed attempts the request is flagged "needs attention" (retries continue).
  REVOKE_ATTENTION_AFTER_ATTEMPTS: z.coerce.number().int().min(1).max(1000).default(5),
  // A GitHub invitation that is not accepted within this window is given up on.
  INVITATION_WINDOW_HOURS: z.coerce.number().positive().max(24 * 30).default(168),
  INVITATION_POLL_SECONDS: z.coerce.number().min(1).max(3600).default(30),

  // DEVELOPMENT ONLY. Makes every simulated revoke fail, to demonstrate retries and
  // the "needs attention" flag. Refused at startup when NODE_ENV is production.
  SIMULATED_REVOKE_FAILS: flag,

  // How many reverse proxies sit in front of this server (the host's load balancer counts as one).
  // The client address is read from X-Forwarded-For counting this many hops from the right, so a
  // browser cannot choose its own address by sending that header. Left unset it is 1 in production
  // and 0 otherwise; set it to 0 if nothing proxies the server.
  TRUST_PROXY_HOPS: z.coerce.number().int().min(0).max(10).optional(),

  // Lets `seed:demo` run when NODE_ENV is production, for demo logins on a live site. Without it
  // the seed refuses. In production it creates a requester, an approver and two simulated resources.
  ALLOW_DEMO_SEED_IN_PRODUCTION: flag,
  })
  .superRefine((env, ctx) => {
    if (env.SIMULATED_REVOKE_FAILS && env.NODE_ENV === 'production') {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['SIMULATED_REVOKE_FAILS'],
        message: 'is for development only and must not be set when NODE_ENV is production',
      });
    }
    // A slow provider call must never outlive the lease, or a second worker could start
    // the same request while the first is still talking to the provider.
    if (env.WORKER_LEASE_SECONDS < env.PROVIDER_TIMEOUT_SECONDS * 2) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['WORKER_LEASE_SECONDS'],
        message: 'must be at least twice PROVIDER_TIMEOUT_SECONDS',
      });
    }
    if (env.REVOKE_BACKOFF_CAP_SECONDS < env.REVOKE_BACKOFF_BASE_SECONDS) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['REVOKE_BACKOFF_CAP_SECONDS'],
        message: 'must not be lower than REVOKE_BACKOFF_BASE_SECONDS',
      });
    }
  });

export type Env = z.infer<typeof envSchema>;

/** Proxies to trust for the client address: the setting, else 1 in production (a host's proxy) and 0 elsewhere. */
export function trustProxyHops(env: Pick<Env, 'NODE_ENV' | 'TRUST_PROXY_HOPS'>): number {
  return env.TRUST_PROXY_HOPS ?? (env.NODE_ENV === 'production' ? 1 : 0);
}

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
