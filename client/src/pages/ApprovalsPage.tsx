import { useState } from 'react';
import { api } from '../api/client';
import type { RequestDetail, RequestList, RequestSummary, Status } from '../api/types';
import { useUser } from '../auth/AuthContext';
import { ApprovalCard } from '../components/ApprovalCard';
import { AttentionCard } from '../components/AttentionCard';
import { RequestCard } from '../components/RequestCard';
import { Banner, EmptyState, ErrorState, Loading } from '../components/States';
import { useLiveData } from '../hooks/useLiveData';
import { friendlyError } from '../lib/errors';
import { buildQueue, queueSize } from '../lib/queue';
import page from './Page.module.css';
import styles from './ApprovalsPage.module.css';

/** Every status that can need an approver, fetched separately so none is crowded out by the others. */
const WATCHED: Status[] = ['pending', 'revocation_failed', 'grant_failed', 'awaiting_acceptance', 'active', 'provisioning'];

async function loadQueue(signal: AbortSignal): Promise<RequestSummary[]> {
  const lists = await Promise.all(WATCHED.map((status) => api<RequestList>(`/requests?scope=all&status=${status}&limit=100`, { signal })));
  return lists.flatMap((list) => list.requests);
}

export function ApprovalsPage() {
  const me = useUser();
  const live = useLiveData<RequestSummary[]>(loadQueue, () => 8000, 'queue');
  const [done, setDone] = useState<string>();

  if (live.loading) return <Loading label="Loading the queue…" />;
  if (live.error || !live.data) {
    return <ErrorState title="We could not load the approvals" message={friendlyError(live.error)} onRetry={live.reload} />;
  }

  const queue = buildQueue(live.data, me);
  const waiting = queueSize(queue);

  const decided = (request: RequestDetail, decision: 'approve' | 'reject') => {
    setDone(`${decision === 'approve' ? 'Approved' : 'Rejected'}: ${request.requester?.name ?? 'the requester'}’s request for ${request.resourceSnapshot.name}.`);
    live.reload();
  };
  const retried = (request: RequestDetail) => {
    setDone(`Trying again: ${request.resourceSnapshot.name} for ${request.requester?.name ?? 'the requester'}.`);
    live.reload();
  };

  return (
    <div className={page.stack}>
      <div className={page.head}>
        <h1>Approvals</h1>
        <p className={styles.count}>{waiting === 0 ? 'Nothing waiting for you' : `${waiting} waiting for you`}</p>
      </div>

      {live.refreshFailed ? <Banner tone="warning">We could not refresh just now, so this may be a little out of date. We are trying again.</Banner> : null}
      {done ? (
        <Banner tone="success" live>
          {done}
        </Banner>
      ) : null}

      {queue.attention.length > 0 ? (
        <section className={styles.section} aria-labelledby="attention">
          <div className={styles.alert} role="alert">
            <h2 id="attention">Needs attention ({queue.attention.length})</h2>
            <p>
              {queue.attention.some((r) => r.status === 'revocation_failed')
                ? 'Some people may still have access that should have ended. Please look at these first.'
                : 'Some approved access could not be set up.'}
            </p>
          </div>
          <ul className={page.list}>
            {queue.attention.map((request) => (
              <AttentionCard key={request.id} request={request} onRetried={retried} onStale={live.reload} />
            ))}
          </ul>
        </section>
      ) : null}

      <section className={styles.section} aria-labelledby="decide">
        <h2 id="decide">Waiting for a decision ({queue.toDecide.length})</h2>
        {queue.toDecide.length === 0 ? (
          <EmptyState title="You are all caught up">
            {queue.attention.length > 0 ? 'No requests are waiting for a decision. The items above need attention.' : 'No requests are waiting for a decision. New ones appear here by themselves.'}
          </EmptyState>
        ) : (
          <ul className={page.list}>
            {queue.toDecide.map((request) => (
              <ApprovalCard key={request.id} request={request} onDecided={decided} onStale={live.reload} />
            ))}
          </ul>
        )}
        {queue.ownPending.length > 0 ? (
          <>
            <h3 className={styles.sub}>Your own requests, waiting for someone else</h3>
            <ul className={page.list}>
              {queue.ownPending.map((request) => (
                <ApprovalCard key={request.id} request={request} own onDecided={decided} onStale={live.reload} />
              ))}
            </ul>
          </>
        ) : null}
      </section>

      <section className={styles.section} aria-labelledby="progress">
        <h2 id="progress">Access right now ({queue.inProgress.length})</h2>
        {queue.inProgress.length === 0 ? (
          <p className={styles.quiet}>Nobody has access through Lapse at the moment.</p>
        ) : (
          <ul className={page.list}>
            {queue.inProgress.map((request) => (
              <RequestCard key={request.id} request={request} showRequester />
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
