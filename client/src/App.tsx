import { useEffect, useState } from 'react';
import { Route, Routes } from 'react-router-dom';
import styles from './App.module.css';

type HealthState = 'checking' | 'ok' | 'down';

function Home() {
  const [health, setHealth] = useState<HealthState>('checking');

  useEffect(() => {
    let cancelled = false;
    fetch('/api/health')
      .then((res) => (res.ok ? 'ok' : 'down'))
      .catch(() => 'down')
      .then((state) => {
        if (!cancelled) setHealth(state as HealthState);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <main className={styles.page}>
      <h1>Lapse</h1>
      <p>Temporary access, approved and expired automatically.</p>
      <p className={styles.status} data-state={health}>
        API: {health}
      </p>
    </main>
  );
}

export default function App() {
  return (
    <Routes>
      <Route path="*" element={<Home />} />
    </Routes>
  );
}
