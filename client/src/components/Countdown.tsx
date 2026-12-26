import { useNow } from '../hooks/useNow';
import { formatCountdown, spokenRemaining } from '../lib/time';
import styles from './Countdown.module.css';

interface Props {
  expiresAt: string;
  activatedAt?: string | null;
  /** A single line for a list; the default is the large display for the request page. */
  compact?: boolean;
}

/** Time left on access, counting down live. Uses the server's clock, so a wrong device clock does not matter. */
export function Countdown({ expiresAt, activatedAt, compact = false }: Props) {
  const now = useNow(1000);
  const end = new Date(expiresAt).getTime();
  const left = end - now;
  const over = left <= 0;
  // Screen readers get a label that changes once a minute, not every second.
  const spoken = over ? 'Ending now' : spokenRemaining(Math.ceil(left / 60_000) * 60_000);

  if (compact) {
    return (
      <span className={`${styles.compact} ${left < 60_000 ? styles.soon : ''}`} role="timer" aria-label={spoken}>
        <span aria-hidden="true">{over ? 'Ending now' : `${formatCountdown(left)} left`}</span>
      </span>
    );
  }

  const start = activatedAt ? new Date(activatedAt).getTime() : undefined;
  const share = start && end > start ? Math.min(1, Math.max(0, left / (end - start))) : undefined;

  return (
    <div className={`${styles.box} ${!over && left < 60_000 ? styles.soon : ''}`}>
      <p className={styles.caption}>{over ? 'The time is up' : 'Time left'}</p>
      <p className={styles.time} role="timer" aria-label={spoken}>
        <span aria-hidden="true">{over ? 'Ending now…' : formatCountdown(left)}</span>
      </p>
      {share !== undefined ? (
        <div className={styles.track} aria-hidden="true">
          <div className={styles.bar} style={{ width: `${over ? 0 : share * 100}%` }} />
        </div>
      ) : null}
    </div>
  );
}
