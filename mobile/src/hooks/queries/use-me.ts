import { useQuery } from '@tanstack/react-query';

import { apiRequest } from '@/api/client';
import type { MeProfile } from '@/api/types';
import { useAuth } from '@/auth/auth-context';

export const meQueryKey = ['me'] as const;

export function useMe() {
  const { status } = useAuth();
  return useQuery({
    queryKey: meQueryKey,
    queryFn: ({ signal }) => apiRequest<MeProfile>('/api/me', { signal, signOutIfUserMissing: true }),
    // The screen stays mounted for a frame after sign-out; don't refetch into a dead session.
    enabled: status === 'signedIn',
  });
}
