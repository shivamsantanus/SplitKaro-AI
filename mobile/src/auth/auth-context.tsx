import { onlineManager, useQueryClient } from '@tanstack/react-query';
import { createContext, use, useCallback, useEffect, useState, type ReactNode } from 'react';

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

// Shown once on the login screen after a sign-out the user should be told about.
export type SignOutNotice = 'accountDeleted';

type SignOutOptions = { accountDeleted?: boolean };

type AuthContextValue = {
  status: AuthStatus;
  notice: SignOutNotice | null;
  signInWithDev: (email: string, password: string) => Promise<void>;
  // Resolves 'cancelled' when the user backs out of Google's account picker.
  signInWithGoogle: () => Promise<'signedIn' | 'cancelled'>;
  signOut: (options?: SignOutOptions) => Promise<void>;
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

async function endAppSession({ accountDeleted = false }: SignOutOptions) {
  // A deleted account has no sessions left on the server, so this only clears the device.
  await signOutOfApp({ serverRevoked: accountDeleted });
  // So a shared phone doesn't offer the previous user's Google account first.
  await forgetGoogleAccount();
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient();
  const [status, setStatus] = useState<AuthStatus>('loading');
  const [notice, setNotice] = useState<SignOutNotice | null>(null);

  // Stable identity: the realtime connection restarts whenever it changes.
  const signOut = useCallback(async (options: SignOutOptions = {}) => {
    // Set before the session ends, so the login screen opens with the notice already there.
    if (options.accountDeleted) setNotice('accountDeleted');
    await endAppSession(options);
  }, []);

  useEffect(() => {
    let cancelled = false;
    const unsubscribe = subscribeToSession((signedIn) => {
      // Drop every cached response so the next user never sees the previous one's data.
      if (!signedIn) queryClient.clear();
      else setNotice(null);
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

  return <AuthContext value={{ status, notice, signInWithDev, signInWithGoogle, signOut }}>{children}</AuthContext>;
}

export function useAuth() {
  const value = use(AuthContext);
  if (!value) throw new Error('useAuth must be used inside AuthProvider');
  return value;
}
