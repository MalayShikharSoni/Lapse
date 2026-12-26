import type { Env } from '../config/env';

/** Everything the worker's timing depends on, in milliseconds. Tests pass their own. */
export interface WorkerConfig {
  intervalMs: number;
  leaseMs: number;
  providerTimeoutMs: number;
  revokeBackoffBaseMs: number;
  revokeBackoffCapMs: number;
  revokeAttentionAfter: number;
  invitationWindowMs: number;
  invitationPollMs: number;
  /** At most this many requests are handled per duty per tick, so a tick stays short. */
  batchSize: number;
}

export function workerConfigFromEnv(env: Env): WorkerConfig {
  return {
    intervalMs: env.WORKER_INTERVAL_SECONDS * 1000,
    leaseMs: env.WORKER_LEASE_SECONDS * 1000,
    providerTimeoutMs: env.PROVIDER_TIMEOUT_SECONDS * 1000,
    revokeBackoffBaseMs: env.REVOKE_BACKOFF_BASE_SECONDS * 1000,
    revokeBackoffCapMs: env.REVOKE_BACKOFF_CAP_SECONDS * 1000,
    revokeAttentionAfter: env.REVOKE_ATTENTION_AFTER_ATTEMPTS,
    invitationWindowMs: env.INVITATION_WINDOW_HOURS * 3_600_000,
    invitationPollMs: env.INVITATION_POLL_SECONDS * 1000,
    batchSize: 25,
  };
}

/** Wait before retry number `attempt` (1 = first failure): base * 2^(attempt-1), capped, with jitter. */
export function revokeBackoffMs(config: WorkerConfig, attempt: number, random: () => number): number {
  const exponential = config.revokeBackoffBaseMs * 2 ** Math.max(0, attempt - 1);
  const jittered = exponential * (0.8 + 0.4 * random()); // +/- 20%
  return Math.round(Math.min(config.revokeBackoffCapMs, jittered));
}
