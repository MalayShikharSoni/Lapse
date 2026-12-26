import { describe, expect, it } from 'vitest';
import { createLoginThrottle } from '../src/middleware/loginThrottle';

describe('login throttle', () => {
  it('blocks after max failures within the window and tells how long to wait', () => {
    let now = 1_000_000;
    const throttle = createLoginThrottle({ max: 3, windowMs: 60_000, now: () => now });
    for (let i = 0; i < 3; i += 1) {
      expect(throttle.check('k').blocked).toBe(false);
      throttle.fail('k');
    }
    now += 10_000;
    expect(throttle.check('k')).toEqual({ blocked: true, retryAfterSeconds: 50 });
  });

  it('opens again after the window passes', () => {
    let now = 0;
    const throttle = createLoginThrottle({ max: 2, windowMs: 1_000, now: () => now });
    throttle.fail('k');
    throttle.fail('k');
    expect(throttle.check('k').blocked).toBe(true);
    now = 1_000;
    expect(throttle.check('k').blocked).toBe(false);
  });

  it('keeps keys separate and clears one key on success', () => {
    const throttle = createLoginThrottle({ max: 1 });
    throttle.fail('a');
    expect(throttle.check('a').blocked).toBe(true);
    expect(throttle.check('b').blocked).toBe(false);
    throttle.reset('a');
    expect(throttle.check('a').blocked).toBe(false);
  });
});
