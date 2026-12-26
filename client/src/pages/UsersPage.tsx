import { useState } from 'react';
import { api } from '../api/client';
import type { User } from '../api/types';
import { useUser } from '../auth/AuthContext';
import { TextField } from '../components/Field';
import { Banner, EmptyState, ErrorState, Loading } from '../components/States';
import { UserRow } from '../components/UserRow';
import { useLiveData } from '../hooks/useLiveData';
import { friendlyError } from '../lib/errors';
import page from './Page.module.css';

export function UsersPage() {
  const me = useUser();
  const live = useLiveData<User[]>(async (signal) => (await api<{ users: User[] }>('/users', { signal })).users, () => 30_000, 'users');
  const [search, setSearch] = useState('');
  const [message, setMessage] = useState<string>();

  if (live.loading) return <Loading label="Loading people…" />;
  if (live.error || !live.data) {
    return <ErrorState title="We could not load the people" message={friendlyError(live.error)} onRetry={live.reload} />;
  }

  const needle = search.trim().toLowerCase();
  const users = live.data
    .filter((u) => !needle || u.name.toLowerCase().includes(needle) || u.email.toLowerCase().includes(needle))
    // Admins first, then approvers, then everyone else; the disabled last.
    .sort((a, b) => Number(a.isDisabled) - Number(b.isDisabled) || ['admin', 'approver', 'requester'].indexOf(a.role) - ['admin', 'approver', 'requester'].indexOf(b.role) || a.name.localeCompare(b.name));

  return (
    <div className={page.stack}>
      <div className={page.head}>
        <h1>Users</h1>
        <p>{live.data.length} {live.data.length === 1 ? 'person' : 'people'}</p>
      </div>

      {message ? (
        <Banner tone="success" live>
          {message}
        </Banner>
      ) : null}
      {live.refreshFailed ? <Banner tone="warning">We could not refresh just now. We are trying again.</Banner> : null}

      <TextField label="Find someone" type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Name or email" autoComplete="off" />

      {users.length === 0 ? (
        <EmptyState title="Nobody matches that">Try part of their name or their email address.</EmptyState>
      ) : (
        <ul className={page.list}>
          {users.map((user) => (
            <UserRow
              key={user.id}
              user={user}
              isMe={user.id === me.id}
              onChanged={(_updated, text) => {
                setMessage(text);
                live.reload();
              }}
            />
          ))}
        </ul>
      )}
    </div>
  );
}
