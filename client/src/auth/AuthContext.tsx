import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { api, ApiError, setSignedOutHandler } from '../api/client';
import type { User } from '../api/types';

interface Auth {
  /** undefined while we are still finding out whether anyone is signed in. */
  user: User | null | undefined;
  signIn: (email: string, password: string) => Promise<void>;
  signUp: (name: string, email: string, password: string) => Promise<void>;
  signOut: () => Promise<void>;
  /** Saves the person's GitHub username (an empty string clears it). */
  saveGithubUsername: (githubUsername: string) => Promise<void>;
}

const AuthContext = createContext<Auth | undefined>(undefined);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null | undefined>(undefined);

  useEffect(() => {
    const controller = new AbortController();
    api<{ user: User }>('/auth/me', { signal: controller.signal, allowUnauthenticated: true })
      .then((res) => setUser(res.user))
      .catch((err: unknown) => {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        // Not signed in, or the server is unreachable: either way the sign-in page is the right place.
        setUser(null);
      });
    return () => controller.abort();
  }, []);

  // Any 401 later on (the session ended, or the account was turned off) returns the person to sign in.
  useEffect(() => {
    setSignedOutHandler(() => setUser((current) => (current ? null : current)));
    return () => setSignedOutHandler(undefined);
  }, []);

  const signIn = useCallback(async (email: string, password: string) => {
    const res = await api<{ user: User }>('/auth/login', { method: 'POST', body: { email, password }, allowUnauthenticated: true });
    setUser(res.user);
  }, []);

  const signUp = useCallback(async (name: string, email: string, password: string) => {
    const res = await api<{ user: User }>('/auth/signup', { method: 'POST', body: { name, email, password }, allowUnauthenticated: true });
    setUser(res.user);
  }, []);

  const signOut = useCallback(async () => {
    try {
      await api('/auth/logout', { method: 'POST', allowUnauthenticated: true });
    } catch (err) {
      if (!(err instanceof ApiError)) throw err;
    }
    setUser(null);
  }, []);

  const saveGithubUsername = useCallback(async (githubUsername: string) => {
    const res = await api<{ user: User }>('/users/me', { method: 'PATCH', body: { githubUsername } });
    setUser(res.user);
  }, []);

  const value = useMemo(() => ({ user, signIn, signUp, signOut, saveGithubUsername }), [user, signIn, signUp, signOut, saveGithubUsername]);
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): Auth {
  const value = useContext(AuthContext);
  if (!value) throw new Error('useAuth must be used inside AuthProvider');
  return value;
}

/** For pages that only exist when signed in. */
export function useUser(): User {
  const { user } = useAuth();
  if (!user) throw new Error('useUser must be used on a signed-in page');
  return user;
}
