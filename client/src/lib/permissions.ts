import type { RequestSummary, Role, User } from '../api/types';

/**
 * Which buttons to show. This mirrors the rules the server enforces (the server has the last word);
 * the point is that nobody is shown a button that would only ever answer "you cannot do that".
 */
export interface Actions {
  /** The requester withdraws a request nobody has decided yet. */
  cancel: boolean;
  /** An approver or admin decides someone else's pending request. */
  decide: boolean;
  /** Ends access that exists or is being set up: the owner (early), or an approver or admin. */
  end: boolean;
  /** An approver or admin tries a failed step again. */
  retry: boolean;
}

const NONE: Actions = { cancel: false, decide: false, end: false, retry: false };

export function isStaff(role: Role): boolean {
  return role === 'approver' || role === 'admin';
}

export function isOwner(user: Pick<User, 'id'>, request: Pick<RequestSummary, 'requester'>): boolean {
  return request.requester?.id === user.id;
}

export function availableActions(user: Pick<User, 'id' | 'role'>, request: RequestSummary): Actions {
  const owner = isOwner(user, request);
  const staff = isStaff(user.role);
  const { status } = request;
  return {
    cancel: owner && status === 'pending',
    // Nobody decides their own request, an admin included.
    decide: staff && !owner && status === 'pending',
    end:
      (owner || staff) &&
      (status === 'active' || status === 'provisioning' || status === 'awaiting_acceptance' || status === 'grant_failed'),
    retry: staff && (status === 'grant_failed' || status === 'revocation_failed'),
  };
}

export function hasAnyAction(actions: Actions): boolean {
  return actions.cancel || actions.decide || actions.end || actions.retry;
}

export { NONE as NO_ACTIONS };
