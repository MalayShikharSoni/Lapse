import { useState } from 'react';
import { api } from '../api/client';
import type { Role, User } from '../api/types';
import { friendlyError } from '../lib/errors';
import { formatDateTime } from '../lib/time';
import { Button } from './Button';
import { SelectField } from './Field';
import { Banner } from './States';
import styles from './UserRow.module.css';

const ROLE_LABEL: Record<Role, string> = { requester: 'Requester', approver: 'Approver', admin: 'Admin' };
const ROLE_HELP: Record<Role, string> = {
  requester: 'Can ask for access.',
  approver: 'Can also approve, reject and revoke other people’s access.',
  admin: 'Can do all of that, and manage resources, users and the audit log.',
};

/** What disabling does, in full. Shown before anything happens, and nothing happens until it is confirmed. */
export function DisableConfirm({ user, busy, onConfirm, onCancel }: { user: Pick<User, 'name'>; busy: boolean; onConfirm: () => void; onCancel: () => void }) {
  return (
    <div className={styles.confirm} role="alertdialog" aria-label={`Disable ${user.name}`}>
      <p>
        <strong>Disable {user.name}?</strong> This also ends all their access, straight away:
      </p>
      <ul>
        <li>They are signed out and cannot sign in.</li>
        <li>Their requests that are still waiting are cancelled.</li>
        <li>Every access they have, or that is being set up or waiting for an invitation, is removed.</li>
      </ul>
      <p className={styles.note}>You can enable the account again later, but the access that was ended is not given back.</p>
      <div className={styles.row}>
        <Button variant="danger" busy={busy} onClick={onConfirm}>
          Yes, disable and end all their access
        </Button>
        <Button onClick={onCancel} disabled={busy}>
          Keep the account
        </Button>
      </div>
    </div>
  );
}

interface Props {
  user: User;
  isMe: boolean;
  /** Called with the updated user and a sentence to tell the admin what happened. */
  onChanged: (user: User, message: string) => void;
}

export function UserRow({ user, isMe, onChanged }: Props) {
  const [role, setRole] = useState<Role>(user.role);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState<'role' | 'disable' | 'enable'>();
  const [error, setError] = useState<string>();

  async function patch(kind: 'role' | 'disable' | 'enable') {
    setBusy(kind);
    setError(undefined);
    try {
      const res =
        kind === 'role'
          ? await api<{ user: User }>(`/users/${user.id}/role`, { method: 'PATCH', body: { role } })
          : await api<{ user: User }>(`/users/${user.id}`, { method: 'PATCH', body: { isDisabled: kind === 'disable' } });
      setConfirming(false);
      onChanged(
        res.user,
        kind === 'role'
          ? `${user.name} is now ${ROLE_LABEL[role].toLowerCase()}.`
          : kind === 'disable'
            ? `${user.name} was disabled. Their pending requests were cancelled and their access is being removed.`
            : `${user.name} can sign in again.`,
      );
    } catch (err) {
      setError(friendlyError(err));
      setRole(user.role);
    } finally {
      setBusy(undefined);
    }
  }

  return (
    <li className={`${styles.card} ${user.isDisabled ? styles.disabled : ''}`}>
      <div className={styles.top}>
        <div className={styles.who}>
          <p className={styles.name}>
            {user.name} {isMe ? <span className={styles.you}>You</span> : null}
          </p>
          <p className={styles.email}>{user.email}</p>
        </div>
        <span className={`${styles.role} ${styles[user.role]}`}>{ROLE_LABEL[user.role]}</span>
      </div>

      <p className={styles.meta}>
        {user.isDisabled ? <strong className={styles.off}>Disabled · </strong> : null}
        {user.githubUsername ? `GitHub: ${user.githubUsername} · ` : ''}
        Joined {formatDateTime(user.createdAt)}
      </p>

      {error ? <Banner tone="danger">{error}</Banner> : null}

      {isMe ? (
        <p className={styles.note}>This is you. To avoid locking yourself out, ask another admin to change your role or account.</p>
      ) : (
        <>
          {!user.isDisabled ? (
            <div className={styles.roleBox}>
              <SelectField label="Role" value={role} onChange={(e) => setRole(e.target.value as Role)} hint={ROLE_HELP[role]}>
                {(Object.keys(ROLE_LABEL) as Role[]).map((r) => (
                  <option key={r} value={r}>
                    {ROLE_LABEL[r]}
                  </option>
                ))}
              </SelectField>
              {role !== user.role ? (
                <div className={styles.row}>
                  <Button variant="primary" busy={busy === 'role'} onClick={() => void patch('role')}>
                    Save role
                  </Button>
                  <Button onClick={() => setRole(user.role)}>Undo</Button>
                </div>
              ) : null}
            </div>
          ) : null}

          {confirming ? (
            <DisableConfirm user={user} busy={busy === 'disable'} onConfirm={() => void patch('disable')} onCancel={() => setConfirming(false)} />
          ) : (
            <div className={styles.row}>
              {user.isDisabled ? (
                <Button busy={busy === 'enable'} onClick={() => void patch('enable')}>
                  Enable account
                </Button>
              ) : (
                <Button variant="danger" onClick={() => setConfirming(true)}>
                  Disable account
                </Button>
              )}
            </div>
          )}
        </>
      )}
    </li>
  );
}
