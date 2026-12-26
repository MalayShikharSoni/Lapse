import { describe, expect, it } from 'vitest';
import type { Role } from '../../src/domain/roles';
import { STATUSES, TERMINAL_STATUSES, isOpenStatus, isTerminal, type Status } from '../../src/domain/statuses';
import {
  ACTIONS,
  RULES,
  actionsFrom,
  resolveTransition,
  type Action,
  type Actor,
  type RevokeIntent,
} from '../../src/domain/transitions';

/**
 * Who might be acting. "owner" means the person who made the request.
 */
interface Profile {
  actor: Actor;
  isOwner: boolean;
}

const PROFILES = {
  system: { actor: { kind: 'system' }, isOwner: false },
  'owner-requester': { actor: { kind: 'user', role: 'requester' }, isOwner: true },
  'other-requester': { actor: { kind: 'user', role: 'requester' }, isOwner: false },
  'owner-approver': { actor: { kind: 'user', role: 'approver' }, isOwner: true },
  'other-approver': { actor: { kind: 'user', role: 'approver' }, isOwner: false },
  'owner-admin': { actor: { kind: 'user', role: 'admin' }, isOwner: true },
  'other-admin': { actor: { kind: 'user', role: 'admin' }, isOwner: false },
} satisfies Record<string, Profile>;

type ProfileName = keyof typeof PROFILES;
const PROFILE_NAMES = Object.keys(PROFILES) as ProfileName[];

// Groups of people, written out here independently of the implementation.
const SYSTEM: ProfileName[] = ['system'];
const DECIDERS: ProfileName[] = ['other-approver', 'other-admin']; // never the owner
const OWNERS: ProfileName[] = ['owner-requester', 'owner-approver', 'owner-admin'];
const ENDERS: ProfileName[] = [...OWNERS, 'other-approver', 'other-admin'];
const APPROVER_OR_ADMIN: ProfileName[] = ['owner-approver', 'other-approver', 'owner-admin', 'other-admin'];

interface Expected {
  from: Status;
  action: Action;
  to: Status;
  who: ProfileName[];
  /** Intent expected on the result, when the transition sets one. */
  intent?: RevokeIntent;
}

/**
 * The state machine as the plan describes it, one line per allowed edge.
 * The exhaustive test below proves that everything NOT on this list is rejected.
 */
const ALLOWED: Expected[] = [
  // decision
  { from: 'pending', action: 'approve', to: 'provisioning', who: DECIDERS },
  { from: 'pending', action: 'reject', to: 'rejected', who: DECIDERS },
  { from: 'pending', action: 'cancel', to: 'cancelled', who: OWNERS },
  { from: 'pending', action: 'owner_disabled', to: 'cancelled', who: SYSTEM },
  // granting
  { from: 'provisioning', action: 'grant_succeeded', to: 'active', who: SYSTEM },
  { from: 'provisioning', action: 'invitation_sent', to: 'awaiting_acceptance', who: SYSTEM },
  { from: 'provisioning', action: 'grant_failed', to: 'grant_failed', who: SYSTEM },
  { from: 'awaiting_acceptance', action: 'invitation_accepted', to: 'active', who: SYSTEM },
  { from: 'awaiting_acceptance', action: 'invitation_lapsed', to: 'grant_failed', who: SYSTEM },
  { from: 'grant_failed', action: 'retry', to: 'provisioning', who: APPROVER_OR_ADMIN },
  { from: 'provisioning', action: 'grant_abandoned', to: 'revoking', who: SYSTEM, intent: 'revoke' },
  { from: 'awaiting_acceptance', action: 'grant_abandoned', to: 'revoking', who: SYSTEM, intent: 'revoke' },
  // ending access (always via revoking)
  { from: 'active', action: 'expire', to: 'revoking', who: SYSTEM, intent: 'expiry' },
  { from: 'active', action: 'revoke', to: 'revoking', who: ENDERS, intent: 'revoke' },
  { from: 'provisioning', action: 'revoke', to: 'revoking', who: ENDERS, intent: 'revoke' },
  { from: 'awaiting_acceptance', action: 'revoke', to: 'revoking', who: ENDERS, intent: 'revoke' },
  { from: 'grant_failed', action: 'revoke', to: 'revoking', who: ENDERS, intent: 'revoke' },
  // owner disabled
  { from: 'provisioning', action: 'owner_disabled', to: 'revoking', who: SYSTEM, intent: 'revoke' },
  { from: 'awaiting_acceptance', action: 'owner_disabled', to: 'revoking', who: SYSTEM, intent: 'revoke' },
  { from: 'active', action: 'owner_disabled', to: 'revoking', who: SYSTEM, intent: 'revoke' },
  { from: 'grant_failed', action: 'owner_disabled', to: 'revoking', who: SYSTEM, intent: 'revoke' },
  { from: 'revocation_failed', action: 'owner_disabled', to: 'revoking', who: SYSTEM, intent: 'revoke' },
  // revoking (the tests below pass intent "revoke" for these, so the end status is revoked)
  { from: 'revoking', action: 'revoke_completed', to: 'revoked', who: SYSTEM, intent: 'revoke' },
  { from: 'revoking', action: 'revoke_failed', to: 'revocation_failed', who: SYSTEM },
  { from: 'revocation_failed', action: 'retry', to: 'revoking', who: ['system', ...APPROVER_OR_ADMIN] },
];

