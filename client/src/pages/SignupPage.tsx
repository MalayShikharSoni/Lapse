import { useState, type FormEvent } from 'react';
import { Link, Navigate } from 'react-router-dom';
import { useAuth } from '../auth/AuthContext';
import { Button } from '../components/Button';
import { TextField } from '../components/Field';
import { Banner } from '../components/States';
import { friendlyError } from '../lib/errors';
import styles from './AuthPage.module.css';

export function SignupPage() {
  const { user, signUp } = useAuth();
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  if (user) return <Navigate to="/requests" replace />;

  const tooShort = password.length > 0 && password.length < 8;

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(undefined);
    try {
      await signUp(name.trim(), email.trim(), password);
    } catch (err) {
      setError(friendlyError(err));
      setBusy(false);
    }
  }

  return (
    <div className={styles.wrap}>
      <h1 className={styles.brand}>Lapse</h1>
      <p className={styles.tagline}>Make an account to ask for temporary access.</p>
      <form className={styles.card} onSubmit={(e) => void submit(e)} noValidate>
        <h2>Create your account</h2>
        {error ? <Banner tone="danger">{error}</Banner> : null}
        <TextField label="Your name" autoComplete="name" required value={name} onChange={(e) => setName(e.target.value)} />
        <TextField label="Email" type="email" autoComplete="email" inputMode="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
        <TextField
          label="Password"
          type="password"
          autoComplete="new-password"
          required
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          hint="At least 8 characters."
          error={tooShort ? 'That is too short. Use at least 8 characters.' : undefined}
        />
        <Button type="submit" variant="primary" busy={busy} disabled={!name.trim() || !email.trim() || password.length < 8}>
          Create account
        </Button>
      </form>
      <p className={styles.switch}>
        Already have an account? <Link to="/login">Sign in</Link>
      </p>
    </div>
  );
}
