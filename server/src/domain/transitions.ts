/**
 * The access-request state machine, as pure data and one pure function.
 *
 * No database, no Express, no clock: given where a request is, what is being
 * done to it and who is doing it, `resolveTransition` says whether that is
 * allowed and what the new status is. Services call it before every status
 * change and then apply the result with one atomic database update.
 */
import type { Role } from './roles';
import { isOpenStatus, type Status } from './statuses';

/** Things that can happen to a request. A transition is (from status + action). */
export const ACTIONS = [
  'approve',
  'reject',
  'cancel',
  'owner_disabled',
  'grant_succeeded',
  'invitation_sent',
  'grant_failed',
  'invitation_accepted',
  'invitation_lapsed',
  'grant_abandoned',
  'expire',
  'revoke',
  'retry',
  'revoke_completed',
  'revoke_failed',
] as const;

export type Action = (typeof ACTIONS)[number];

/** Why a request is being revoked. It decides the final status: expired or revoked. */
export type RevokeIntent = 'expiry' | 'revoke';

/** Who is acting: the background worker, or a signed-in user with a role. */
export type Actor = { kind: 'system' } | { kind: 'user'; role: Role };

/**
 * Who is allowed to perform a rule:
 * - `owner`: the user who made the request (only if `isOwner` is true)
 * - `approver` / `admin`: users with that role
 * - `system`: the worker
 */
type Who = 'owner' | 'approver' | 'admin' | 'system';

interface Rule {
  from: Status;
  action: Action;
  /** Target status, or `by_intent`: expired if the revoke intent is expiry, otherwise revoked. */
  to: Status | 'by_intent';
  who: readonly Who[];
  /** The person who asked for access may not decide on it, whatever their role. */
  forbidOwner?: boolean;
  /** Set when the request enters `revoking`, so the end status is known later. */
  setsIntent?: RevokeIntent;
}

const APPROVERS: readonly Who[] = ['approver', 'admin'];
/** Ending access on purpose: the owner, an approver or an admin. */
const END_ACCESS: readonly Who[] = ['owner', 'approver', 'admin'];

/**
 * The complete list of allowed transitions. Anything not in this list is
 * rejected. Reading it top to bottom follows a request's life.
 */
export const RULES: readonly Rule[] = [
  // --- Decision ---
  { from: 'pending', action: 'approve', to: 'provisioning', who: APPROVERS, forbidOwner: true },
  { from: 'pending', action: 'reject', to: 'rejected', who: APPROVERS, forbidOwner: true },
  { from: 'pending', action: 'cancel', to: 'cancelled', who: ['owner'] },
  { from: 'pending', action: 'owner_disabled', to: 'cancelled', who: ['system'] },

  // --- Granting (done by the worker) ---
  { from: 'provisioning', action: 'grant_succeeded', to: 'active', who: ['system'] },
  { from: 'provisioning', action: 'invitation_sent', to: 'awaiting_acceptance', who: ['system'] },
  { from: 'provisioning', action: 'grant_failed', to: 'grant_failed', who: ['system'] },
  { from: 'awaiting_acceptance', action: 'invitation_accepted', to: 'active', who: ['system'] },
  { from: 'awaiting_acceptance', action: 'invitation_lapsed', to: 'grant_failed', who: ['system'] },
  { from: 'grant_failed', action: 'retry', to: 'provisioning', who: APPROVERS },
  // Setting up failed and what may have been created could not be removed: keep retrying the removal.
  { from: 'provisioning', action: 'grant_abandoned', to: 'revoking', who: ['system'], setsIntent: 'revoke' },
  { from: 'awaiting_acceptance', action: 'grant_abandoned', to: 'revoking', who: ['system'], setsIntent: 'revoke' },

  // --- Ending access: every path goes through `revoking`, never straight to a final status ---
  { from: 'active', action: 'expire', to: 'revoking', who: ['system'], setsIntent: 'expiry' },
  { from: 'active', action: 'revoke', to: 'revoking', who: END_ACCESS, setsIntent: 'revoke' },
  { from: 'provisioning', action: 'revoke', to: 'revoking', who: END_ACCESS, setsIntent: 'revoke' },
  { from: 'awaiting_acceptance', action: 'revoke', to: 'revoking', who: END_ACCESS, setsIntent: 'revoke' },
  // Closing a failed grant: the grant may have worked anyway, so it still passes through revoking.
  { from: 'grant_failed', action: 'revoke', to: 'revoking', who: END_ACCESS, setsIntent: 'revoke' },

  // --- The user who owns the request was disabled ---
  { from: 'provisioning', action: 'owner_disabled', to: 'revoking', who: ['system'], setsIntent: 'revoke' },
  { from: 'awaiting_acceptance', action: 'owner_disabled', to: 'revoking', who: ['system'], setsIntent: 'revoke' },
  { from: 'active', action: 'owner_disabled', to: 'revoking', who: ['system'], setsIntent: 'revoke' },
  { from: 'grant_failed', action: 'owner_disabled', to: 'revoking', who: ['system'], setsIntent: 'revoke' },
  { from: 'revocation_failed', action: 'owner_disabled', to: 'revoking', who: ['system'], setsIntent: 'revoke' },

  // --- Revoking (done by the worker) ---
  { from: 'revoking', action: 'revoke_completed', to: 'by_intent', who: ['system'] },
  { from: 'revoking', action: 'revoke_failed', to: 'revocation_failed', who: ['system'] },
  // Retried automatically with backoff (system) or by hand (approver/admin). Never gives up.
  { from: 'revocation_failed', action: 'retry', to: 'revoking', who: ['system', 'approver', 'admin'] },
];