function find(from: Status, action: Action): Expected | undefined {
  return ALLOWED.find((e) => e.from === from && e.action === action);
}

function run(from: Status, action: Action, profile: ProfileName, revokeIntent: RevokeIntent = 'revoke') {
  const { actor, isOwner } = PROFILES[profile];
  return resolveTransition({ from, action, actor, isOwner, revokeIntent });
}

describe('every allowed transition', () => {
  for (const e of ALLOWED) {
    for (const who of e.who) {
      it(`${e.from} --${e.action}--> ${e.to}  (${who})`, () => {
        const result = run(e.from, e.action, who);
        expect(result.ok).toBe(true);
        if (!result.ok) return;
        expect(result.to).toBe(e.to);
        expect(result.from).toBe(e.from);
        expect(result.isOpen).toBe(isOpenStatus(e.to));
        expect(result.revokeIntent).toBe(e.intent);
      });
    }
  }
});

describe('everything not on the list is rejected', () => {
  // Every status x every action x every kind of actor. If the combination is not an
  // allowed edge for that actor, it must be refused.
  for (const status of STATUSES) {
    it(`from ${status}: only the listed edges work`, () => {
      for (const action of ACTIONS) {
        for (const profile of PROFILE_NAMES) {
          const expected = find(status, action);
          const shouldPass = expected?.who.includes(profile) ?? false;
          const result = run(status, action, profile);
          expect(result.ok, `${status} --${action}-- ${profile}`).toBe(shouldPass);
        }
      }
    });
  }

  it('reports "invalid_transition" when the status has no such edge', () => {
    const result = run('pending', 'grant_succeeded', 'system');
    expect(result).toMatchObject({ ok: false, reason: 'invalid_transition' });
  });

  it('reports "forbidden" when the edge exists but the actor may not use it', () => {
    expect(run('pending', 'approve', 'other-requester')).toMatchObject({ ok: false, reason: 'forbidden' });
    expect(run('active', 'expire', 'other-admin')).toMatchObject({ ok: false, reason: 'forbidden' });
    expect(run('active', 'revoke', 'other-requester')).toMatchObject({ ok: false, reason: 'forbidden' });
    expect(run('pending', 'cancel', 'other-admin')).toMatchObject({ ok: false, reason: 'forbidden' });
    expect(run('grant_failed', 'retry', 'owner-requester')).toMatchObject({ ok: false, reason: 'forbidden' });
  });

  it('reports "forbidden" for a system-only action done by a person', () => {
    expect(run('revoking', 'revoke_completed', 'other-admin')).toMatchObject({ ok: false, reason: 'forbidden' });
    expect(run('provisioning', 'grant_succeeded', 'other-admin')).toMatchObject({ ok: false, reason: 'forbidden' });
  });
});

describe('no self-approval', () => {
  it.each(['owner-approver', 'owner-admin'] as const)('%s cannot approve their own request', (who) => {
    expect(run('pending', 'approve', who)).toMatchObject({ ok: false, reason: 'self_approval' });
  });

  it.each(['owner-approver', 'owner-admin'] as const)('%s cannot reject their own request', (who) => {
    expect(run('pending', 'reject', who)).toMatchObject({ ok: false, reason: 'self_approval' });
  });

  it('a different admin can approve', () => {
    expect(run('pending', 'approve', 'other-admin')).toMatchObject({ ok: true, to: 'provisioning' });
  });

  it('the owner can still cancel their own pending request', () => {
    expect(run('pending', 'cancel', 'owner-approver')).toMatchObject({ ok: true, to: 'cancelled' });
  });
});

