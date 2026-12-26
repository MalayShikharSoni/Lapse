import type { GrantProvider } from '../../src/providers/GrantProvider';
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

export interface WorldOptions<P extends GrantProvider = SimulatedProvider> {
  config?: Partial<WorkerConfig>;
  provider?: P;
  clock?: Clock;
  checkpoint?: (point: Checkpoint, requestId: string) => void | Promise<void>;
}

/**
 * A processor wired to a simulated provider and a hand-moved clock. Two worlds sharing
 * the same provider and clock behave like two server instances, or one server before
 * and after a restart.
 */
export function makeWorld<P extends GrantProvider = SimulatedProvider>(options: WorldOptions<P> = {}) {
  const provider = (options.provider ?? new SimulatedProvider()) as P;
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

/** Waits until a condition is true, instead of guessing how long something takes on a busy machine. */
export async function waitFor(condition: () => boolean, timeoutMs = 10_000): Promise<void> {
  const began = Date.now();
  while (!condition()) {
    if (Date.now() - began > timeoutMs) throw new Error(`waitFor timed out after ${timeoutMs} ms`);
    await sleep(5);
  }
}
