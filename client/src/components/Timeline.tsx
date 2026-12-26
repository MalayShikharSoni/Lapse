import type { HistoryEvent } from '../api/types';
import { useNow } from '../hooks/useNow';
import { describeEvent, type HistoryViewer } from '../lib/history';
import { formatDateTime, timeAgo } from '../lib/time';
import styles from './Timeline.module.css';

/** Everything that happened to a request, oldest first, in plain sentences. */
export function Timeline({ events, viewer }: { events: HistoryEvent[]; viewer: HistoryViewer }) {
  const now = useNow(30_000);
  if (events.length === 0) return <p className={styles.empty}>Nothing has happened yet.</p>;

  return (
    <ol className={styles.timeline} aria-label="History of this request">
      {events.map((event, index) => {
        const line = describeEvent(event, viewer);
        const latest = index === events.length - 1;
        return (
          <li key={`${event.at}-${index}`} className={`${styles.item} ${styles[line.tone]} ${latest ? styles.latest : ''}`}>
            <span className={styles.dot} aria-hidden="true" />
            <div className={styles.body}>
              <p className={styles.title}>{line.title}</p>
              <p className={styles.meta}>
                {line.by} ·{' '}
                <time dateTime={event.at} title={formatDateTime(event.at)}>
                  {timeAgo(event.at, now)}
                </time>
                <span className={styles.exact}> ({formatDateTime(event.at)})</span>
              </p>
              {line.detail ? <p className={styles.detail}>{line.detail}</p> : null}
            </div>
          </li>
        );
      })}
    </ol>
  );
}
