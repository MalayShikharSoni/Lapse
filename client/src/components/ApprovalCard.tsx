import { Link } from 'react-router-dom';
import type { RequestDetail, RequestSummary } from '../api/types';
import { useNow } from '../hooks/useNow';
import { formatMinutes } from '../lib/errors';
import { formatDateTime, timeAgo } from '../lib/time';
import { DecisionForm } from './DecisionForm';
import { GithubAccess } from './GithubAccess';
import { StatusBadge } from './StatusBadge';
import styles from './ApprovalCard.module.css';

interface Props {
  request: RequestSummary;
  /** The viewer made this request: someone else has to decide it, so there are no decision buttons. */
  own?: boolean;
  onDecided: (request: RequestDetail, decision: 'approve' | 'reject') => void;
  onStale: () => void;
}

/**
 * Everything needed to decide, on the card itself: who is asking, for what, for how long, and why.
 * For GitHub, the account, repository and permission are shown together and spelled out.
 */
export function ApprovalCard({ request, own = false, onDecided, onStale }: Props) {
  const now = useNow(30_000);
  const resource = request.resourceSnapshot;
  const who = request.requester;

  return (
    <li className={styles.card}>
      <div className={styles.top}>
        <div className={styles.who}>
          <p className={styles.name}>{who?.name ?? 'Unknown person'}</p>
          {who?.email ? <p className={styles.email}>{who.email}</p> : null}
        </div>
        <time className={styles.when} dateTime={request.createdAt} title={formatDateTime(request.createdAt)}>
          asked {timeAgo(request.createdAt, now)}
        </time>
      </div>

      <dl className={styles.facts}>
        <div>
          <dt>Wants access to</dt>
          <dd className={styles.resource}>{resource.name}</dd>
        </div>
        <div>
          <dt>For</dt>
          <dd className={styles.resource}>{formatMinutes(request.durationMinutes)}</dd>
        </div>
      </dl>

      {resource.provider === 'github' ? <GithubAccess repo={resource.providerConfig} account={request.githubUsername} /> : null}

      <div className={styles.why}>
        <p className={styles.label}>Why</p>
        <p className={styles.reason}>{request.reason}</p>
      </div>

      {own ? (
        <p className={styles.own}>
          This is your own request, so someone else has to decide it. <StatusBadge status={request.status} />
        </p>
      ) : (
        <DecisionForm requestId={request.id} onDecided={onDecided} onStale={onStale} compact />
      )}

      <Link to={`/requests/${request.id}`} className={styles.open}>
        Open full request →
      </Link>
    </li>
  );
}
