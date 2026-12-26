import { useState, type FormEvent } from 'react';
import { Link, Navigate, useLocation } from 'react-router-dom';
import { useAuth } from '../auth/AuthContext';
import { Button } from '../components/Button';
import { TextField } from '../components/Field';
import { Banner } from '../components/States';
import { friendlyError } from '../lib/errors';
import styles from './AuthPage.module.css';

export function LoginPage() {
  const { user, signIn } = useAuth();
  const location = useLocation();
  const from = (location.state as { from?: string } | null)?.from ?? '/requests';
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  if (user) return <Navigate to={from} replace />;

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(undefined);
    try {
      await signIn(email.trim(), password);
    } catch (err) {
      setError(friendlyError(err));
      setBusy(false);
    }
  }

  return (
    <div className={styles.wrap}>
      <h1 className={styles.brand}>Lapse</h1>
      <p className={styles.tagline}>Temporary access, approved and removed automatically.</p>
      <form className={styles.card} onSubmit={(e) => void submit(e)} noValidate>
        <h2>Sign in</h2>
        {error ? <Banner tone="danger">{error}</Banner> : null}
        <TextField label="Email" type="email" autoComplete="email" inputMode="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
        <TextField label="Password" type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
        <Button type="submit" variant="primary" busy={busy} disabled={!email.trim() || !password}>
          Sign in
        </Button>
      </form>
      <p className={styles.switch}>
        New here? <Link to="/signup">Create an account</Link>
      </p>
    </div>
  );
}
