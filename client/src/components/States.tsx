import type { ReactNode } from 'react';
import { Button } from './Button';
import styles from './States.module.css';

export function Loading({ label = 'Loading…' }: { label?: string }) {
  return (
    <div className={styles.center} role="status" aria-live="polite">
      <span className={styles.spinner} aria-hidden="true" />
      <p>{label}</p>
    </div>
  );
}

export function EmptyState({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className={styles.center}>
      <h2>{title}</h2>
      {children ? <p className={styles.muted}>{children}</p> : null}
      {action}
    </div>
  );
}

/** A failed load: says what happened in plain words and offers the one useful thing to do. */
export function ErrorState({ title = 'That did not work', message, onRetry }: { title?: string; message: string; onRetry?: () => void }) {
  return (
    <div className={`${styles.center} ${styles.error}`} role="alert">
      <h2>{title}</h2>
      <p>{message}</p>
      {onRetry ? <Button onClick={onRetry}>Try again</Button> : null}
    </div>
  );
}

type Tone = 'info' | 'success' | 'warning' | 'danger';

/** A message that sits above the content. `danger` is the loud one. */
export function Banner({ tone = 'info', title, children, live = false }: { tone?: Tone; title?: string; children?: ReactNode; live?: boolean }) {
  return (
    <div className={`${styles.banner} ${styles[tone]}`} role={live ? 'status' : tone === 'danger' ? 'alert' : undefined}>
      {title ? <strong>{title}</strong> : null}
      {children ? <div>{children}</div> : null}
    </div>
  );
}
