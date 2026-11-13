import { useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';

import { useAuth } from '@/auth/auth-context';
import { startRealtime } from '@/realtime/connection';

// Mounted once in the signed-in stack: keeps the event stream open while the app is in use.
export function RealtimeConnection() {
  const queryClient = useQueryClient();
  const { status, signOut } = useAuth();
  const signedIn = status === 'signedIn';

  useEffect(() => {
    if (!signedIn) return;
    // reauth "gone": the account was deleted (on another device or the website), so sign out and say why.
    return startRealtime(queryClient, () => void signOut({ accountDeleted: true }).catch(() => {}));
  }, [signedIn, queryClient, signOut]);

  return null;
}
