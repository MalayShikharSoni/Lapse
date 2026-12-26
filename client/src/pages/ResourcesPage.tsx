import { useState } from 'react';
import { api } from '../api/client';
import type { Resource } from '../api/types';
import { Button } from '../components/Button';
import { GithubAccess } from '../components/GithubAccess';
import { ResourceForm } from '../components/ResourceForm';
import { Banner, EmptyState, ErrorState, Loading } from '../components/States';
import { useLiveData } from '../hooks/useLiveData';
import { formatMinutes, friendlyError } from '../lib/errors';
import page from './Page.module.css';
import styles from './ResourcesPage.module.css';

export function ResourcesPage() {
  const live = useLiveData<Resource[]>(async (signal) => (await api<{ resources: Resource[] }>('/resources', { signal })).resources, () => null, 'resources');
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<string>();
  const [confirmOff, setConfirmOff] = useState<string>();
  const [busy, setBusy] = useState<string>();
  const [message, setMessage] = useState<{ tone: 'success' | 'danger'; text: string }>();

  async function setActive(resource: Resource, isActive: boolean) {
    setBusy(resource.id);
    setMessage(undefined);
    try {
      await api(`/resources/${resource.id}`, { method: 'PATCH', body: { isActive } });
      setMessage({ tone: 'success', text: isActive ? `${resource.name} is on again. People can ask for it.` : `${resource.name} is off. Nobody can ask for it, and access already given carries on.` });
      setConfirmOff(undefined);
      live.reload();
    } catch (err) {
      setMessage({ tone: 'danger', text: friendlyError(err) });
    } finally {
      setBusy(undefined);
    }
  }

  if (live.loading) return <Loading label="Loading resources…" />;
  if (live.error || !live.data) {
    return <ErrorState title="We could not load the resources" message={friendlyError(live.error)} onRetry={live.reload} />;
  }

  const saved = (resource: Resource, verb: string) => {
    setAdding(false);
    setEditing(undefined);
    setMessage({ tone: 'success', text: `${resource.name} ${verb}.` });
    live.reload();
  };

  return (
    <div className={page.stack}>
      <div className={page.head}>
        <h1>Resources</h1>
        {!adding ? (
          <Button variant="primary" onClick={() => { setAdding(true); setEditing(undefined); }}>
            Add a resource
          </Button>
        ) : null}
      </div>
      <p className={styles.intro}>These are the things people can ask for. Turning one off stops new requests; access already given is not touched.</p>

      {message ? (
        <Banner tone={message.tone} live>
          {message.text}
        </Banner>
      ) : null}

      {adding ? <ResourceForm onSaved={(r) => saved(r, 'was added')} onCancel={() => setAdding(false)} /> : null}

      {live.data.length === 0 && !adding ? (
        <EmptyState
          title="There are no resources yet"
          action={
            <Button variant="primary" onClick={() => setAdding(true)}>
              Add the first one
            </Button>
          }
        >
          People cannot ask for anything until you add something.
        </EmptyState>
      ) : (
        <ul className={page.list}>
          {live.data.map((resource) =>
            editing === resource.id ? (
              <li key={resource.id} className={styles.item}>
                <ResourceForm resource={resource} onSaved={(r) => saved(r, 'was saved')} onCancel={() => setEditing(undefined)} />
              </li>
            ) : (
              <li key={resource.id} className={`${styles.card} ${resource.isActive ? '' : styles.off}`}>
                <div className={styles.top}>
                  <h2 className={styles.name}>{resource.name}</h2>
                  <span className={resource.isActive ? styles.on : styles.offLabel}>{resource.isActive ? 'On' : 'Off'}</span>
                </div>
                {resource.description ? <p className={styles.desc}>{resource.description}</p> : null}
                {resource.provider === 'github' ? <GithubAccess repo={resource.providerConfig} /> : <p className={styles.kind}>Practice resource: nothing real is changed.</p>}
                <p className={styles.meta}>Longest time allowed: {formatMinutes(resource.maxDurationMinutes)}</p>

                {confirmOff === resource.id ? (
                  <div className={styles.confirm}>
                    <p>
                      Turn off <strong>{resource.name}</strong>? Nobody will be able to ask for it. Access already given carries on. Requests still waiting cannot be approved while it is off.
                    </p>
                    <div className={styles.row}>
                      <Button variant="danger" busy={busy === resource.id} onClick={() => void setActive(resource, false)}>
                        Yes, turn it off
                      </Button>
                      <Button onClick={() => setConfirmOff(undefined)}>Keep it on</Button>
                    </div>
                  </div>
                ) : (
                  <div className={styles.row}>
                    <Button onClick={() => { setEditing(resource.id); setAdding(false); setMessage(undefined); }}>Edit</Button>
                    {resource.isActive ? (
                      <Button variant="danger" onClick={() => setConfirmOff(resource.id)}>
                        Turn off
                      </Button>
                    ) : (
                      <Button busy={busy === resource.id} onClick={() => void setActive(resource, true)}>
                        Turn on
                      </Button>
                    )}
                  </div>
                )}
              </li>
            ),
          )}
        </ul>
      )}
    </div>
  );
}
