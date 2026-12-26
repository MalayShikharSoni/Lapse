import type { HistoryEvent, RequestSummary, Status } from '../api/types';

/** How a status looks. One accent colour for the interface; these carry meaning, so they are the only others. */
export type Tone = 'neutral' | 'success' | 'warning' | 'danger' | 'working';

export const STATUS_LABEL: Record<Status, { label: string; tone: Tone }> = {
  pending: { label: 'Waiting for approval', tone: 'warning' },
  rejected: { label: 'Rejected', tone: 'neutral' },
  cancelled: { label: 'Cancelled', tone: 'neutral' },
  provisioning: { label: 'Setting up', tone: 'working' },
  awaiting_acceptance: { label: 'Accept your invitation', tone: 'warning' },
  grant_failed: { label: 'Could not set up', tone: 'danger' },
  active: { label: 'Active', tone: 'success' },
  revoking: { label: 'Ending', tone: 'working' },
  revocation_failed: { label: 'Could not remove', tone: 'danger' },
  expired: { label: 'Expired', tone: 'neutral' },
  revoked: { label: 'Ended', tone: 'neutral' },
};

/** The state of a request for people who are still waiting on something, and so should keep checking. */
export function isSettled(request: Pick<RequestSummary, 'status' | 'isOpen'>): boolean {
  return !request.isOpen;
}

/** A sentence a normal person understands, written for whoever is looking. */
export function explainStatus(request: RequestSummary, viewer: 'owner' | 'staff', events: HistoryEvent[] = [], now?: number): string {
  const you = viewer === 'owner';
  const github = request.resourceSnapshot.provider === 'github';
  switch (request.status) {
    case 'pending':
      return you ? 'An approver has not looked at this yet. You will see it change here as soon as they do.' : 'Waiting for an approver to decide.';
    case 'rejected':
      return you ? 'An approver said no. Their note is in the history below.' : 'This request was rejected.';
    case 'cancelled':
      return you ? 'This request was cancelled, so nothing was set up.' : 'This request was cancelled before it was decided.';
    case 'provisioning':
      return you ? 'Approved. Lapse is setting up your access now. This usually takes a few seconds.' : 'Approved. Lapse is setting up the access.';
    case 'awaiting_acceptance':
      return you
        ? 'Check your GitHub notifications or email and accept the invitation. Your time only starts when you accept.'
        : 'An invitation was sent. The time only starts when the requester accepts it.';
    case 'grant_failed':
      return you
        ? 'This was approved, but the access could not be set up. An approver can try again, or close the request.'
        : 'Setting up the access failed. Retry it, or close the request.';
    case 'active':
      // The page can be behind the clock, for example while the server is unreachable.
      if (now !== undefined && request.expiresAt && new Date(request.expiresAt).getTime() <= now) {
        return `${you ? 'Your' : 'The'} time is up. Lapse still has to remove the access, and does so automatically.`;
      }
      return you
        ? github
          ? 'You have access. It will be removed automatically when the time runs out.'
          : 'Your access is on. It will be removed automatically when the time runs out.'
        : 'Access is on and will be removed automatically at the end.';
    case 'revoking':
      return 'The access is being removed right now.';
    case 'revocation_failed':
      return you
        ? 'Lapse could not remove the access yet. It keeps trying by itself, and approvers can see it. You do not need to do anything.'
        : 'Removing the access is failing. Lapse keeps retrying automatically, and you can retry right now.';
    case 'expired':
      return you ? 'The time ran out and the access was removed.' : 'The time ran out and the access was removed automatically.';
    case 'revoked':
      // Never say access was removed when Lapse did not remove any.
      if (events.some((event) => event.action === 'revoke_skipped')) {
        return 'This request was closed. Lapse never turned access on, so it removed nothing. Any access that was already there is still there.';
      }
      if (!request.activatedAt) return 'This request was closed before access was turned on. Anything already set up was removed.';
      return 'The access was ended early and has been removed.';
  }
}

/** The reasons Lapse records itself, in words for people. A reason someone typed is shown as they wrote it. */
const SYSTEM_END_REASONS = new Map([
  ['access expired', 'The time ran out'],
  ['cancelled by requester', 'The requester cancelled it'],
  ['user disabled', 'The account was disabled'],
  ['access could not be set up', 'The access could not be set up'],
]);

export function describeEndReason(reason: string): string {
  return SYSTEM_END_REASONS.get(reason) ?? reason;
}

/** How often to look again while a person watches this request. null: it is finished, stop. */
export function pollDelayMs(request: Pick<RequestSummary, 'status' | 'isOpen' | 'expiresAt'>, serverNow: number): number | null {
  if (!request.isOpen) return null;
  switch (request.status) {
    case 'provisioning':
    case 'revoking':
      return 2000;
    case 'active': {
      const msLeft = request.expiresAt ? new Date(request.expiresAt).getTime() - serverNow : Infinity;
      return msLeft < 20_000 ? 2000 : 10_000;
    }
    case 'revocation_failed':
    case 'awaiting_acceptance':
      return 8000;
    default:
      return 10_000;
  }
}
