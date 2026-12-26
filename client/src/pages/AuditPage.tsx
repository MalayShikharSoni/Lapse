import { useState } from 'react';
import { api } from '../api/client';
import type { AuditList } from '../api/types';
import { useUser } from '../auth/AuthContext';
import { Button } from '../components/Button';
import { SelectField } from '../components/Field';
import { Banner, EmptyState, ErrorState, Loading } from '../components/States';
import { useLiveData } from '../hooks/useLiveData';
import { useNow } from '../hooks/useNow';
import { AUDIT_ACTIONS, describeAudit } from '../lib/audit';
import { friendlyError } from '../lib/errors';
import { formatDateTime, timeAgo } from '../lib/time';
import page from './Page.module.css';
import styles from './AuditPage.module.css';

const PAGE_SIZE = 25;

export function AuditPage() {
  const me = useUser();
  const now = useNow(30_000);
  const [action, setAction] = useState('');
  const [pageNumber, setPageNumber] = useState(1);

  const live = useLiveData<AuditList>(
    (signal) => api<AuditList>(`/audit?limit=${PAGE_SIZE}&page=${pageNumber}${action ? `&action=${action}` : ''}`, { signal }),
    () => 30_000,
    `${action}|${pageNumber}`,
  );

  const pages = live.data ? Math.max(1, Math.ceil(live.data.total / PAGE_SIZE)) : 1;

  return (
    <div className={page.stack}>
      <h1>Audit log</h1>
      <p className={styles.intro}>
        Changes to people and resources: who did what, and when. Nothing here can be edited or deleted. Each request’s own story is on its own page.
      </p>

      <SelectField
        label="Show"
        value={action}
        onChange={(e) => {
          setAction(e.target.value);
          setPageNumber(1);
        }}
      >
        <option value="">Everything</option>
        {AUDIT_ACTIONS.map((a) => (
          <option key={a.value} value={a.value}>
            {a.label}
          </option>
        ))}
      </SelectField>

      {live.loading ? <Loading label="Loading the log…" /> : null}
      {!live.loading && (live.error || !live.data) ? (
        <ErrorState title="We could not load the log" message={friendlyError(live.error)} onRetry={live.reload} />
      ) : null}
      {live.refreshFailed ? <Banner tone="warning">We could not refresh just now. We are trying again.</Banner> : null}

      {live.data ? (
        live.data.events.length === 0 ? (
          <EmptyState title={action ? 'Nothing like that has happened' : 'Nothing has been logged yet'}>
            {action ? 'Try “Everything” to see all changes.' : 'Changes to people and resources show up here as they happen.'}
          </EmptyState>
        ) : (
          <>
            <ol className={styles.list} aria-label="Audit log">
              {live.data.events.map((event) => {
                const line = describeAudit(event, me.id);
                return (
                  <li key={event.id} className={styles.item}>
                    <p className={styles.sentence}>{line.sentence}</p>
                    {line.detail ? <p className={styles.detail}>{line.detail}</p> : null}
                    <p className={styles.when}>
                      <time dateTime={event.at} title={formatDateTime(event.at)}>
                        {timeAgo(event.at, now)}
                      </time>
                      <span className={styles.exact}> · {formatDateTime(event.at)}</span>
                    </p>
                  </li>
                );
              })}
            </ol>
            {pages > 1 ? (
              <nav className={styles.pager} aria-label="Pages">
                <Button disabled={pageNumber <= 1} onClick={() => setPageNumber((n) => n - 1)}>
                  ← Newer
                </Button>
                <span>
                  Page {pageNumber} of {pages}
                </span>
                <Button disabled={pageNumber >= pages} onClick={() => setPageNumber((n) => n + 1)}>
                  Older →
                </Button>
              </nav>
            ) : null}
          </>
        )
      ) : null}
    </div>
  );
}
