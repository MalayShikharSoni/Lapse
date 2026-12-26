import { NavLink } from 'react-router-dom';
import type { QueueBadge } from '../hooks/useQueueBadge';
import type { NavItem } from '../lib/access';
import styles from './Layout.module.css';

/** The row of links under the header. Approvals carries the numbers an approver should not miss. */
export function NavMenu({ items, badge }: { items: NavItem[]; badge?: QueueBadge | undefined }) {
  return (
    <nav className={styles.nav} aria-label="Main">
      {items.map((item) => (
        <NavLink key={item.to} to={item.to} end={item.end ?? false} className={({ isActive }) => (isActive ? styles.active : styles.link)}>
          {item.label}
          {item.badge === 'approvals' && badge ? (
            <>
              {badge.attention > 0 ? (
                <span className={styles.alertBadge}>
                  {badge.attention}
                  <span className="visually-hidden"> {badge.attention === 1 ? 'item needs' : 'items need'} attention</span>
                </span>
              ) : null}
              {badge.waiting > 0 ? (
                <span className={styles.countBadge}>
                  {badge.waiting}
                  <span className="visually-hidden"> waiting for a decision</span>
                </span>
              ) : null}
            </>
          ) : null}
        </NavLink>
      ))}
    </nav>
  );
}
