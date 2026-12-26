import { useState } from 'react';
import { api, ApiError } from '../api/client';
import type { RequestDetail } from '../api/types';
import { friendlyError } from '../lib/errors';
import type { Actions } from '../lib/permissions';
import { Button } from './Button';
import { DecisionForm } from './DecisionForm';
import { TextArea } from './Field';
import { GithubAccess } from './GithubAccess';
import { Banner } from './States';
import styles from './RequestActions.module.css';

interface Props {
  request: RequestDetail;
  actions: Actions;
  isOwner: boolean;
  /** The server's answer to an action: the request as it is now. */
  onChanged: (request: RequestDetail) => void;
  /** Someone else changed the request first; reload it. */
  onStale: () => void;
}

type Open = 'cancel' | 'end' | 'decide' | undefined;

/** Only the buttons this person can use on this request right now. The server still checks every one. */
export function RequestActions({ request, actions, isOwner, onChanged, onStale }: Props) {
  const [open, setOpen] = useState<Open>(undefined);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState<string>();
  const [error, setError] = useState<string>();

  async function run(name: string, path: string, body?: unknown) {
    setBusy(name);
    setError(undefined);
    try {
      const res = await api<{ request: RequestDetail }>(`/requests/${request.id}/${path}`, { method: 'POST', body: body ?? {} });
      setOpen(undefined);
      setText('');
      onChanged(res.request);
    } catch (err) {
      setError(friendlyError(err));
      if (err instanceof ApiError && err.code === 'state_changed') onStale();
    } finally {
      setBusy(undefined);
    }
  }

  function toggle(next: Open) {
    setOpen(open === next ? undefined : next);
    setText('');
    setError(undefined);
  }

  const endLabel = isOwner
    ? request.status === 'active'
      ? 'End my access now'
      : 'Stop this request'
    : request.status === 'grant_failed'
      ? 'Close this request'
      : 'Revoke access';

  return (
    <div className={styles.actions}>
      {error ? <Banner tone="danger">{error}</Banner> : null}

      <div className={styles.row}>
        {actions.decide ? (
          <Button variant="primary" onClick={() => toggle('decide')} aria-expanded={open === 'decide'}>
            Review this request
          </Button>
        ) : null}
        {actions.retry ? (
          <Button
            variant={request.status === 'revocation_failed' ? 'primary' : 'secondary'}
            busy={busy === 'retry'}
            onClick={() => void run('retry', 'retry')}
          >
            {request.status === 'revocation_failed' ? 'Retry removing access now' : 'Try setting up again'}
          </Button>
        ) : null}
        {actions.end ? (
          <Button variant="danger" onClick={() => toggle('end')} aria-expanded={open === 'end'}>
            {endLabel}
          </Button>
        ) : null}
        {actions.cancel ? (
          <Button variant="danger" onClick={() => toggle('cancel')} aria-expanded={open === 'cancel'}>
            Cancel request
          </Button>
        ) : null}
      </div>

      {open === 'cancel' ? (
        <div className={styles.form}>
          <p>Cancel this request? Nothing has been set up yet. You can always make a new request later.</p>
          <div className={styles.row}>
            <Button variant="danger" busy={busy === 'cancel'} onClick={() => void run('cancel', 'cancel')}>
              Yes, cancel it
            </Button>
            <Button onClick={() => toggle('cancel')}>Keep it</Button>
          </div>
        </div>
      ) : null}

      {open === 'end' ? (
        <div className={styles.form}>
          <TextArea
            label={isOwner ? 'Why are you ending this?' : 'Why is this being ended?'}
            hint="This is saved in the history."
            value={text}
            maxLength={1000}
            onChange={(e) => setText(e.target.value)}
          />
          <p className={styles.warn}>
            {request.status === 'active' ? 'The access is removed straight away. This cannot be undone, but a new request can be made.' : 'Anything already set up is removed.'}
          </p>
          <div className={styles.row}>
            <Button variant="danger" busy={busy === 'end'} disabled={!text.trim()} onClick={() => void run('end', 'revoke', { reason: text.trim() })}>
              {endLabel}
            </Button>
            <Button onClick={() => toggle('end')}>Never mind</Button>
          </div>
        </div>
      ) : null}

      {open === 'decide' ? (
        <div className={styles.form}>
          {request.resourceSnapshot.provider === 'github' ? (
            <GithubAccess repo={request.resourceSnapshot.providerConfig} account={request.githubUsername} />
          ) : null}
          <DecisionForm
            requestId={request.id}
            onDecided={(updated) => {
              setOpen(undefined);
              onChanged(updated);
            }}
            onStale={onStale}
            extra={<Button onClick={() => toggle('decide')}>Not now</Button>}
          />
        </div>
      ) : null}
    </div>
  );
}
