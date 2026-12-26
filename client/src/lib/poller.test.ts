import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startPoller, type PollerOptions } from './poller';

/** A tab we can hide and show, and a loader whose answers the test controls. */
function setup(overrides: Partial<PollerOptions<number>> = {}) {
  let hidden = false;
  let visibleCallback: (() => void) | undefined;
  const loads: Array<{ resolve: (n: number) => void; reject: (e: unknown) => void }> = [];
  const seen: number[] = [];
  const failures: Array<{ error: unknown; hadData: boolean }> = [];
  let delay: number | null = 5000;

  const poller = startPoller<number>({
    load: () =>
      new Promise<number>((resolve, reject) => {
        loads.push({ resolve, reject });
      }),
    nextDelayMs: () => delay,
    onData: (n) => seen.push(n),
    onFailure: (error, hadData) => failures.push({ error, hadData }),
    isHidden: () => hidden,
    onBecameVisible: (cb) => {
      visibleCallback = cb;
      return () => {
        visibleCallback = undefined;
      };
    },
    ...overrides,
  });

  return {
    poller,
    loads,
    seen,
    failures,
    setDelay: (d: number | null) => (delay = d),
    hide: () => (hidden = true),
    show: () => {
      hidden = false;
      visibleCallback?.();
    },
    listening: () => visibleCallback !== undefined,
    /** Finishes the oldest load that is waiting. */
    async answer(n: number) {
      loads[loads.length - 1]?.resolve(n);
      await vi.advanceTimersByTimeAsync(0);
    },
  };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('poller', () => {
  it('looks straight away, then again after the delay', async () => {
    const t = setup();
    expect(t.loads).toHaveLength(1);
    await t.answer(1);
    expect(t.seen).toEqual([1]);
    await vi.advanceTimersByTimeAsync(4999);
    expect(t.loads).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(t.loads).toHaveLength(2);
    t.poller.stop();
  });

  it('never starts a look while the previous one is still running, however slow it is', async () => {
    const t = setup({ nextDelayMs: () => 100 });
    await vi.advanceTimersByTimeAsync(60_000); // a minute passes and the first look has not finished
    expect(t.loads).toHaveLength(1);
    t.poller.refresh(); // even asking to look now joins the one in progress
    expect(t.loads).toHaveLength(1);
    await t.answer(1);
    await vi.advanceTimersByTimeAsync(100);
    expect(t.loads).toHaveLength(2);
    t.poller.stop();
  });

  it('stops for good once the delay is null (the request is finished)', async () => {
    const t = setup();
    await t.answer(1);
    t.setDelay(null);
    await vi.advanceTimersByTimeAsync(5000);
    await t.answer(2);
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(t.loads).toHaveLength(2);
    expect(t.seen).toEqual([1, 2]);
    t.poller.stop();
  });

  it('waits while the tab is hidden, and looks at once when the person comes back', async () => {
    const t = setup();
    await t.answer(1);
    t.hide();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(t.loads).toHaveLength(1); // nothing while hidden
    t.show();
    expect(t.loads).toHaveLength(2); // straight away on return
    await t.answer(2);
    await vi.advanceTimersByTimeAsync(5000); // and the normal rhythm resumes
    expect(t.loads).toHaveLength(3);
    t.poller.stop();
  });

  it('keeps what is on screen when a refresh fails, says so, and quietly tries again', async () => {
    const t = setup({ failureDelayMs: 7000 });
    await t.answer(1);
    await vi.advanceTimersByTimeAsync(5000);
    t.loads[1]?.reject(new Error('offline'));
    await vi.advanceTimersByTimeAsync(0);
    expect(t.failures).toHaveLength(1);
    expect(t.failures[0]?.hadData).toBe(true);
    expect(t.seen).toEqual([1]); // nothing was thrown away
    await vi.advanceTimersByTimeAsync(7000);
    expect(t.loads).toHaveLength(3);
    await t.answer(2);
    expect(t.seen).toEqual([1, 2]);
    t.poller.stop();
  });

  it('does not retry by itself when the very first load fails: the person chooses', async () => {
    const t = setup();
    t.loads[0]?.reject(new Error('down'));
    await vi.advanceTimersByTimeAsync(0);
    expect(t.failures[0]?.hadData).toBe(false);
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(t.loads).toHaveLength(1);
    t.poller.refresh(); // pressing "Try again"
    expect(t.loads).toHaveLength(2);
    t.poller.stop();
  });

  it('stop() ends everything: no more looks, no more updates, and the tab listener is removed', async () => {
    const t = setup();
    await t.answer(1);
    expect(t.listening()).toBe(true);
    t.poller.stop();
    expect(t.listening()).toBe(false);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(t.loads).toHaveLength(1);
    t.loads[0]?.resolve(99); // an answer that arrives after stopping is ignored
    await vi.advanceTimersByTimeAsync(0);
    expect(t.seen).toEqual([1]);
  });

  it('ignores the answer to a look that finished after stop()', async () => {
    const t = setup();
    t.poller.stop();
    await t.answer(5);
    expect(t.seen).toEqual([]);
  });
});
