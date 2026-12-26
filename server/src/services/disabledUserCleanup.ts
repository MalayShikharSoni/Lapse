import type { Types } from 'mongoose';
import { HttpError } from '../middleware/errorHandler';
import { AccessRequest, User } from '../models';
import { transitionRequest } from './requestTransition';

const REASON = 'user disabled';
const MAX_ATTEMPTS = 5;

/**
 * Applies "owner disabled" to every open request of the user:
 * - pending requests become cancelled
 * - provisioning, awaiting_acceptance, active, grant_failed and revocation_failed
 *   go to revoking (the worker then ends them; it only calls the provider if
 *   Lapse ever tried to grant, see the worker step)
 * Requests already revoking are left alone: they are on their way out.
 *
 * Safe to run any number of times and to run concurrently with the worker.
 * Returns how many requests it moved.
 */
export async function cleanupDisabledUserRequests(userId: string | Types.ObjectId): Promise<number> {
  const open = await AccessRequest.find(
    { requester: userId, isOpen: true, status: { $ne: 'revoking' } },
    { _id: 1 },
  );
  let moved = 0;
  for (const { id } of open) {
    if (await moveOne(id as string)) moved += 1;
  }
  return moved;
}

async function moveOne(requestId: string): Promise<boolean> {
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
    try {
      await transitionRequest({
        requestId,
        action: 'owner_disabled',
        actor: { kind: 'system' },
        set: { endedBy: { kind: 'system' }, endReason: REASON },
        meta: { reason: REASON },
      });
      return true;
    } catch (err) {
      if (!(err instanceof HttpError)) throw err;
      // Someone else moved it first: look again and retry.
      if (err.code === 'state_changed') continue;
      // It is already on its way out (e.g. revoking) or gone: nothing to do.
      if (err.code === 'invalid_transition' || err.code === 'not_found') return false;
      throw err;
    }
  }
  return false;
}

/**
 * Finds open requests that belong to disabled users and finishes the cleanup.
 * The disable endpoint sets the flag first and cleans up second, so a crash in
 * between leaves work behind; the worker calls this every tick to pick it up.
 */
export async function sweepDisabledUsers(): Promise<number> {
  const requesterIds = await AccessRequest.distinct('requester', {
    isOpen: true,
    status: { $ne: 'revoking' },
  });
  if (requesterIds.length === 0) return 0;
  const disabled = await User.find({ _id: { $in: requesterIds }, isDisabled: true }, { _id: 1 });
  let moved = 0;
  for (const user of disabled) {
    moved += await cleanupDisabledUserRequests(user._id);
  }
  return moved;
}
