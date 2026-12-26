import type { HydratedDocument } from 'mongoose';
import { HttpError } from '../middleware/errorHandler';
import { AccessRequest } from '../models';
import type { AccessRequestAttrs } from '../models/AccessRequest';
import type { AccessState, GrantProvider, ProviderName } from '../providers/GrantProvider';
import { targetFromRequest } from '../providers/GrantProvider';
import { sweepDisabledUsers } from '../services/disabledUserCleanup';
import {
  claimRequest,
  leaseFree,
  recordGrantAttempt,
  releaseLease,
  scheduleNextAttempt,
} from '../services/requestBookkeeping';
import { transitionRequest, type TransitionRequestInput } from '../services/requestTransition';
import { revokeBackoffMs, type WorkerConfig } from './config';

type RequestDoc = HydratedDocument<AccessRequestAttrs>;

/**
 * Thrown by a test hook to stand in for the whole process dying at that exact point.
 * The processor never catches it: it propagates out of the tick leaving the request
 * exactly as a real crash would, with its lease still held.
 */
export class CrashSignal extends Error {
  constructor(public readonly point: string) {
    super(`Simulated crash at ${point}`);
    this.name = 'CrashSignal';
  }
}

export type Checkpoint =
  | 'before_check'
  | 'after_check'
  | 'after_attempt_saved'
  | 'after_provider_grant'
  | 'before_provider_revoke'
  | 'after_provider_revoke';

export interface WorkerDeps {
  config: WorkerConfig;
  getProvider: (name: ProviderName) => GrantProvider;
  now?: () => Date;
  random?: () => number;
  /** Called at each point where a crash would be interesting. Does nothing in production. */
  checkpoint?: (point: Checkpoint, requestId: string) => void | Promise<void>;
  log?: Pick<Console, 'info' | 'warn' | 'error'>;
}

export interface TickSummary {
  sweptDisabledUsers: number;
  expired: number;
  granted: number;
  invited: number;
  grantFailed: number;
  revoked: number;
  revokeFailed: number;
  retried: number;
  invitationsAccepted: number;
  invitationsLapsed: number;
}

const NEVER_GRANTED_NOTE = 'Lapse never granted anything; existing access left untouched';

class ProviderTimeoutError extends Error {
  constructor(what: string, ms: number) {
    super(`${what} timed out after ${ms} ms`);
    this.name = 'ProviderTimeoutError';
  }
}

function withTimeout<T>(work: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new ProviderTimeoutError(what, ms)), ms);
  });
  return Promise.race([work, timeout]).finally(() => clearTimeout(timer));
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * The background work: grants approved requests, ends expired ones, retries failed
 * revocations. MongoDB is the only source of truth; nothing is kept in memory between
 * ticks, so a restart (or a crash) loses nothing: the next tick finds the work by
 * querying the database.
 */
