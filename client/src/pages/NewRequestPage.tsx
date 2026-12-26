import { useMemo, useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '../api/client';
import type { RequestDetail, Resource } from '../api/types';
import { useAuth, useUser } from '../auth/AuthContext';
import { Button } from '../components/Button';
import { SelectField, TextArea, TextField } from '../components/Field';
import { Banner, EmptyState, ErrorState, Loading } from '../components/States';
import { useLiveData } from '../hooks/useLiveData';
import { formatMinutes, friendlyError } from '../lib/errors';
import page from './Page.module.css';
import styles from './NewRequestPage.module.css';

type Unit = 'minutes' | 'hours' | 'days';
const UNIT_MINUTES: Record<Unit, number> = { minutes: 1, hours: 60, days: 60 * 24 };
const PRESETS = [15, 60, 240, 60 * 24];
const GITHUB_NAME = /^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/;

const PERMISSION_WORDS: Record<string, string> = {
  pull: 'read-only access',
  triage: 'triage access (manage issues and pull requests)',
  push: 'read and write access',
  maintain: 'maintainer access',
  admin: 'full admin access',
};

/** A number of minutes as the biggest unit that divides it evenly: 120 -> 2 hours. */
function splitMinutes(minutes: number): { amount: string; unit: Unit } {
  if (minutes % UNIT_MINUTES.days === 0) return { amount: String(minutes / UNIT_MINUTES.days), unit: 'days' };
  if (minutes % UNIT_MINUTES.hours === 0) return { amount: String(minutes / UNIT_MINUTES.hours), unit: 'hours' };
  return { amount: String(minutes), unit: 'minutes' };
}

export function NewRequestPage() {
  const user = useUser();
  const { saveGithubUsername } = useAuth();
  const navigate = useNavigate();
  const resources = useLiveData<Resource[]>(
    async (signal) => (await api<{ resources: Resource[] }>('/resources', { signal })).resources.filter((r) => r.isActive),
    () => null,
    'resources',
  );

  const [resourceId, setResourceId] = useState('');
  const [amount, setAmount] = useState('1');
  const [unit, setUnit] = useState<Unit>('hours');
  const [reason, setReason] = useState('');
  const [githubName, setGithubName] = useState(user.githubUsername ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [tried, setTried] = useState(false);

  const resource = useMemo(() => resources.data?.find((r) => r.id === resourceId), [resources.data, resourceId]);
  const minutes = Math.round(Number(amount) * UNIT_MINUTES[unit]);
  const needsGithub = resource?.provider === 'github';
  const githubTrim = githubName.trim();

  const problems = {
    resource: resource ? undefined : 'Choose what you need access to.',
    duration: !Number.isFinite(minutes) || minutes < 1 ? 'Enter how long you need it for.' : resource && minutes > resource.maxDurationMinutes ? `The longest for this is ${formatMinutes(resource.maxDurationMinutes)}.` : undefined,
    reason: reason.trim() ? undefined : 'Tell the approver why you need it.',
    github: needsGithub ? (!githubTrim ? 'Enter your GitHub username so we know who to invite.' : !GITHUB_NAME.test(githubTrim) ? 'That does not look like a GitHub username.' : undefined) : undefined,
  };
  const valid = !problems.resource && !problems.duration && !problems.reason && !problems.github;

  function pick(id: string) {
    setResourceId(id);
    const next = resources.data?.find((r) => r.id === id);
    // Keep the chosen time if it still fits; otherwise fall back to the most this resource allows.
    if (next && minutes > next.maxDurationMinutes) {
      const fit = splitMinutes(Math.min(60, next.maxDurationMinutes));
      setAmount(fit.amount);
      setUnit(fit.unit);
    }
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    setTried(true);
    if (!valid || !resource) return;
    setBusy(true);
    setError(undefined);
    try {
      if (needsGithub && githubTrim !== (user.githubUsername ?? '')) await saveGithubUsername(githubTrim);
      const res = await api<{ request: RequestDetail }>('/requests', {
        method: 'POST',
        body: { resourceId: resource.id, reason: reason.trim(), durationMinutes: minutes },
      });
      navigate(`/requests/${res.request.id}`, { replace: true });
    } catch (err) {
      setError(friendlyError(err));
      setBusy(false);
    }
  }

  if (resources.loading) return <Loading label="Loading what you can ask for…" />;
  if (resources.error || !resources.data) {
    return <ErrorState title="We could not load the list" message={friendlyError(resources.error)} onRetry={resources.reload} />;
  }
  if (resources.data.length === 0) {
    return (
      <EmptyState title="Nothing to ask for yet">
        There is nothing available to request right now. An administrator needs to add something first. Ask them, then check back here.
      </EmptyState>
    );
  }

  return (
    <form className={page.stack} onSubmit={(e) => void submit(e)} noValidate>
      <h1>Ask for access</h1>
      {error ? <Banner tone="danger">{error}</Banner> : null}

      <fieldset className={styles.group}>
        <legend className={styles.legend}>What do you need access to?</legend>
        <div className={styles.choices}>
          {resources.data.map((r) => (
            <label key={r.id} className={`${styles.choice} ${r.id === resourceId ? styles.chosen : ''}`}>
              <input type="radio" name="resource" value={r.id} checked={r.id === resourceId} onChange={() => pick(r.id)} />
              <span className={styles.choiceText}>
                <strong>{r.name}</strong>
                {r.description ? <span className={styles.desc}>{r.description}</span> : null}
                <span className={styles.max}>Up to {formatMinutes(r.maxDurationMinutes)}</span>
              </span>
            </label>
          ))}
        </div>
        {tried && problems.resource ? <p className={styles.problem} role="alert">{problems.resource}</p> : null}
      </fieldset>

      {resource?.provider === 'github' ? (
        <Banner tone="info" title="This is a GitHub repository">
          If it is approved, GitHub sends {PERMISSION_WORDS[resource.providerConfig.permission ?? ''] ?? 'access'} to{' '}
          <strong>
            {resource.providerConfig.owner}/{resource.providerConfig.repo}
          </strong>{' '}
          as an invitation. You need to accept it. Your time starts when you do.
        </Banner>
      ) : null}

      {needsGithub ? (
        <TextField
          label="Your GitHub username"
          value={githubName}
          onChange={(e) => setGithubName(e.target.value)}
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          hint="The account that receives the invitation."
          error={tried ? problems.github : undefined}
        />
      ) : null}

      <fieldset className={styles.group}>
        <legend className={styles.legend}>How long do you need it?</legend>
        <div className={styles.presets}>
          {PRESETS.filter((p) => !resource || p <= resource.maxDurationMinutes).map((p) => (
            <button
              key={p}
              type="button"
              className={p === minutes ? styles.presetOn : styles.preset}
              aria-pressed={p === minutes}
              onClick={() => {
                const parts = splitMinutes(p);
                setAmount(parts.amount);
                setUnit(parts.unit);
              }}
            >
              {formatMinutes(p)}
            </button>
          ))}
        </div>
        <div className={styles.duration}>
          <TextField label="Amount" type="number" inputMode="numeric" min={1} step={1} value={amount} onChange={(e) => setAmount(e.target.value)} />
          <SelectField label="Unit" value={unit} onChange={(e) => setUnit(e.target.value as Unit)}>
            <option value="minutes">minutes</option>
            <option value="hours">hours</option>
            <option value="days">days</option>
          </SelectField>
        </div>
        {tried && problems.duration ? <p className={styles.problem} role="alert">{problems.duration}</p> : null}
        {!problems.duration && resource ? <p className={styles.note}>Access ends by itself after {formatMinutes(minutes)}.</p> : null}
      </fieldset>

      <TextArea
        label="Why do you need it?"
        value={reason}
        maxLength={1000}
        onChange={(e) => setReason(e.target.value)}
        hint="The approver reads this, so be specific. For example, the ticket or the problem you are fixing."
        error={tried ? problems.reason : undefined}
      />

      <Button type="submit" variant="primary" busy={busy}>
        Send request
      </Button>
    </form>
  );
}
