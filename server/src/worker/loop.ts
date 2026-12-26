export interface LoopLogger {
  error: (...args: unknown[]) => void;
  warn: (...args: unknown[]) => void;
}

export interface LoopOptions {
  /** One unit of work (a tick). */
  run: () => Promise<unknown>;
  /** Pause between the END of one run and the START of the next. */
  intervalMs: number;
  log?: LoopLogger;
}

export interface Loop {
  start(): void;
  /** Stops scheduling and waits for a run that is already in progress to finish. */
  stop(): Promise<void>;
  /** Runs now, unless a run is already in progress, in which case it joins that one. */
  runNow(): Promise<void>;
  readonly running: boolean;
}

/**
 * A repeating job that can never overlap itself.
 *
 * The next run is scheduled only after the previous one has finished (not with
 * setInterval, which fires on a fixed clock whether or not the last run is done),
 * so a slow run just delays the next one. The first run starts immediately, which
 * is what picks up overdue work after a restart.
 */
export function createLoop(options: LoopOptions): Loop {
  const log: LoopLogger = options.log ?? console;
  let stopped = true;
  let current: Promise<void> | undefined;
  let loopDone: Promise<void> | undefined;
  let wake: (() => void) | undefined;
  let timer: NodeJS.Timeout | undefined;

  function runNow(): Promise<void> {
    if (current) return current; // never two at once
    const started = Date.now();
    const promise = (async () => {
      try {
        await options.run();
      } catch (err) {
        log.error('Worker tick failed:', err);
      }
      const took = Date.now() - started;
      if (took > options.intervalMs) {
        log.warn(`Worker tick took ${took} ms, longer than the ${options.intervalMs} ms interval; the next one waits for it.`);
      }
    })().finally(() => {
      current = undefined;
    });
    current = promise;
    return promise;
  }

  function pause(): Promise<void> {
    return new Promise<void>((resolve) => {
      wake = resolve;
      timer = setTimeout(resolve, options.intervalMs);
    });
  }

  async function loop(): Promise<void> {
    while (!stopped) {
      await runNow();
      if (stopped) break;
      await pause();
    }
  }

  return {
    start() {
      if (!stopped) return;
      stopped = false;
      loopDone = loop();
    },
    async stop() {
      stopped = true;
      if (timer) clearTimeout(timer);
      wake?.();
      await loopDone;
      await current;
    },
    runNow,
    get running() {
      return current !== undefined;
    },
  };
}
