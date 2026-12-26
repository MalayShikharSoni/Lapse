import { Link, Outlet } from 'react-router-dom';
import { useAuth, useUser } from '../auth/AuthContext';
import { useQueueBadge } from '../hooks/useQueueBadge';
import { homeFor, isStaffRole, navFor } from '../lib/access';
import { Button } from './Button';
import { NavMenu } from './NavMenu';
import styles from './Layout.module.css';

const ROLE_LABEL = { requester: 'Requester', approver: 'Approver', admin: 'Admin' } as const;

/** The frame around every signed-in page. */
export function Layout() {
  const user = useUser();
  const { signOut } = useAuth();
  const badge = useQueueBadge(user.id, isStaffRole(user.role));

  return (
    <div className={styles.shell}>
      <a href="#main" className={styles.skip}>
        Skip to the page
      </a>
      <header className={styles.header}>
        <div className={styles.bar}>
          <Link to={homeFor(user.role)} className={styles.brand}>
            Lapse
          </Link>
          <div className={styles.who}>
            <span className={styles.name} title={user.email}>
              {user.name}
            </span>
            <span className={styles.role}>{ROLE_LABEL[user.role]}</span>
            <Button variant="quiet" onClick={() => void signOut()}>
              Sign out
            </Button>
          </div>
        </div>
        <NavMenu items={navFor(user.role)} badge={badge} />
      </header>
      <main id="main" className={styles.main}>
        <Outlet />
      </main>
    </div>
  );
}
