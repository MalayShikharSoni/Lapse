import type { FilterQuery, Types } from 'mongoose';
import { AccessRequest } from '../models';
import type { AccessRequestAttrs } from '../models/AccessRequest';
import type { Status } from '../domain/statuses';

/**
 * The worker's own bookkeeping on a request: leases and the grant-attempt marker.
 * None of this changes a request's status. The model refuses any write here that
 * touches `status` or `isOpen`; status changes go through transitionRequest only.
 */

/** A request nobody is currently working on: no lease, or a lease that has run out. */
export function leaseFree(now: Date): FilterQuery<AccessRequestAttrs> {
  return { $or: [{ lockedUntil: null }, { lockedUntil: { $lte: now } }] };
}

/**
 * Takes ownership of a request for `leaseMs`, but only if it is still in the status
 * we expect and nobody else holds it. Returns null if someone else got there first.
 * If the worker then crashes, the lease simply runs out and another worker takes over.
 */
export async function claimRequest(id: string | Types.ObjectId, expected: Status, now: Date, leaseMs: number) {
  return AccessRequest.findOneAndUpdate(
    { _id: id, status: expected, ...leaseFree(now) },
    { $set: { lockedUntil: new Date(now.getTime() + leaseMs) } },
    { new: true },
  );
}

export async function releaseLease(id: string | Types.ObjectId): Promise<void> {
  await AccessRequest.updateOne({ _id: id }, { $set: { lockedUntil: null } });
}

/**
 * Written BEFORE the provider is asked to grant. From this moment Lapse may have created
 * access, so everything after (recovery, closing, revoking) must treat it that way.
 * `$min` keeps the earliest time if it was already set by a previous attempt.
 *
 * Returns false if the request is no longer provisioning (revoked, or its owner disabled).
 * The caller must then NOT grant: nothing would record that access was created.
 */
export async function recordGrantAttempt(
  id: string | Types.ObjectId,
  now: Date,
  githubAccountId?: number,
): Promise<boolean> {
  const result = await AccessRequest.updateOne(
    { _id: id, status: 'provisioning' },
    {
      $min: { grantAttemptedAt: now },
      $inc: { 'attempts.grant': 1 },
      ...(githubAccountId ? { $set: { githubAccountId } } : {}),
    },
  );
  return result.matchedCount === 1;
}

/** Pushes the next look at an awaiting_acceptance request into the future. */
export async function scheduleNextAttempt(id: string | Types.ObjectId, at: Date): Promise<void> {
  await AccessRequest.updateOne({ _id: id }, { $set: { nextAttemptAt: at, lockedUntil: null } });
}
