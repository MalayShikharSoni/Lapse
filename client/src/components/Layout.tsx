import { NavLink, Outlet } from 'react-router-dom';
import { useAuth, useUser } from '../auth/AuthContext';
import { Button } from './Button';
import styles from './Layout.module.css';

const ROLE_LABEL = { requester: 'Requester', approver: 'Approver', admin: 'Admin' } as const;

/** The frame around every signed-in page. */
export function Layout() {
  const user = useUser();
  const { signOut } = useAuth();

  return (
    <div className={styles.shell}>
      <a href="#main" className={styles.skip}>
        Skip to the page
      </a>
      <header className={styles.header}>
        <div className={styles.bar}>
          <NavLink to="/requests" className={styles.brand}>
            Lapse
          </NavLink>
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
        <nav className={styles.nav} aria-label="Main">
          <NavLink to="/requests" end className={({ isActive }) => (isActive ? styles.active : styles.link)}>
            My requests
          </NavLink>
          <NavLink to="/requests/new" className={({ isActive }) => (isActive ? styles.active : styles.link)}>
            New request
          </NavLink>
        </nav>
      </header>
      <main id="main" className={styles.main}>
        <Outlet />
      </main>
    </div>
  );
}