export function createProcessor(deps: WorkerDeps) {
  const { config } = deps;
  const now = deps.now ?? (() => new Date());
  const random = deps.random ?? Math.random;
  const log = deps.log ?? console;
  const checkpoint = async (point: Checkpoint, id: string) => {
    await deps.checkpoint?.(point, id);
  };

  let summary: TickSummary = emptySummary();

  function emptySummary(): TickSummary {
    return {
      sweptDisabledUsers: 0,
      expired: 0,
      granted: 0,
      invited: 0,
      grantFailed: 0,
      revoked: 0,
      revokeFailed: 0,
      retried: 0,
      invitationsAccepted: 0,
      invitationsLapsed: 0,
    };
  }

  /**
   * Applies a transition the worker decided on. If the request was changed by someone
   * else in the meantime (a user revoked it, say), the move is dropped, the lease is
   * released so the right duty can take over, and null is returned.
   */
  async function move(id: string, input: Omit<TransitionRequestInput, 'requestId' | 'actor'>) {
    try {
      return await transitionRequest({ ...input, requestId: id, actor: { kind: 'system' } });
    } catch (err) {
      if (err instanceof HttpError && ['state_changed', 'invalid_transition', 'not_found'].includes(err.code)) {
        await releaseLease(id);
        return null;
      }
      throw err;
    }
  }

  const clearLease = { lockedUntil: null } as const;

  // ---------------------------------------------------------------- expiry

  async function expireDue(): Promise<void> {
    const due = await AccessRequest.find({ status: 'active', expiresAt: { $lte: now() } }, { _id: 1 })
      .sort({ expiresAt: 1 })
      .limit(config.batchSize);
    for (const { id } of due) {
      const moved = await move(id as string, {
        action: 'expire',
        set: { endedBy: { kind: 'system' }, endReason: 'access expired', nextAttemptAt: now() },
        meta: { reason: 'expired' },
      });
      if (moved) summary.expired += 1;
    }
  }

  // ---------------------------------------------------------------- granting

  async function grantDue(): Promise<void> {
    const due = await AccessRequest.find({ status: 'provisioning', ...leaseFree(now()) }, { _id: 1 })
      .sort({ createdAt: 1 })
      .limit(config.batchSize);
    for (const { id } of due) {
      const claimed = await claimRequest(id as string, 'provisioning', now(), config.leaseMs);
      if (!claimed) continue;
      try {
        await runGrant(claimed);
      } catch (err) {
        if (err instanceof CrashSignal) throw err;
        log.error(`Granting request ${id} failed unexpectedly; it will be retried when its lease runs out:`, err);
      }
    }
  }

  /**
   * The crash-safe grant sequence.
   *
   * 1. Ask the provider what exists now.
   * 2. grantAttemptedAt NOT set: if access already exists it is not ours, so give up
   *    (grant_failed) and never touch it. Otherwise save grantAttemptedAt, THEN grant.
   * 3. grantAttemptedAt set (a retry after a crash or an error): existing access is
   *    ours, so finish without granting again; if nothing exists, grant again.
   * A crash at any point leaves the lease to expire, and the next run converges.
   */
  async function runGrant(request: RequestDoc): Promise<void> {
    const id = request.id as string;
    const target = targetFromRequest(request);
    const provider = deps.getProvider(target.provider);
    let outcome: Exclude<AccessState, { state: 'none' }>;

    try {
      await checkpoint('before_check', id);
      const existing = await withTimeout(provider.check(target), config.providerTimeoutMs, 'check');
      await checkpoint('after_check', id);

      if (!request.grantAttemptedAt && existing.state !== 'none') {
        await giveUp(id, 'The target already had access that Lapse did not grant', 'pre_existing_access');
        return;
      }
      if (request.grantAttemptedAt && existing.state !== 'none') {
        outcome = existing; // a previous attempt got through: it is ours
      } else {
        const prepared = provider.preflight
          ? await withTimeout(provider.preflight(target), config.providerTimeoutMs, 'preflight')
          : undefined;
        if (prepared?.accountId) target.githubAccountId = prepared.accountId;
        // Revoked, or the owner disabled, while we were talking to the provider: grant nothing.
        if (!(await recordGrantAttempt(id, now(), target.githubAccountId))) {
          await releaseLease(id);
          return;
        }
        await checkpoint('after_attempt_saved', id);
        outcome = await withTimeout(provider.grant(target), config.providerTimeoutMs, 'grant');
      }
      await checkpoint('after_provider_grant', id);
    } catch (err) {
      if (err instanceof CrashSignal) throw err;
      await giveUp(id, errorText(err), 'grant_error');
      return;
    }

    const at = now();
    if (outcome.state === 'active') {
      const moved = await move(id, {
        action: 'grant_succeeded',
        set: {
          activatedAt: at,
          expiresAt: new Date(at.getTime() + request.durationMinutes * 60_000),
          providerGrantRef: outcome.ref,
          failureReason: null,
          lastError: null,
          nextAttemptAt: null,
          ...clearLease,
        },
        meta: { expiresInMinutes: request.durationMinutes },
      });
      if (moved) summary.granted += 1;
    } else {
      const moved = await move(id, {
        action: 'invitation_sent',
        set: {
          providerGrantRef: outcome.ref,
          invitedAt: at,
          failureReason: null,
          lastError: null,
          nextAttemptAt: new Date(at.getTime() + config.invitationPollMs),
          ...clearLease,
        },
      });
      if (moved) summary.invited += 1;
    }
  }

  /**
   * Stops trying to set a request up. A request left in grant_failed has no expiry, so it must
   * hold neither access nor a pending invitation: if Lapse may have created either, it is removed
   * first. If removing fails, the request goes to revoking, where removal is retried for ever.
   */
  async function giveUp(
    id: string,
    reason: string,
    kind: 'pre_existing_access' | 'grant_error' | 'invitation_lapsed',
  ): Promise<void> {
    const current = await AccessRequest.findById(id);
    if (!current || (current.status !== 'provisioning' && current.status !== 'awaiting_acceptance')) {
      await releaseLease(id); // someone else moved it: revoking takes over
      return;
    }

    const set = {
      failureReason: reason,
      failureKind: kind === 'grant_error' ? 'provider' : 'lapse',
      lastError: kind === 'grant_error' ? reason : null,
      nextAttemptAt: null,
      ...clearLease,
    };
    const meta = { reason, kind };

    if (current.grantAttemptedAt) {
      const target = targetFromRequest(current);
      try {
        await withTimeout(deps.getProvider(target.provider).revoke(target), config.providerTimeoutMs, 'revoke');
      } catch (err) {
        await move(id, {
          action: 'grant_abandoned',
          set: {
            ...set,
            lastError: errorText(err),
            endedBy: { kind: 'system' },
            endReason: 'access could not be set up',
          },
          meta: { ...meta, error: errorText(err) },
        });
        return;
      }
    }

    const moved = await move(id, {
      action: kind === 'invitation_lapsed' ? 'invitation_lapsed' : 'grant_failed',
      set,
      meta,
    });
    if (!moved) return;
    if (kind === 'invitation_lapsed') summary.invitationsLapsed += 1;
    else summary.grantFailed += 1;
  }

  // ---------------------------------------------------------------- revoking

  async function revokeDue(): Promise<void> {
    // A request that is `revoking` is always ready to be worked on: waiting for a retry
    // happens in `revocation_failed`, which is where nextAttemptAt matters. (A leftover
    // nextAttemptAt from an earlier status, such as an invitation check, must not delay it.)
    const due = await AccessRequest.find({ status: 'revoking', ...leaseFree(now()) }, { _id: 1 })
      .sort({ updatedAt: 1 })
      .limit(config.batchSize);
    for (const { id } of due) {
      const claimed = await claimRequest(id as string, 'revoking', now(), config.leaseMs);
      if (!claimed) continue;
      await guardRow(id as string, () => runRevoke(claimed));
    }
  }

  /** Failed revocations are retried forever: they are only ever waiting for their next time. */
  async function retryFailedRevocations(): Promise<void> {
    const due = await AccessRequest.find(
      {
        status: 'revocation_failed',
        $and: [leaseFree(now()), { $or: [{ nextAttemptAt: null }, { nextAttemptAt: { $lte: now() } }] }],
      },
      { _id: 1 },
    )
      .sort({ nextAttemptAt: 1 })
      .limit(config.batchSize);
    for (const { id } of due) {
      const claimed = await claimRequest(id as string, 'revocation_failed', now(), config.leaseMs);
      if (!claimed) continue;
      await guardRow(id as string, async () => {
        // No history event for the retry itself: a request that keeps failing would
        // otherwise grow its history without limit. (Failures and the outcome are recorded.)
        const retrying = await move(id as string, { action: 'retry', recordEvent: false });
        if (!retrying) return;
        summary.retried += 1;
        await runRevoke(retrying);
      });
    }
  }

  /**
   * Ends access for a request that is `revoking` and leased by us.
   *
   * The provider is called ONLY if grantAttemptedAt is set, meaning Lapse may have created
   * the access. If it is not set, Lapse never tried to grant anything, so whatever access
   * exists was there before Lapse and is none of our business: skip the provider, finish
   * as revoked, and say so in the history.
   */
  async function runRevoke(request: RequestDoc): Promise<void> {
    const id = request.id as string;
    const done = {
      lockedUntil: null,
      needsAttention: false,
      lastError: null,
      nextAttemptAt: null,
    };

    if (!request.grantAttemptedAt) {
      const moved = await move(id, {
        action: 'revoke_completed',
        eventAction: 'revoke_skipped',
        set: done,
        meta: { note: NEVER_GRANTED_NOTE },
      });
      if (moved) summary.revoked += 1;
      return;
    }

    const target = targetFromRequest(request);
    const provider = deps.getProvider(target.provider);
    try {
      await checkpoint('before_provider_revoke', id);
      await withTimeout(provider.revoke(target), config.providerTimeoutMs, 'revoke');
      await checkpoint('after_provider_revoke', id);
    } catch (err) {
      if (err instanceof CrashSignal) throw err;
      await recordRevokeFailure(request, errorText(err));
      return;
    }
    const moved = await move(id, { action: 'revoke_completed', set: done, meta: { provider: target.provider } });
    if (moved) summary.revoked += 1;
  }

  async function recordRevokeFailure(request: RequestDoc, message: string): Promise<void> {
    const attempts = (request.attempts?.revoke ?? 0) + 1;
    const flagsNow = attempts >= config.revokeAttentionAfter;
    const flipsFlag = flagsNow && !request.needsAttention;
    const delay = revokeBackoffMs(config, attempts, random);
    const moved = await move(request.id as string, {
      action: 'revoke_failed',
      set: {
        'attempts.revoke': attempts,
        lastError: message,
        nextAttemptAt: new Date(now().getTime() + delay),
        needsAttention: request.needsAttention || flagsNow,
        ...clearLease,
      },
      // First failure and the moment the flag is raised are worth a history entry; the
      // attempts in between are not (attempts and lastError carry them).
      recordEvent: attempts === 1 || flipsFlag,
      meta: { error: message, attempts, retryInMs: delay, needsAttention: request.needsAttention || flagsNow },
    });
    if (moved) summary.revokeFailed += 1;
    if (flipsFlag) log.warn(`Request ${request.id} needs attention: revoking has failed ${attempts} times (${message})`);
  }

  // ---------------------------------------------------------------- invitations

  async function checkInvitations(): Promise<void> {
    const due = await AccessRequest.find(
      {
        status: 'awaiting_acceptance',
        $and: [leaseFree(now()), { $or: [{ nextAttemptAt: null }, { nextAttemptAt: { $lte: now() } }] }],
      },
      { _id: 1 },
    )
      .sort({ nextAttemptAt: 1 })
      .limit(config.batchSize);
    for (const { id } of due) {
      const claimed = await claimRequest(id as string, 'awaiting_acceptance', now(), config.leaseMs);
      if (!claimed) continue;
      await guardRow(id as string, () => checkOneInvitation(claimed));
    }
  }

  async function checkOneInvitation(request: RequestDoc): Promise<void> {
    const id = request.id as string;
    const target = targetFromRequest(request);
    const provider = deps.getProvider(target.provider);
    const at = now();

    let state: AccessState;
    try {
      state = await withTimeout(provider.check(target), config.providerTimeoutMs, 'check');
    } catch (err) {
      await scheduleNextAttempt(id, new Date(at.getTime() + config.invitationPollMs)); // try again later
      log.warn(`Could not check invitation for request ${id}: ${errorText(err)}`);
      return;
    }

    if (state.state === 'active') {
      const moved = await move(id, {
        action: 'invitation_accepted',
        set: {
          activatedAt: at,
          expiresAt: new Date(at.getTime() + request.durationMinutes * 60_000),
          providerGrantRef: state.ref,
          nextAttemptAt: null,
          ...clearLease,
        },
      });
      if (moved) summary.invitationsAccepted += 1;
      return;
    }

    const invitedAt = request.invitedAt ?? request.updatedAt;
    const withdrawn = state.state === 'none';
    const lapsed = at.getTime() - invitedAt.getTime() >= config.invitationWindowMs;
    if (withdrawn || lapsed) {
      const reason = withdrawn ? 'The invitation no longer exists' : 'The invitation was not accepted in time';
      // Cancels the invitation too, so it cannot be accepted after Lapse has given up on it.
      await giveUp(id, reason, 'invitation_lapsed');
      return;
    }
    await scheduleNextAttempt(id, new Date(at.getTime() + config.invitationPollMs));
  }

  // ---------------------------------------------------------------- the tick

  /** Runs one row's work; an ordinary error is logged and the lease is left to run out. */
  async function guardRow(id: string, work: () => Promise<void>): Promise<void> {
    try {
      await work();
    } catch (err) {
      if (err instanceof CrashSignal) throw err;
      log.error(`Processing request ${id} failed unexpectedly; it will be retried when its lease runs out:`, err);
    }
  }

  /** One duty failing (say, the database blinks) must not stop the others. */
  async function duty(name: string, work: () => Promise<void>): Promise<void> {
    try {
      await work();
    } catch (err) {
      if (err instanceof CrashSignal) throw err;
      log.error(`Worker duty "${name}" failed:`, err);
    }
  }

  async function runTick(): Promise<TickSummary> {
    summary = emptySummary();
    await duty('disabled users', async () => {
      summary.sweptDisabledUsers = await sweepDisabledUsers();
    });
    await duty('expiry', expireDue);
    await duty('granting', grantDue);
    await duty('revoking', revokeDue);
    await duty('revocation retries', retryFailedRevocations);
    await duty('invitations', checkInvitations);
    return summary;
  }

  return { runTick };
}

export type Processor = ReturnType<typeof createProcessor>;
