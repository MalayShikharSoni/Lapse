import { Link } from 'react-router-dom';
import type { RequestSummary } from '../api/types';
import { useNow } from '../hooks/useNow';
import { formatMinutes } from '../lib/errors';
import { permissionLabel } from '../lib/github';
import { formatDateTime, timeAgo } from '../lib/time';
import { Countdown } from './Countdown';
import { StatusBadge } from './StatusBadge';
import styles from './RequestCard.module.css';

/** One request in a list. The whole card is the link, which is easy to hit on a phone. */
export function RequestCard({ request, showRequester = false }: { request: RequestSummary; showRequester?: boolean }) {
  const now = useNow(30_000);
  const { resourceSnapshot: resource } = request;
  const github = resource.provider === 'github' && resource.providerConfig.owner;

  return (
    <li className={`${styles.card} ${request.needsAttention ? styles.attention : ''}`}>
      <Link to={`/requests/${request.id}`} className={styles.link}>
        <div className={styles.top}>
          <h2 className={styles.name}>{resource.name}</h2>
          <StatusBadge status={request.status} />
        </div>
        {showRequester && request.requester?.name ? <p className={styles.sub}>{request.requester.name}</p> : null}
        {github ? (
          <p className={styles.sub}>
            {resource.providerConfig.owner}/{resource.providerConfig.repo} · {permissionLabel(resource.providerConfig.permission)}
            {request.githubUsername ? ` · ${request.githubUsername}` : ''}
          </p>
        ) : null}
        <p className={styles.reason}>{request.reason}</p>
        <p className={styles.foot}>
          {request.status === 'active' && request.expiresAt ? (
            <Countdown expiresAt={request.expiresAt} compact />
          ) : (
            <span>{formatMinutes(request.durationMinutes)} requested</span>
          )}
          <span aria-hidden="true">·</span>
          <time dateTime={request.createdAt} title={formatDateTime(request.createdAt)}>
            {timeAgo(request.createdAt, now)}
          </time>
        </p>
      </Link>
    </li>
  );
}