export interface TransitionInput {
  from: Status;
  action: Action;
  actor: Actor;
  /** True when the actor is the user who made the request. */
  isOwner?: boolean;
  /** The request's stored intent. Required for `revoke_completed`. */
  revokeIntent?: RevokeIntent | undefined;
}

export type TransitionFailure =
  | 'invalid_transition' // no such edge from this status
  | 'forbidden' // the edge exists, but not for this actor
  | 'self_approval' // the actor made the request and may not decide on it
  | 'missing_revoke_intent'; // revoke_completed without a stored intent

export type TransitionResult =
  | {
      ok: true;
      from: Status;
      action: Action;
      to: Status;
      /** What to store in `isOpen`. False only for terminal statuses. */
      isOpen: boolean;
      /** Intent to store (set on entering `revoking`, carried through on completion). */
      revokeIntent?: RevokeIntent;
    }
  | { ok: false; reason: TransitionFailure; message: string };

// Lookup by "status:action". Built once; the tests also check there are no duplicates.
const RULE_INDEX: ReadonlyMap<string, Rule> = new Map(
  RULES.map((rule) => [`${rule.from}:${rule.action}`, rule]),
);

function fail(reason: TransitionFailure, message: string): TransitionResult {
  return { ok: false, reason, message };
}

/** Is this actor permitted by the rule's `who` list? */
function isPermitted(rule: Rule, actor: Actor, isOwner: boolean): boolean {
  if (actor.kind === 'system') return rule.who.includes('system');
  if (isOwner && rule.who.includes('owner')) return true;
  return rule.who.includes(actor.role as Who);
}

export function resolveTransition(input: TransitionInput): TransitionResult {
  const { from, action, actor, revokeIntent } = input;
  const isOwner = input.isOwner ?? false;

  const rule = RULE_INDEX.get(`${from}:${action}`);
  if (!rule) {
    return fail('invalid_transition', `Cannot ${action} a request that is ${from}`);
  }

  // Checked before the general permission test so the owner gets the clearer reason.
  if (rule.forbidOwner && actor.kind === 'user' && isOwner) {
    return fail('self_approval', `You cannot ${action} your own request`);
  }

  if (!isPermitted(rule, actor, isOwner)) {
    return fail('forbidden', `Not allowed to ${action} a request that is ${from}`);
  }

  let to: Status;
  let intent: RevokeIntent | undefined = rule.setsIntent;
  if (rule.to === 'by_intent') {
    if (!revokeIntent) {
      return fail('missing_revoke_intent', 'A revoking request has no revoke intent');
    }
    to = revokeIntent === 'expiry' ? 'expired' : 'revoked';
    intent = revokeIntent;
  } else {
    to = rule.to;
  }

  return {
    ok: true,
    from,
    action,
    to,
    isOpen: isOpenStatus(to),
    ...(intent ? { revokeIntent: intent } : {}),
  };
}

/** Actions that have an edge out of this status, regardless of who may do them. */
export function actionsFrom(status: Status): Action[] {
  return RULES.filter((rule) => rule.from === status).map((rule) => rule.action);
}
