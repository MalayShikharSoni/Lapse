import { useEffect, useState } from 'react';
import { serverNow } from '../api/client';

/** The server's current time in ms, ticking every `everyMs`. Used for countdowns and "5 minutes ago". */
export function useNow(everyMs = 1000): number {
  const [now, setNow] = useState(serverNow);
  useEffect(() => {
    setNow(serverNow());
    const timer = setInterval(() => setNow(serverNow()), everyMs);
    return () => clearInterval(timer);
  }, [everyMs]);
  return now;
}
