import { useQuery } from '@tanstack/react-query';

import { apiRequest } from '@/api/client';
import type { MeProfile } from '@/api/types';
import { useSignedIn } from '@/hooks/queries/use-signed-in';
import { queryKeys } from '@/query/query-keys';

export function useMe() {
  const signedIn = useSignedIn();
  return useQuery({
    queryKey: queryKeys.me,
    queryFn: ({ signal }) => apiRequest<MeProfile>('/api/me', { signal, signOutIfUserMissing: true }),
    enabled: signedIn,
  });
}
