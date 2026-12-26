import type { Status } from '../api/types';
import { STATUS_LABEL } from '../lib/status';
import styles from './StatusBadge.module.css';

/** The status as a coloured label. The words carry the meaning too, so it never relies on colour alone. */
export function StatusBadge({ status }: { status: Status }) {
  const { label, tone } = STATUS_LABEL[status];
  return (
    <span className={`${styles.badge} ${styles[tone]}`}>
      <span className={styles.dot} aria-hidden="true" />
      {label}
    </span>
  );
}
