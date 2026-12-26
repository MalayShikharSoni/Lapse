import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api, ApiError } from '../api/client';
import type { RequestDetail, RequestSummary } from '../api/types';
import { useNow } from '../hooks/useNow';
import { formatMinutes, friendlyError } from '../lib/errors';
import { timeAgo } from '../lib/time';
import { Button } from './Button';
import { GithubAccess } from './GithubAccess';
import { StatusBadge } from './StatusBadge';
import styles from './AttentionCard.module.css';

interface Props {
  request: RequestSummary;
  onRetried: (request: RequestDetail) => void;
  onStale: () => void;
}

/** Something is wrong and a person may need to act. Loud on purpose: red, at the top, with the reason. */
export function AttentionCard({ request, onRetried, onStale }: Props) {
  const now = useNow(30_000);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const resource = request.resourceSnapshot;
  const removing = request.status === 'revocation_failed';
  const tries = request.attempts?.revoke;

  async function retry() {
    setBusy(true);
    setError(undefined);
    try {
      const res = await api<{ request: RequestDetail }>(`/requests/${request.id}/retry`, { method: 'POST', body: {} });
      onRetried(res.request);
    } catch (err) {
      setError(friendlyError(err));
      if (err instanceof ApiError && err.code === 'state_changed') onStale();
    } finally {
      setBusy(false);
    }
  }

  return (
    <li className={styles.card}>
      <div className={styles.top}>
        <p className={styles.headline}>
          {removing
            ? `${request.requester?.name ?? 'Someone'} may still have access to ${resource.name}`
            : `Access to ${resource.name} could not be set up for ${request.requester?.name ?? 'someone'}`}
        </p>
        <StatusBadge status={request.status} />
      </div>

      <p>
        {removing
          ? `Lapse could not take the access away${tries ? ` after ${tries} ${tries === 1 ? 'try' : 'tries'}` : ''}. It keeps trying by itself. You can try again now, or open the request.`
          : 'This was approved, but setting it up failed. Try again, or open the request to close it.'}
      </p>

      {resource.provider === 'github' ? <GithubAccess repo={resource.providerConfig} account={request.githubUsername} /> : null}

      {request.lastError || request.failureReason ? (
        <p className={styles.error}>
          <span>What went wrong: </span>
          {request.lastError ?? request.failureReason}
        </p>
      ) : null}

      {error ? <p className={styles.error} role="alert">{error}</p> : null}

      <div className={styles.row}>
        <Button variant="primary" busy={busy} onClick={() => void retry()}>
          {removing ? 'Retry removing access now' : 'Try setting up again'}
        </Button>
        <Link to={`/requests/${request.id}`} className={styles.open}>
          Open request
        </Link>
        <span className={styles.meta}>
          {formatMinutes(request.durationMinutes)} · updated {timeAgo(request.updatedAt, now)}
        </span>
      </div>
    </li>
  );
}
