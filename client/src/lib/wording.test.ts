import { describe, expect, it } from 'vitest';
import { ApiError } from '../api/client';
import { STATUSES } from '../api/types';
import { makeEvent, makeRequest } from '../test/fixtures';
import { formatMinutes, friendlyError } from './errors';
import { describeEvent } from './history';
import { describeEndReason, explainStatus, pollDelayMs, STATUS_LABEL } from './status';
import { formatCountdown, spokenRemaining, timeAgo } from './time';

describe('status wording', () => {
  it('every status has a label, a tone, and a sentence for both owner and staff', () => {
    for (const status of STATUSES) {
      expect(STATUS_LABEL[status].label.length).toBeGreaterThan(2);
      expect(explainStatus(makeRequest({ status }), 'owner').length).toBeGreaterThan(20);
      expect(explainStatus(makeRequest({ status }), 'staff').length).toBeGreaterThan(10);
    }
  });

  it('tells a requester not to worry when removal is failing, and tells staff to act', () => {
    expect(explainStatus(makeRequest({ status: 'revocation_failed' }), 'owner')).toMatch(/do not need to do anything/);
    expect(explainStatus(makeRequest({ status: 'revocation_failed' }), 'staff')).toMatch(/retry/i);
  });

  it('the wording never uses internal words', () => {
    for (const status of STATUSES) {
      for (const viewer of ['owner', 'staff'] as const) {
        expect(explainStatus(makeRequest({ status }), viewer)).not.toMatch(/revoke|provision|grantAttemptedAt|lease|worker|token/i);
      }
    }
  });
});

describe('wording for a request that was closed', () => {
  const activatedAt = '2026-06-01T12:00:00Z';

  it('never says access was removed when Lapse removed nothing', () => {
    const text = explainStatus(makeRequest({ status: 'revoked' }), 'staff', [makeEvent({ action: 'revoke_skipped' })]);
    expect(text).toMatch(/removed nothing/);
    expect(text).not.toMatch(/has been removed/);
  });

  it('tells access that was on apart from access that never was', () => {
    expect(explainStatus(makeRequest({ status: 'revoked', activatedAt }), 'owner')).toMatch(/ended early/);
    expect(explainStatus(makeRequest({ status: 'revoked' }), 'owner')).toMatch(/before access was turned on/);
  });
});

describe('how often the page looks again', () => {
  const now = Date.parse('2026-06-01T12:00:00Z');
  const req = (status: Parameters<typeof makeRequest>[0] = {}) => makeRequest(status);

  it('stops once a request is finished', () => {
    for (const status of ['rejected', 'cancelled', 'expired', 'revoked'] as const) {
      expect(pollDelayMs(req({ status }), now)).toBeNull();
    }
  });

  it('looks quickly while something is being set up or removed', () => {
    expect(pollDelayMs(req({ status: 'provisioning' }), now)).toBe(2000);
    expect(pollDelayMs(req({ status: 'revoking' }), now)).toBe(2000);
  });

  it('looks quickly near the end of active access, and calmly before that', () => {
    const soon = new Date(now + 10_000).toISOString();
    const later = new Date(now + 60 * 60_000).toISOString();
    const overdue = new Date(now - 3000).toISOString();
    expect(pollDelayMs(req({ status: 'active', expiresAt: soon }), now)).toBe(2000);
    expect(pollDelayMs(req({ status: 'active', expiresAt: overdue }), now)).toBe(2000);
    expect(pollDelayMs(req({ status: 'active', expiresAt: later }), now)).toBe(10_000);
  });

  it('keeps watching a failing removal', () => {
    expect(pollDelayMs(req({ status: 'revocation_failed' }), now)).not.toBeNull();
  });
});

describe('history wording', () => {
  const requester = { id: 'u-me', isStaff: false };
  const staff = { id: 'staff', isStaff: true };

  it('says "You" for your own actions, a name for others, and Lapse for the system', () => {
    const mine = makeEvent({ action: 'create', actor: { kind: 'user', userId: 'u-me', name: 'Rita' } });
    const other = makeEvent({ action: 'approve', actor: { kind: 'user', userId: 'a1', name: 'Alex Approver' } });
    const system = makeEvent({ action: 'expire' });
    expect(describeEvent(mine, requester).by).toBe('You');
    expect(describeEvent(other, requester).by).toBe('Alex Approver');
    expect(describeEvent(system, requester).by).toBe('Lapse (automatic)');
  });

  it('shows the approver\'s note and the reason access was ended', () => {
    expect(describeEvent(makeEvent({ action: 'approve', meta: { note: 'Go ahead' } }), requester).detail).toBe('Go ahead');
    expect(describeEvent(makeEvent({ action: 'revoke', meta: { reason: 'No longer needed' } }), requester).detail).toBe('No longer needed');
  });

  it('shows error text from the provider to staff only', () => {
    const failed = makeEvent({ action: 'revoke_failed', meta: { error: 'GitHub rejected the credentials (401)', attempts: 3 } });
    expect(describeEvent(failed, staff).detail).toMatch(/Attempt 3\. GitHub rejected/);
    expect(describeEvent(failed, requester).detail).toBeUndefined();
    const grant = makeEvent({ action: 'grant_failed', meta: { kind: 'grant_error', reason: 'secret detail' } });
    expect(describeEvent(grant, requester).detail).toBeUndefined();
    expect(describeEvent(grant, staff).detail).toBe('secret detail');
  });

  it('explains closing a request that Lapse never granted', () => {
    expect(describeEvent(makeEvent({ action: 'revoke_skipped' }), requester).detail).toMatch(/never turned access on/);
  });

  it('reads sensibly for an action it has never heard of', () => {
    expect(describeEvent(makeEvent({ action: 'something_new' }), requester).title).toBe('Something new');
  });

  it('describes every action the server can write', () => {
    const actions = [
      'create', 'approve', 'reject', 'cancel', 'grant_succeeded', 'invitation_sent', 'invitation_accepted', 'invitation_lapsed',
      'grant_failed', 'retry', 'expire', 'revoke', 'owner_disabled', 'revoke_completed', 'revoke_skipped', 'revoke_failed',
    ];
    for (const action of actions) {
      const line = describeEvent(makeEvent({ action }), requester);
      expect(line.title).not.toMatch(/_/);
      expect(line.title.length).toBeGreaterThan(3);
    }
  });
});

