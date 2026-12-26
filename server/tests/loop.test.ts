import { describe, expect, it } from 'vitest';
import { createLoop } from '../src/worker/loop';
import { sleep, silentLog, waitFor } from './helpers/worker';

describe('worker loop', () => {
  it('never runs two ticks at the same time, even when a tick is slower than the interval', async () => {
    let active = 0;
    let maxActive = 0;
    const starts: number[] = [];
    const ends: number[] = [];
    const loop = createLoop({
      intervalMs: 10,
      log: silentLog,
      run: async () => {
        active += 1;
        maxActive = Math.max(maxActive, active);
        starts.push(Date.now());
        await sleep(60); // six times the interval
        ends.push(Date.now());
        active -= 1;
      },
    });
    loop.start();
    await waitFor(() => starts.length >= 3);
    await loop.stop();

    expect(starts.length).toBeGreaterThanOrEqual(3);
    expect(maxActive).toBe(1);
    // Each run starts only after the previous one ended, plus (about) the interval.
    for (let i = 1; i < starts.length; i += 1) {
      expect(starts[i] as number).toBeGreaterThanOrEqual((ends[i - 1] as number) + 8);
    }
  });

  it('does not start a second tick when asked to run now during a tick: it joins the one in progress', async () => {
    let calls = 0;
    let active = 0;
    let maxActive = 0;
    const loop = createLoop({
      intervalMs: 1000,
      log: silentLog,
      run: async () => {
        calls += 1;
        active += 1;
        maxActive = Math.max(maxActive, active);
        await sleep(80);
        active -= 1;
      },
    });
    await Promise.all([loop.runNow(), loop.runNow(), loop.runNow()]);
    expect(calls).toBe(1);
    expect(maxActive).toBe(1);
    await loop.runNow();
    expect(calls).toBe(2);
  });

  it('runs the first tick immediately, which is how overdue work is found after a restart', async () => {
    const times: number[] = [];
    const began = Date.now();
    const loop = createLoop({
      intervalMs: 5000,
      log: silentLog,
      run: async () => {
        times.push(Date.now() - began);
      },
    });
    loop.start();
    await waitFor(() => times.length >= 1);
    await sleep(60); // no second tick follows within the 5000 ms interval
    await loop.stop();
    expect(times).toHaveLength(1);
    // "Immediately" means well inside the 5000 ms interval, not an exact number of milliseconds.
    expect(times[0]).toBeLessThan(2000);
  });

  it('keeps going after a tick throws', async () => {
    let calls = 0;
    const errors: unknown[][] = [];
    const loop = createLoop({
      intervalMs: 10,
      log: { warn: () => undefined, error: (...args) => errors.push(args) },
      run: async () => {
        calls += 1;
        if (calls === 1) throw new Error('database blinked');
      },
    });
    loop.start();
    await waitFor(() => calls >= 3);
    await loop.stop();
    expect(calls).toBeGreaterThanOrEqual(3);
    expect(errors).toHaveLength(1);
  });

  it('warns when a tick overruns the interval', async () => {
    const warnings: unknown[][] = [];
    const loop = createLoop({
      intervalMs: 10,
      log: { error: () => undefined, warn: (...args) => warnings.push(args) },
      run: () => sleep(40),
    });
    await loop.runNow();
    expect(warnings).toHaveLength(1);
    expect(String(warnings[0]?.[0])).toMatch(/longer than the 10 ms interval/);
  });

  it('stop() waits for the tick in progress and then nothing more runs', async () => {
    let finished = false;
    let calls = 0;
    const loop = createLoop({
      intervalMs: 10,
      log: silentLog,
      run: async () => {
        calls += 1;
        await sleep(100);
        finished = true;
      },
    });
    loop.start();
    await waitFor(() => calls >= 1); // the first tick has begun and is mid-way
    expect(loop.running).toBe(true);
    await loop.stop();
    expect(finished).toBe(true);
    expect(loop.running).toBe(false);
    const callsAtStop = calls;
    await sleep(80);
    expect(calls).toBe(callsAtStop);
  });

  it('can be stopped between ticks without waiting for the whole interval', async () => {
    const loop = createLoop({ intervalMs: 60_000, log: silentLog, run: async () => undefined });
    loop.start();
    await sleep(20);
    const began = Date.now();
    await loop.stop();
    expect(Date.now() - began).toBeLessThan(500);
  });

  it('start() twice does not create a second loop', async () => {
    let active = 0;
    let maxActive = 0;
    const loop = createLoop({
      intervalMs: 5,
      log: silentLog,
      run: async () => {
        active += 1;
        maxActive = Math.max(maxActive, active);
        await sleep(15);
        active -= 1;
      },
    });
    loop.start();
    loop.start();
    await sleep(120);
    await loop.stop();
    expect(maxActive).toBe(1);
  });
});
