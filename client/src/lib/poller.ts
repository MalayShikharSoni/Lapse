export interface PollerOptions<T> {
  load: (signal: AbortSignal) => Promise<T>;
  /** How long to wait before looking again; null means it is finished, stop. */
  nextDelayMs: (data: T) => number | null;
  onData: (data: T) => void;
  /** `hadData` is true when something is already on screen, so the failure is only a failed refresh. */
  onFailure: (error: unknown, hadData: boolean) => void;
  /** Wait this long before retrying after a failed refresh. */
  failureDelayMs?: number;
  isHidden: () => boolean;
  /** Called when the person comes back to the tab. Returns how to stop listening. */
  onBecameVisible: (callback: () => void) => () => void;
}

export interface Poller {
  /** Look again now (unless a look is already under way). */
  refresh: () => void;
  stop: () => void;
}

/**
 * Keeps something fresh. The next look is scheduled only after the current one has finished, so
 * looks never overlap; it waits while the tab is hidden and looks at once when the person returns;
 * a failed refresh keeps what is on screen and quietly tries again.
 */
export function startPoller<T>(options: PollerOptions<T>): Poller {
  const failureDelay = options.failureDelayMs ?? 10_000;
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running = false;
  let stopped = false;
  let hasData = false;

  const schedule = (delay: number | null) => {
    clearTimeout(timer);
    if (delay === null || stopped) return;
    timer = setTimeout(() => {
      if (options.isHidden()) return; // resumed by onBecameVisible
      void run();
    }, delay);
  };

  const run = async () => {
    if (running || stopped) return;
    running = true;
    clearTimeout(timer);
    try {
      const data = await options.load(controller.signal);
      if (stopped) return;
      hasData = true;
      options.onData(data);
      schedule(options.nextDelayMs(data));
    } catch (err) {
      if (stopped || (err instanceof DOMException && err.name === 'AbortError')) return;
      options.onFailure(err, hasData);
      if (hasData) schedule(failureDelay); // with nothing on screen the person chooses when to retry
    } finally {
      running = false;
    }
  };

  const stopListening = options.onBecameVisible(() => {
    if (!options.isHidden()) void run();
  });
  void run();

  return {
    refresh: () => void run(),
    stop: () => {
      stopped = true;
      clearTimeout(timer);
      controller.abort();
      stopListening();
    },
  };
}
