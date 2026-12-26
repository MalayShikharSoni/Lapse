import { HttpError } from '../middleware/errorHandler';
import { AccessRequest } from '../models';
import { isTerminal } from '../domain/statuses';
import { resolveTransition, type Action, type Actor } from '../domain/transitions';

export interface TransitionRequestInput {
  requestId: string;
  action: Action;
  actor: Actor;
  /** Id of the acting user, recorded in the event and on the request. Omit for the system. */
  actorUserId?: string;
  isOwner?: boolean;
  /** Extra fields to set in the same update (decision note, endReason, ...). */
  set?: Record<string, unknown>;
  /** Free-form detail stored on the history event. */
  meta?: Record<string, unknown>;
}

/**
 * Moves a request from one status to the next.
 *
 * 1. `resolveTransition` (pure) decides whether the move is allowed.
 * 2. One `findOneAndUpdate`, filtered on the status we just read, changes the
 *    status, `isOpen` and the history together. If someone else moved the
 *    request first, nothing is written and `state_changed` (409) is thrown.
 */
export async function transitionRequest(input: TransitionRequestInput) {
  const current = await AccessRequest.findById(input.requestId);
  if (!current) throw new HttpError(404, 'not_found', 'Request not found');

  const result = resolveTransition({
    from: current.status,
    action: input.action,
    actor: input.actor,
    isOwner: input.isOwner ?? false,
    revokeIntent: current.revokeIntent ?? undefined,
  });
  if (!result.ok) {
    const status = result.reason === 'forbidden' || result.reason === 'self_approval' ? 403 : 409;
    throw new HttpError(status, result.reason, result.message);
  }

  const now = new Date();
  const $set: Record<string, unknown> = {
    status: result.to,
    isOpen: result.isOpen,
    ...(result.revokeIntent ? { revokeIntent: result.revokeIntent } : {}),
    ...(isTerminal(result.to) ? { endedAt: now } : {}),
    ...(input.set ?? {}),
  };

  const updated = await AccessRequest.findOneAndUpdate(
    { _id: current._id, status: current.status },
    {
      $set,
      $push: {
        events: {
          at: now,
          actor:
            input.actor.kind === 'system'
              ? { kind: 'system' }
              : { kind: 'user', userId: input.actorUserId },
          action: input.action,
          fromStatus: current.status,
          toStatus: result.to,
          meta: input.meta ?? {},
        },
      },
    },
    { new: true },
  );
  if (!updated) {
    throw new HttpError(409, 'state_changed', 'The request changed while you were working on it');
  }
  return updated;
}
