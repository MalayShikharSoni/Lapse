import { SimulatedProvider } from '../../src/providers/simulatedProvider';
import type { WorkerConfig } from '../../src/worker/config';
import { createProcessor, type Checkpoint } from '../../src/worker/processor';

export const silentLog = { info: () => undefined, warn: () => undefined, error: () => undefined };

export const BASE_CONFIG: WorkerConfig = {
  intervalMs: 50,
  leaseMs: 10_000,
  providerTimeoutMs: 1_000,
  revokeBackoffBaseMs: 1_000,
  revokeBackoffCapMs: 8_000,
  revokeAttentionAfter: 3,
  invitationWindowMs: 60 * 60_000,
  invitationPollMs: 5_000,
  batchSize: 25,
};

/** A clock the test moves by hand, so "a minute later" takes no time. */
export function makeClock(start = new Date('2026-06-01T12:00:00.000Z')) {
  let current = start.getTime();
  return {
    now: () => new Date(current),
    advance(ms: number) {
      current += ms;
    },
    set(date: Date) {
      current = date.getTime();
    },
  };
}

export type Clock = ReturnType<typeof makeClock>;

export interface WorldOptions {
  config?: Partial<WorkerConfig>;
  provider?: SimulatedProvider;
  clock?: Clock;
  checkpoint?: (point: Checkpoint, requestId: string) => void | Promise<void>;
}

/**
 * A processor wired to a simulated provider and a hand-moved clock. Two worlds sharing
 * the same provider and clock behave like two server instances, or one server before
 * and after a restart.
 */
export function makeWorld(options: WorldOptions = {}) {
  const provider = options.provider ?? new SimulatedProvider();
  const clock = options.clock ?? makeClock();
  const config = { ...BASE_CONFIG, ...options.config };
  const processor = createProcessor({
    config,
    getProvider: () => provider,
    now: clock.now,
    random: () => 0.5, // no jitter, so backoff times are exact
    log: silentLog,
    ...(options.checkpoint ? { checkpoint: options.checkpoint } : {}),
  });
  return { provider, clock, config, tick: () => processor.runTick() };
}

export const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
