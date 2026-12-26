import { useState, type ReactNode } from 'react';
import { api, ApiError } from '../api/client';
import type { RequestDetail } from '../api/types';
import { friendlyError } from '../lib/errors';
import { Button } from './Button';
import { TextArea } from './Field';
import { Banner } from './States';
import styles from './DecisionForm.module.css';

interface Props {
  requestId: string;
  /** The server's answer: the request after it was approved or rejected. */
  onDecided: (request: RequestDetail, decision: 'approve' | 'reject') => void;
  /** Someone else decided first; the page should look again. */
  onStale: () => void;
  /** A smaller version for lists. */
  compact?: boolean;
  /** Extra buttons placed beside Approve and Reject. */
  extra?: ReactNode;
}

/** Approve or reject one request. Rejecting needs a note so the requester knows why. */
export function DecisionForm({ requestId, onDecided, onStale, compact = false, extra }: Props) {
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState<'approve' | 'reject'>();
  const [error, setError] = useState<string>();

  async function decide(decision: 'approve' | 'reject') {
    setBusy(decision);
    setError(undefined);
    try {
      const body = decision === 'reject' ? { note: note.trim() } : note.trim() ? { note: note.trim() } : {};
      const res = await api<{ request: RequestDetail }>(`/requests/${requestId}/${decision}`, { method: 'POST', body });
      onDecided(res.request, decision);
    } catch (err) {
      setError(friendlyError(err));
      if (err instanceof ApiError && (err.code === 'state_changed' || err.code === 'not_found')) onStale();
    } finally {
      setBusy(undefined);
    }
  }

  return (
    <div className={styles.form}>
      {error ? <Banner tone="danger">{error}</Banner> : null}
      <TextArea
        label="Note for the requester"
        hint="Optional if you approve. Needed if you reject, so they know why."
        value={note}
        rows={compact ? 2 : 3}
        maxLength={1000}
        onChange={(e) => setNote(e.target.value)}
      />
      <div className={styles.row}>
        <Button variant="primary" busy={busy === 'approve'} disabled={busy === 'reject'} onClick={() => void decide('approve')}>
          Approve
        </Button>
        <Button variant="danger" busy={busy === 'reject'} disabled={!note.trim() || busy === 'approve'} onClick={() => void decide('reject')}>
          Reject
        </Button>
        {extra}
      </div>
      {!note.trim() ? <p className={styles.hint}>To reject, write a note first.</p> : null}
    </div>
  );
}
