import { useQueryClient } from '@tanstack/react-query';
import { createContext, use, useEffect, useState, type ReactNode } from 'react';

import { restoreSession, signInWithDevLogin, signOut, subscribeToSession } from '@/api/client';

export type AuthStatus = 'loading' | 'signedOut' | 'signedIn';

type AuthContextValue = {
  status: AuthStatus;
  signInWithDev: (email: string, password: string) => Promise<void>;
  signOut: () => Promise<void>;
};

const AuthContext = createContext<AuthContextValue | null>(null);

async function signInWithDev(email: string, password: string) {
  await signInWithDevLogin(email, password);
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient();
  const [status, setStatus] = useState<AuthStatus>('loading');

  useEffect(() => {
    let cancelled = false;
    const unsubscribe = subscribeToSession((signedIn) => {
      // Drop every cached response so the next user never sees the previous one's data.
      if (!signedIn) queryClient.clear();
      setStatus(signedIn ? 'signedIn' : 'signedOut');
    });

    (async () => {
      const signedIn = await restoreSession();
      if (!cancelled) setStatus(signedIn ? 'signedIn' : 'signedOut');
    })();

    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [queryClient]);

  return <AuthContext value={{ status, signInWithDev, signOut }}>{children}</AuthContext>;
}

export function useAuth() {
  const value = use(AuthContext);
  if (!value) throw new Error('useAuth must be used inside AuthProvider');
  return value;
}