describe('error messages', () => {
  const api = (status: number, code: string, message = 'raw server text', details?: unknown) => new ApiError(status, code, message, details);

  it('turns known problems into plain advice', () => {
    expect(friendlyError(api(401, 'invalid_credentials'))).toMatch(/do not match/);
    expect(friendlyError(api(0, 'network'))).toMatch(/internet connection/);
    expect(friendlyError(api(409, 'duplicate_open_request'))).toMatch(/already have an open request/);
    expect(friendlyError(api(409, 'state_changed'))).toMatch(/just changed/);
    expect(friendlyError(api(429, 'too_many_attempts'))).toMatch(/Wait a few minutes/);
  });

  it('never shows a server error\'s raw text', () => {
    const text = friendlyError(api(500, 'internal_error', 'MongoServerError: E11000 stack trace'));
    expect(text).not.toMatch(/Mongo|E11000|stack/);
    expect(text).toMatch(/Please try again/);
    expect(friendlyError(new Error('TypeError: x is undefined'))).not.toMatch(/TypeError/);
  });

  it('names the longest allowed time', () => {
    expect(friendlyError(api(400, 'duration_too_long', 'x', { maxDurationMinutes: 240 }))).toMatch(/4 hours/);
  });

  it('reads out the first thing wrong with a form', () => {
    const err = api(400, 'validation_error', 'Invalid request', { issues: [{ path: 'password', message: 'Password must be at least 8 characters' }] });
    expect(friendlyError(err)).toBe('Password: Password must be at least 8 characters');
  });

  it('formats durations the way people say them', () => {
    expect(formatMinutes(1)).toBe('1 minute');
    expect(formatMinutes(45)).toBe('45 minutes');
    expect(formatMinutes(60)).toBe('1 hour');
    expect(formatMinutes(90)).toBe('1 h 30 min');
    expect(formatMinutes(240)).toBe('4 hours');
    expect(formatMinutes(2880)).toBe('2 days');
  });
});

describe('time formatting', () => {
  it('counts down as m:ss, h:mm:ss and d hh:mm:ss, and never goes negative', () => {
    expect(formatCountdown(59_000)).toBe('0:59');
    expect(formatCountdown(61_000)).toBe('1:01');
    expect(formatCountdown(3_725_000)).toBe('1:02:05');
    expect(formatCountdown(90_061_000)).toBe('1d 01:01:01');
    expect(formatCountdown(-5000)).toBe('0:00');
  });

  it('says the time left in words for screen readers', () => {
    expect(spokenRemaining(60_000)).toBe('1 minute left');
    expect(spokenRemaining(3_660_000)).toBe('1 hour 1 minute left');
    expect(spokenRemaining(30_000)).toBe('30 seconds left');
  });

  it('says how long ago something happened', () => {
    const now = Date.parse('2026-06-01T12:00:00Z');
    expect(timeAgo('2026-06-01T11:59:50Z', now)).toBe('just now');
    expect(timeAgo('2026-06-01T11:55:00Z', now)).toBe('5 minutes ago');
    expect(timeAgo('2026-06-01T09:00:00Z', now)).toBe('3 hours ago');
    expect(timeAgo('2026-05-30T12:00:00Z', now)).toBe('2 days ago');
  });
});

describe('once the time is up', () => {
  const request = makeRequest({ status: 'active', expiresAt: '2026-06-01T12:00:00Z' });

  it('stops saying the access is on', () => {
    const after = Date.parse('2026-06-01T12:00:01Z');
    expect(explainStatus(request, 'owner', [], after)).toMatch(/Your time is up/);
    expect(explainStatus(request, 'staff', [], after)).toMatch(/The time is up/);
    expect(explainStatus(request, 'owner', [], Date.parse('2026-06-01T11:59:00Z'))).toMatch(/access is on/);
  });

  it('words the reasons Lapse writes, and leaves typed ones alone', () => {
    expect(describeEndReason('access expired')).toBe('The time ran out');
    expect(describeEndReason('no longer on the incident')).toBe('no longer on the incident');
  });
});
