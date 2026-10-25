import { onlineManager, useQueryClient } from '@tanstack/react-query';
import { createContext, use, useEffect, useState, type ReactNode } from 'react';

import {
  fetchGoogleSignInNonce,
  restoreSession,
  retryPendingRevokes,
  signInWithDevLogin,
  signInWithGoogleIdToken,
  signOut as signOutOfApp,
  subscribeToSession,
} from '@/api/client';
import { forgetGoogleAccount, getGoogleIdToken } from '@/auth/google-sign-in';

export type AuthStatus = 'loading' | 'signedOut' | 'signedIn';

type AuthContextValue = {
  status: AuthStatus;
  signInWithDev: (email: string, password: string) => Promise<void>;
  // Resolves 'cancelled' when the user backs out of Google's account picker.
  signInWithGoogle: () => Promise<'signedIn' | 'cancelled'>;
  signOut: () => Promise<void>;
};

const AuthContext = createContext<AuthContextValue | null>(null);

async function signInWithDev(email: string, password: string) {
  await signInWithDevLogin(email, password);
}

async function signInWithGoogle(): Promise<'signedIn' | 'cancelled'> {
  const idToken = await getGoogleIdToken(fetchGoogleSignInNonce);
  if (idToken === null) return 'cancelled';
  await signInWithGoogleIdToken(idToken);
  return 'signedIn';
}

async function signOut() {
  await signOutOfApp();
  // So a shared phone doesn't offer the previous user's Google account first.
  await forgetGoogleAccount();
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
      void retryPendingRevokes();
    })();
    const unsubscribeOnline = onlineManager.subscribe((online) => {
      if (online) void retryPendingRevokes();
    });

    return () => {
      cancelled = true;
      unsubscribe();
      unsubscribeOnline();
    };
  }, [queryClient]);

  return <AuthContext value={{ status, signInWithDev, signInWithGoogle, signOut }}>{children}</AuthContext>;
}

export function useAuth() {
  const value = use(AuthContext);
  if (!value) throw new Error('useAuth must be used inside AuthProvider');
  return value;
}