describe('revoking and its end status', () => {
  it('ends as expired when the intent is expiry', () => {
    const result = run('revoking', 'revoke_completed', 'system', 'expiry');
    expect(result).toMatchObject({ ok: true, to: 'expired', isOpen: false, revokeIntent: 'expiry' });
  });

  it('ends as revoked when the intent is revoke', () => {
    const result = run('revoking', 'revoke_completed', 'system', 'revoke');
    expect(result).toMatchObject({ ok: true, to: 'revoked', isOpen: false, revokeIntent: 'revoke' });
  });

  it('refuses to complete without a stored intent', () => {
    const result = resolveTransition({ from: 'revoking', action: 'revoke_completed', actor: { kind: 'system' } });
    expect(result).toMatchObject({ ok: false, reason: 'missing_revoke_intent' });
  });

  it('expiry sets the expiry intent, manual revoke and disabling set the revoke intent', () => {
    expect(run('active', 'expire', 'system')).toMatchObject({ ok: true, revokeIntent: 'expiry' });
    expect(run('active', 'revoke', 'owner-requester')).toMatchObject({ ok: true, revokeIntent: 'revoke' });
    expect(run('active', 'owner_disabled', 'system')).toMatchObject({ ok: true, revokeIntent: 'revoke' });
  });

  it('a failed revoke is retried from revocation_failed without ever reaching a final status', () => {
    expect(run('revoking', 'revoke_failed', 'system')).toMatchObject({ ok: true, to: 'revocation_failed', isOpen: true });
    expect(run('revocation_failed', 'retry', 'system')).toMatchObject({ ok: true, to: 'revoking', isOpen: true });
  });
});

describe('structure of the machine', () => {
  const edges = RULES.map((rule) => ({
    from: rule.from,
    // by_intent leads to expired or revoked
    tos: rule.to === 'by_intent' ? (['expired', 'revoked'] as Status[]) : [rule.to],
  }));
  const targetsOf = (status: Status): Status[] =>
    edges.filter((e) => e.from === status).flatMap((e) => e.tos);

  it('has no duplicate (status, action) pairs', () => {
    const keys = RULES.map((r) => `${r.from}:${r.action}`);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('matches the list in this test exactly (same number of edges)', () => {
    expect(RULES.length).toBe(ALLOWED.length);
  });

  it('has no edges out of terminal statuses', () => {
    for (const status of TERMINAL_STATUSES) {
      expect(actionsFrom(status), status).toEqual([]);
      for (const action of ACTIONS) {
        for (const profile of PROFILE_NAMES) {
          expect(run(status, action, profile).ok, `${status} ${action} ${profile}`).toBe(false);
        }
      }
    }
  });

  it('never goes from grant_failed straight to a terminal status', () => {
    for (const to of targetsOf('grant_failed')) {
      expect(isTerminal(to), `grant_failed -> ${to}`).toBe(false);
    }
  });

  it('only reaches the "ended" statuses (expired, revoked) from revoking', () => {
    for (const rule of RULES) {
      const targets: Status[] = rule.to === 'by_intent' ? ['expired', 'revoked'] : [rule.to];
      if (targets.includes('expired') || targets.includes('revoked')) {
        expect(rule.from).toBe('revoking');
      }
    }
  });

  it('isOpen is false exactly in the four terminal statuses', () => {
    const closed = STATUSES.filter((s) => !isOpenStatus(s)).sort();
    expect(closed).toEqual(['cancelled', 'expired', 'rejected', 'revoked']);
    expect([...TERMINAL_STATUSES].sort()).toEqual(closed);
  });

  it('every resolved transition reports isOpen consistently with its target status', () => {
    for (const e of ALLOWED) {
      for (const who of e.who) {
        const result = run(e.from, e.action, who);
        if (result.ok) expect(result.isOpen).toBe(!isTerminal(result.to));
      }
    }
  });

  it('every non-initial status can be reached from pending', () => {
    const reached = new Set<Status>(['pending']);
    const queue: Status[] = ['pending'];
    while (queue.length > 0) {
      const next = queue.shift() as Status;
      for (const to of targetsOf(next)) {
        if (!reached.has(to)) {
          reached.add(to);
          queue.push(to);
        }
      }
    }
    expect([...reached].sort()).toEqual([...STATUSES].sort());
  });

  it('every open status can eventually reach a terminal status', () => {
    for (const start of STATUSES.filter(isOpenStatus)) {
      const seen = new Set<Status>([start]);
      const queue: Status[] = [start];
      let canFinish = false;
      while (queue.length > 0 && !canFinish) {
        const next = queue.shift() as Status;
        for (const to of targetsOf(next)) {
          if (isTerminal(to)) canFinish = true;
          if (!seen.has(to)) {
            seen.add(to);
            queue.push(to);
          }
        }
      }
      expect(canFinish, `${start} is a dead end`).toBe(true);
    }
  });

  it('requester role alone can never approve, reject, retry or complete anything', () => {
    const role: Role = 'requester';
    for (const rule of RULES) {
      if (['approve', 'reject', 'retry', 'revoke_completed', 'revoke_failed'].includes(rule.action)) {
        const result = resolveTransition({
          from: rule.from,
          action: rule.action,
          actor: { kind: 'user', role },
          isOwner: false,
          revokeIntent: 'revoke',
        });
        expect(result.ok, `${rule.from} ${rule.action}`).toBe(false);
      }
    }
  });
});
