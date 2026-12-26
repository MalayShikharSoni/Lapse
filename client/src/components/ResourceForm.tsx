import { useState, type FormEvent } from 'react';
import { api } from '../api/client';
import type { ProviderConfig, ProviderName, Resource } from '../api/types';
import { splitMinutes, toMinutes, type Unit } from '../lib/duration';
import { formatMinutes, friendlyError } from '../lib/errors';
import { GITHUB_NAME, PERMISSIONS } from '../lib/github';
import { Button } from './Button';
import { SelectField, TextArea, TextField } from './Field';
import { GithubAccess } from './GithubAccess';
import { Banner } from './States';
import styles from './ResourceForm.module.css';

interface Props {
  /** Present when editing. The kind of resource cannot be changed after it is made. */
  resource?: Resource;
  onSaved: (resource: Resource) => void;
  onCancel: () => void;
}

export function ResourceForm({ resource, onSaved, onCancel }: Props) {
  const editing = Boolean(resource);
  const initial = splitMinutes(resource?.maxDurationMinutes ?? 240);
  const [provider, setProvider] = useState<ProviderName>(resource?.provider ?? 'simulated');
  const [name, setName] = useState(resource?.name ?? '');
  const [description, setDescription] = useState(resource?.description ?? '');
  const [amount, setAmount] = useState(initial.amount);
  const [unit, setUnit] = useState<Unit>(initial.unit);
  const [owner, setOwner] = useState(resource?.providerConfig.owner ?? '');
  const [repo, setRepo] = useState(resource?.providerConfig.repo ?? '');
  const [permission, setPermission] = useState(resource?.providerConfig.permission ?? 'push');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [tried, setTried] = useState(false);

  const minutes = toMinutes(amount, unit);
  const github = provider === 'github';
  const config: ProviderConfig = { owner: owner.trim(), repo: repo.trim(), permission };
  const problems = {
    name: name.trim() ? undefined : 'Give it a name people will recognise.',
    duration: Number.isFinite(minutes) && minutes >= 1 ? undefined : 'Enter the longest time anyone can ask for.',
    owner: github && !GITHUB_NAME.test(config.owner ?? '') ? 'Enter the GitHub account or organisation that owns the repository.' : undefined,
    repo: github && !/^[A-Za-z0-9._-]{1,100}$/.test(config.repo ?? '') ? 'Enter the repository name, without the owner.' : undefined,
  };
  const valid = !problems.name && !problems.duration && !problems.owner && !problems.repo;

  async function submit(event: FormEvent) {
    event.preventDefault();
    setTried(true);
    if (!valid) return;
    setBusy(true);
    setError(undefined);
    try {
      if (resource) {
        const changes: Record<string, unknown> = {};
        if (name.trim() !== resource.name) changes.name = name.trim();
        if (description.trim() !== resource.description) changes.description = description.trim();
        if (minutes !== resource.maxDurationMinutes) changes.maxDurationMinutes = minutes;
        const before = resource.providerConfig;
        if (github && (config.owner !== before.owner || config.repo !== before.repo || config.permission !== before.permission)) {
          changes.providerConfig = config;
        }
        if (Object.keys(changes).length === 0) {
          onCancel();
          return;
        }
        const res = await api<{ resource: Resource }>(`/resources/${resource.id}`, { method: 'PATCH', body: changes });
        onSaved(res.resource);
      } else {
        const res = await api<{ resource: Resource }>('/resources', {
          method: 'POST',
          body: {
            name: name.trim(),
            description: description.trim(),
            provider,
            maxDurationMinutes: minutes,
            ...(github ? { providerConfig: config } : {}),
          },
        });
        onSaved(res.resource);
      }
    } catch (err) {
      setError(friendlyError(err));
      setBusy(false);
    }
  }

  return (
    <form className={styles.form} onSubmit={(e) => void submit(e)} noValidate>
      <h2>{editing ? `Edit ${resource?.name}` : 'Add a resource'}</h2>
      {error ? <Banner tone="danger">{error}</Banner> : null}

      {editing ? (
        <p className={styles.note}>Requests that were already made keep the settings they were made with. Changes apply to new requests only.</p>
      ) : (
        <SelectField label="What kind is it?" value={provider} onChange={(e) => setProvider(e.target.value as ProviderName)}>
          <option value="simulated">Practice resource (nothing real is changed)</option>
          <option value="github">GitHub repository</option>
        </SelectField>
      )}

      <TextField label="Name" value={name} maxLength={100} onChange={(e) => setName(e.target.value)} error={tried ? problems.name : undefined} />
      <TextArea label="Description" hint="Optional. Shown to people choosing what to ask for." value={description} maxLength={1000} onChange={(e) => setDescription(e.target.value)} />

      <div className={styles.duration}>
        <TextField label="Longest time allowed" type="number" inputMode="numeric" min={1} step={1} value={amount} onChange={(e) => setAmount(e.target.value)} error={tried ? problems.duration : undefined} />
        <SelectField label="Unit" value={unit} onChange={(e) => setUnit(e.target.value as Unit)}>
          <option value="minutes">minutes</option>
          <option value="hours">hours</option>
          <option value="days">days</option>
        </SelectField>
      </div>

      {github ? (
        <fieldset className={styles.github}>
          <legend>GitHub repository</legend>
          <div className={styles.pair}>
            <TextField label="Owner" value={owner} autoComplete="off" autoCapitalize="none" spellCheck={false} onChange={(e) => setOwner(e.target.value)} hint="The account or organisation, e.g. acme." error={tried ? problems.owner : undefined} />
            <TextField label="Repository" value={repo} autoComplete="off" autoCapitalize="none" spellCheck={false} onChange={(e) => setRepo(e.target.value)} hint="The name only, e.g. billing-api." error={tried ? problems.repo : undefined} />
          </div>
          <SelectField
            label="What people get"
            value={permission}
            onChange={(e) => setPermission(e.target.value)}
            hint="On a repository owned by a personal GitHub account, GitHub gives every collaborator write access whatever you choose. So only “Read and write (push)” is allowed there. Lapse checks this with GitHub when you save."
          >
            {PERMISSIONS.map((p) => (
              <option key={p.value} value={p.value}>
                {p.words} ({p.value}) – {p.detail}
              </option>
            ))}
          </SelectField>
          {config.owner && config.repo ? (
            <>
              <p className={styles.note}>Approved people will get:</p>
              <GithubAccess repo={config} />
            </>
          ) : null}
        </fieldset>
      ) : null}

      {!problems.duration ? <p className={styles.note}>Nobody can ask for more than {formatMinutes(minutes)}.</p> : null}

      <div className={styles.row}>
        <Button type="submit" variant="primary" busy={busy}>
          {editing ? 'Save changes' : 'Add resource'}
        </Button>
        <Button onClick={onCancel} disabled={busy}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
