import { useCallback, useEffect, useRef, useState } from 'react';
import { startPoller } from '../lib/poller';

interface State<T> {
  data: T | undefined;
  error: unknown;
  /** The very first load, before there is anything to show. */
  loading: boolean;
  /** There is data on screen, but the last refresh failed, so it may be out of date. */
  refreshFailed: boolean;
}

export interface Live<T> extends State<T> {
  /** Look again now. */
  reload: () => void;
  /** Put newer data in at once (for example the answer to a button press). */
  setData: (data: T) => void;
}

/**
 * Loads something, then keeps it fresh (see `startPoller`). `nextDelayMs` says how long to wait
 * before looking again, or null once nothing more can change. Changing `key` looks again.
 */
export function useLiveData<T>(
  load: (signal: AbortSignal) => Promise<T>,
  nextDelayMs: (data: T) => number | null,
  key: unknown,
): Live<T> {
  const [state, setState] = useState<State<T>>({ data: undefined, error: undefined, loading: true, refreshFailed: false });
  const [version, setVersion] = useState(0);
  const loadRef = useRef(load);
  const delayRef = useRef(nextDelayMs);
  loadRef.current = load;
  delayRef.current = nextDelayMs;

  useEffect(() => {
    const poller = startPoller<T>({
      load: (signal) => loadRef.current(signal),
      nextDelayMs: (data) => delayRef.current(data),
      onData: (data) => setState({ data, error: undefined, loading: false, refreshFailed: false }),
      onFailure: (error, hadData) =>
        setState((s) => (hadData ? { ...s, loading: false, refreshFailed: true } : { data: undefined, error, loading: false, refreshFailed: false })),
      isHidden: () => document.hidden,
      onBecameVisible: (callback) => {
        document.addEventListener('visibilitychange', callback);
        return () => document.removeEventListener('visibilitychange', callback);
      },
    });
    return () => poller.stop();
  }, [key, version]);

  const reload = useCallback(() => {
    setState((s) => (s.data === undefined ? { ...s, loading: true, error: undefined } : s));
    setVersion((v) => v + 1);
  }, []);
  const setData = useCallback((data: T) => {
    setState({ data, error: undefined, loading: false, refreshFailed: false });
    setVersion((v) => v + 1); // restart the schedule from the new state
  }, []);

  return { ...state, reload, setData };
}
