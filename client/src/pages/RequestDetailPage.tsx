import { useEffect, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api, ApiError, serverNow } from '../api/client';
import type { RequestDetail, Status } from '../api/types';
import { useUser } from '../auth/AuthContext';
import { Countdown } from '../components/Countdown';
import { GithubAccess } from '../components/GithubAccess';
import { RequestActions } from '../components/RequestActions';
import { StatusBadge } from '../components/StatusBadge';
import { Banner, ErrorState, Loading } from '../components/States';
import { Timeline } from '../components/Timeline';
import { useLiveData } from '../hooks/useLiveData';
import { useNow } from '../hooks/useNow';
import { homeFor, isStaffRole } from '../lib/access';
import { formatMinutes, friendlyError } from '../lib/errors';
import { availableActions, hasAnyAction, isOwner, isStaff } from '../lib/permissions';
import { describeEndReason, explainStatus, pollDelayMs, STATUS_LABEL } from '../lib/status';
import { formatDateTime } from '../lib/time';
import page from './Page.module.css';
import styles from './RequestDetailPage.module.css';

export function RequestDetailPage() {
  const { id = '' } = useParams();
  // A new id is a new page: start from scratch rather than showing the previous request while loading.
  return <RequestDetailView key={id} id={id} />;
}

function RequestDetailView({ id }: { id: string }) {
  const user = useUser();
  const live = useLiveData<RequestDetail>(
    async (signal) => (await api<{ request: RequestDetail }>(`/requests/${id}`, { signal })).request,
    (request) => pollDelayMs(request, serverNow()),
    id,
  );

  const now = useNow(1000);

  // Say so, in words, when the status changes while the page is open.
  const [notice, setNotice] = useState<string>();
  const lastStatus = useRef<Status | undefined>(undefined);
  const status = live.data?.status;
  useEffect(() => {
    if (!status) return;
    if (lastStatus.current && lastStatus.current !== status) {
      setNotice(`This request just changed: ${STATUS_LABEL[status].label.toLowerCase()}.`);
    }
    lastStatus.current = status;
  }, [status]);
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(undefined), 8000);
    return () => clearTimeout(timer);
  }, [notice]);

  if (live.loading) return <Loading label="Loading this request…" />;
  if (live.error || !live.data) {
    const missing = live.error instanceof ApiError && live.error.code === 'not_found';
    return (
      <div>
        <Link to={homeFor(user.role)} className={page.back}>
          ← {isStaffRole(user.role) ? 'Approvals' : 'My requests'}
        </Link>
        <ErrorState
          title={missing ? 'We could not find that request' : 'We could not load this request'}
          message={missing ? 'It may not exist, or it may belong to someone else. Check the link, or go back to your requests.' : friendlyError(live.error)}
          {...(missing ? {} : { onRetry: live.reload })}
        />
      </div>
    );
  }

  const request = live.data;
  const owner = isOwner(user, request);
  const staff = isStaff(user.role);
  const actions = availableActions(user, request);
  const resource = request.resourceSnapshot;
  const github = resource.provider === 'github';
  const failing = request.status === 'revocation_failed';

  return (
    <div className={page.stack}>
      <Link to={staff && !owner ? '/approvals' : '/requests'} className={page.back}>
        ← {staff && !owner ? 'Approvals' : 'My requests'}
      </Link>

      <div className={styles.title}>
        <h1>{resource.name}</h1>
        <StatusBadge status={request.status} />
      </div>

      {/* The one thing approvers must not miss: access that is still there and will not go away. */}
      {staff && (request.needsAttention || failing) ? (
        <Banner tone="danger" title={request.needsAttention ? 'Action needed: this access could not be removed' : 'Removing this access is failing'}>
          <p>
            Lapse could not take the access away{request.attempts?.revoke ? ` after ${request.attempts.revoke} ${request.attempts.revoke === 1 ? 'try' : 'tries'}` : ''}.
            The person {request.requester?.name ? `(${request.requester.name}) ` : ''}may still have it. Lapse keeps trying by itself, and you can retry now.
          </p>
          {request.lastError ? <p className={styles.error}>What went wrong: {request.lastError}</p> : null}
        </Banner>
      ) : null}

      {live.refreshFailed ? <Banner tone="warning">We could not refresh just now, so this may be a little out of date. We are trying again.</Banner> : null}
      {notice ? (
        <Banner tone="info" live>
          {notice}
        </Banner>
      ) : null}

      <section className={page.panel} aria-label="Where this stands">
        <p className={styles.explain}>{explainStatus(request, owner ? 'owner' : 'staff', request.events, now)}</p>
        {request.status === 'active' && request.expiresAt ? (
          <div className={styles.countdown}>
            <Countdown expiresAt={request.expiresAt} activatedAt={request.activatedAt} />
            <p className={styles.ends}>Ends {formatDateTime(request.expiresAt)}</p>
          </div>
        ) : null}
        {request.status === 'grant_failed' && request.failureReason ? <p className={styles.reason}>{request.failureReason}</p> : null}
        {request.status === 'pending' && owner ? <p className={styles.hint}>You will not need to refresh this page. It updates by itself.</p> : null}
      </section>

      {hasAnyAction(actions) ? (
        <section className={page.panel} aria-label="What you can do">
          <h2>What you can do</h2>
          <RequestActions
            request={request}
            actions={actions}
            isOwner={owner}
            onChanged={(updated) => live.setData(updated)}
            onStale={live.reload}
          />
        </section>
      ) : null}

      <section className={page.panel} aria-label="Details">
        <h2>Details</h2>
        <dl className={page.facts}>
          {!owner && request.requester ? (
            <div>
              <dt>Requested by</dt>
              <dd>{request.requester.name ?? 'Unknown'}</dd>
            </div>
          ) : null}
          {github ? (
            <div className={page.wide}>
              <dt>GitHub access</dt>
              <dd>
                <GithubAccess repo={resource.providerConfig} account={request.githubUsername} />
              </dd>
            </div>
          ) : null}
          <div>
            <dt>Time asked for</dt>
            <dd>{formatMinutes(request.durationMinutes)}</dd>
          </div>
          <div className={page.wide}>
            <dt>Reason</dt>
            <dd>{request.reason}</dd>
          </div>
          {request.decidedBy ? (
            <div>
              <dt>{request.status === 'rejected' ? 'Rejected by' : 'Approved by'}</dt>
              <dd>{request.decidedBy.id === user.id ? 'You' : (request.decidedBy.name ?? 'An approver')}</dd>
            </div>
          ) : null}
          {request.decisionNote ? (
            <div className={page.wide}>
              <dt>Note from the approver</dt>
              <dd>{request.decisionNote}</dd>
            </div>
          ) : null}
          {request.activatedAt ? (
            <div>
              <dt>Access started</dt>
              <dd>{formatDateTime(request.activatedAt)}</dd>
            </div>
          ) : null}
          {request.endedAt ? (
            <div>
              <dt>Ended</dt>
              <dd>{formatDateTime(request.endedAt)}</dd>
            </div>
          ) : null}
          {request.endReason && !request.isOpen ? (
            <div className={page.wide}>
              <dt>Why it ended</dt>
              <dd>{describeEndReason(request.endReason)}</dd>
            </div>
          ) : null}
        </dl>
      </section>

      <section className={page.panel} aria-label="History">
        <h2>History</h2>
        <Timeline events={request.events} viewer={{ id: user.id, isStaff: staff }} />
      </section>
    </div>
  );
}
