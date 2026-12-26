import type { HistoryEvent } from '../api/types';
import { formatMinutes } from './errors';
import type { Tone } from './status';

export interface HistoryViewer {
  id: string;
  isStaff: boolean;
}

export interface HistoryLine {
  title: string;
  /** Who did it: "You", a name, or "Lapse (automatic)". */
  by: string;
  /** Extra words: a note, a reason, how many tries. */
  detail?: string | undefined;
  tone: Tone;
}

function actorLabel(event: HistoryEvent, viewer: HistoryViewer): string {
  if (event.actor.kind === 'system') return 'Lapse (automatic)';
  if (event.actor.userId === viewer.id) return 'You';
  return event.actor.name ?? 'Someone';
}

const text = (value: unknown): string | undefined => (typeof value === 'string' && value.trim() ? value.trim() : undefined);

/** One plain sentence per thing that happened. Unknown actions still read sensibly. */
export function describeEvent(event: HistoryEvent, viewer: HistoryViewer): HistoryLine {
  const by = actorLabel(event, viewer);
  const meta = event.meta ?? {};
  const note = text(meta.note);
  const reason = text(meta.reason);

  switch (event.action) {
    case 'create':
      return { title: 'Request sent', by, tone: 'neutral' };
    case 'approve':
      return { title: 'Approved', by, detail: note, tone: 'success' };
    case 'reject':
      return { title: 'Rejected', by, detail: note, tone: 'neutral' };
    case 'cancel':
      return { title: 'Cancelled', by, tone: 'neutral' };
    case 'grant_succeeded': {
      const minutes = typeof meta.expiresInMinutes === 'number' ? meta.expiresInMinutes : undefined;
      return { title: 'Access turned on', by, detail: minutes ? `It lasts ${formatMinutes(minutes)}.` : undefined, tone: 'success' };
    }
    case 'invitation_sent':
      return { title: 'GitHub invitation sent', by, detail: 'The time starts when the invitation is accepted.', tone: 'warning' };
    case 'invitation_accepted':
      return { title: 'Invitation accepted, access turned on', by, tone: 'success' };
    case 'invitation_lapsed':
      return { title: 'The invitation was not accepted in time', by, tone: 'danger' };
    case 'grant_failed':
      return {
        title: meta.kind === 'pre_existing_access' ? 'Access already existed, so Lapse left it alone' : 'Could not turn access on',
        by,
        // The server only sends this to approvers and admins.
        detail: viewer.isStaff ? reason : undefined,
        tone: 'danger',
      };
    case 'grant_abandoned':
      return {
        title: 'Could not turn access on. Removing anything left behind.',
        by,
        detail: viewer.isStaff ? reason : undefined,
        tone: 'danger',
      };
    case 'retry':
      return { title: 'Tried again', by, tone: 'neutral' };
    case 'expire':
      return { title: 'Time ran out, removing access', by, tone: 'neutral' };
    case 'revoke':
      return { title: event.fromStatus === 'active' ? 'Access ended early' : 'Request closed', by, detail: reason, tone: 'neutral' };
    case 'owner_disabled':
      return { title: 'The account was turned off, removing access', by, tone: 'neutral' };
    case 'revoke_completed':
      return { title: 'Access removed', by, tone: 'neutral' };
    case 'revoke_skipped':
      return {
        title: 'Closed without removing anything',
        by,
        detail: 'Lapse never turned access on here, so any access that exists was already there and was left alone.',
        tone: 'neutral',
      };
    case 'revoke_failed': {
      const attempts = typeof meta.attempts === 'number' ? meta.attempts : undefined;
      return {
        title: 'Could not remove access yet. Lapse keeps trying.',
        by,
        detail: viewer.isStaff
          ? [attempts ? `Attempt ${attempts}.` : undefined, text(meta.error)].filter(Boolean).join(' ') || undefined
          : undefined,
        tone: 'danger',
      };
    }
    default:
      return { title: event.action.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase()), by, tone: 'neutral' };
  }
}
