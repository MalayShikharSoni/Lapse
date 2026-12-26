import { useState } from 'react';
import { api, serverNow } from '../api/client';
import type { RequestList } from '../api/types';
import { ButtonLink, Button } from '../components/Button';
import { RequestCard } from '../components/RequestCard';
import { EmptyState, ErrorState, Loading } from '../components/States';
import { useLiveData } from '../hooks/useLiveData';
import { friendlyError } from '../lib/errors';
import { pollDelayMs } from '../lib/status';
import page from './Page.module.css';
import styles from './MyRequestsPage.module.css';

type Filter = 'all' | 'open' | 'closed';
const PAGE_SIZE = 20;
const MAX_SHOWN = 100;

export function MyRequestsPage() {
  const [limit, setLimit] = useState(PAGE_SIZE);
  const [filter, setFilter] = useState<Filter>('all');

  const live = useLiveData<RequestList>(
    (signal) => api<RequestList>(`/requests?scope=mine&limit=${limit}`, { signal }),
    (list) => {
      // Look again soon while anything is changing; stay quiet when everything is finished.
      const delays = list.requests.map((r) => pollDelayMs(r, serverNow())).filter((d): d is number => d !== null);
      return delays.length ? Math.max(3000, Math.min(...delays)) : null;
    },
    limit,
  );

  if (live.loading) return <Loading label="Loading your requests…" />;
  if (live.error || !live.data) {
    return <ErrorState title="We could not load your requests" message={friendlyError(live.error)} onRetry={live.reload} />;
  }

  const { requests, total } = live.data;
  const shown = requests.filter((r) => (filter === 'all' ? true : filter === 'open' ? r.isOpen : !r.isOpen));
  const canShowMore = requests.length < total && limit < MAX_SHOWN;

  return (
    <div className={page.stack}>
      <div className={page.head}>
        <h1>My requests</h1>
        <ButtonLink to="/requests/new" variant="primary">
          New request
        </ButtonLink>
      </div>

      {live.refreshFailed ? <p className={styles.stale}>We could not refresh just now. What you see may be a little out of date. We are trying again.</p> : null}

      {total === 0 ? (
        <EmptyState
          title="You have not asked for anything yet"
          action={
            <ButtonLink to="/requests/new" variant="primary">
              Ask for access
            </ButtonLink>
          }
        >
          When you need temporary access to something, ask for it here. An approver will take a look, and the access switches off by itself when your time is up.
        </EmptyState>
      ) : (
        <>
          <div className={styles.tabs} role="group" aria-label="Show">
            {(['all', 'open', 'closed'] as const).map((value) => (
              <button
                key={value}
                type="button"
                className={filter === value ? styles.tabOn : styles.tab}
                aria-pressed={filter === value}
                onClick={() => setFilter(value)}
              >
                {value === 'all' ? 'All' : value === 'open' ? 'In progress' : 'Finished'}
              </button>
            ))}
          </div>

          {shown.length === 0 ? (
            <EmptyState title={filter === 'open' ? 'Nothing in progress' : 'Nothing finished yet'}>
              {filter === 'open' ? 'Requests that are waiting, active or being set up show here.' : 'Requests that were rejected, cancelled or have ended show here.'}
            </EmptyState>
          ) : (
            <ul className={page.list}>
              {shown.map((request) => (
                <RequestCard key={request.id} request={request} />
              ))}
            </ul>
          )}

          {canShowMore ? (
            <Button onClick={() => setLimit((n) => Math.min(MAX_SHOWN, n + PAGE_SIZE))}>Show older requests</Button>
          ) : null}
        </>
      )}
    </div>
  );
}
