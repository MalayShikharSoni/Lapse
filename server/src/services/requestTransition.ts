import { HttpError } from '../middleware/errorHandler';
import { AccessRequest, runAsTransition } from '../models';
import { isTerminal } from '../domain/statuses';
import { resolveTransition, type Action, type Actor } from '../domain/transitions';

const RESERVED_FIELDS = ['status', 'isOpen', 'events', 'revokeIntent', 'endedAt'];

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
  /** Name for the history event when it should differ from the action (e.g. "revoke_skipped"). */
  eventAction?: string;
  /**
   * Set to false to change the status without adding a history event. Used only for
   * the repeating retry cycle of a failing revocation, so the history stays bounded.
   */
  recordEvent?: boolean;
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

  // `set` is for extra fields only. It must not be able to override what the state machine decided.
  const reserved = Object.keys(input.set ?? {}).filter((key) => RESERVED_FIELDS.includes(key.split('.')[0] ?? ''));
  if (reserved.length > 0) {
    throw new Error(`transitionRequest: "set" may not contain ${reserved.join(', ')}`);
  }

  const now = new Date();
  const $set: Record<string, unknown> = {
    ...(input.set ?? {}),
    status: result.to,
    isOpen: result.isOpen,
    ...(result.revokeIntent ? { revokeIntent: result.revokeIntent } : {}),
    ...(isTerminal(result.to) ? { endedAt: now } : {}),
  };

  // The filter on the status we read is what makes concurrent changes safe: of two
  // people approving at once, exactly one update matches; the other gets null.
  const updated = await runAsTransition(() =>
    AccessRequest.findOneAndUpdate(
      { _id: current._id, status: current.status },
      {
        $set,
        ...(input.recordEvent === false
          ? {}
          : {
              $push: {
                events: {
                  at: now,
                  actor:
                    input.actor.kind === 'system'
                      ? { kind: 'system' }
                      : { kind: 'user', userId: input.actorUserId },
                  action: input.eventAction ?? input.action,
                  fromStatus: current.status,
                  toStatus: result.to,
                  meta: input.meta ?? {},
                },
              },
            }),
      },
      { new: true },
    ),
  );
  if (!updated) {
    throw new HttpError(409, 'state_changed', 'The request changed while you were working on it');
  }
  return updated;
}
