import type { RequestSummary } from '../api/types';

export interface Queue {
  /** Failed removals first (someone may still have access), then failed set-ups. */
  attention: RequestSummary[];
  /** Waiting for a decision from somebody other than the viewer, oldest first. */
  toDecide: RequestSummary[];
  /** The viewer's own pending requests: someone else has to decide those. */
  ownPending: RequestSummary[];
  /** Access that is on or being set up, soonest to end first. */
  inProgress: RequestSummary[];
}

const byOldest = (a: RequestSummary, b: RequestSummary) => a.createdAt.localeCompare(b.createdAt);

/** Sorts everything an approver might need to look at into the order they should look at it. */
export function buildQueue(requests: RequestSummary[], me: { id: string }): Queue {
  const unique = [...new Map(requests.map((r) => [r.id, r])).values()];
  const rank = (r: RequestSummary) => (r.status === 'revocation_failed' ? (r.needsAttention ? 0 : 1) : 2);

  return {
    attention: unique
      .filter((r) => r.status === 'revocation_failed' || r.status === 'grant_failed')
      .sort((a, b) => rank(a) - rank(b) || byOldest(a, b)),
    toDecide: unique.filter((r) => r.status === 'pending' && r.requester?.id !== me.id).sort(byOldest),
    ownPending: unique.filter((r) => r.status === 'pending' && r.requester?.id === me.id).sort(byOldest),
    inProgress: unique
      .filter((r) => r.status === 'active' || r.status === 'awaiting_acceptance' || r.status === 'provisioning')
      .sort((a, b) => (a.expiresAt ?? '9999').localeCompare(b.expiresAt ?? '9999') || byOldest(a, b)),
  };
}

export function queueSize(queue: Queue): number {
  return queue.attention.length + queue.toDecide.length;
}
