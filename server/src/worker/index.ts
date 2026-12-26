import type { Env } from '../config/env';
import { getProvider } from '../providers/registry';
import { workerConfigFromEnv } from './config';
import { createLoop, type Loop } from './loop';
import { createProcessor } from './processor';

export interface RunningWorker {
  /** Stops scheduling and waits for the tick in progress, if any. */
  stop(): Promise<void>;
  loop: Loop;
}

/**
 * Starts the background worker inside this process. The first tick runs at once, so work
 * that became due while the server was down (expired access, half-finished grants and
 * revocations) is picked up as soon as it starts again.
 */
export function startWorker(env: Env, log: Pick<Console, 'info' | 'warn' | 'error'> = console): RunningWorker {
  const config = workerConfigFromEnv(env);
  const processor = createProcessor({ config, getProvider, log });

  const loop = createLoop({
    intervalMs: config.intervalMs,
    log,
    run: async () => {
      const result = await processor.runTick();
      const worked = Object.entries(result).filter(([, count]) => count > 0);
      if (worked.length > 0) {
        log.info(`Worker: ${worked.map(([name, count]) => `${name}=${count}`).join(' ')}`);
      }
    },
  });

  if (env.SIMULATED_REVOKE_FAILS) {
    log.warn('SIMULATED_REVOKE_FAILS is on: every simulated revoke will fail (development only).');
  }
  loop.start();
  log.info(`Worker started (every ${config.intervalMs / 1000}s after each tick finishes)`);
  return { stop: () => loop.stop(), loop };
}
