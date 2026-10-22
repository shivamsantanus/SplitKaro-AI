import { useQuery } from '@tanstack/react-query';

import { apiRequest } from '@/api/client';
import type { FriendsResponse } from '@/api/types';
import { useSignedIn } from '@/hooks/queries/use-signed-in';
import { queryKeys } from '@/query/query-keys';

export function useFriends(enabled = true) {
  const signedIn = useSignedIn();
  return useQuery({
    queryKey: queryKeys.friends,
    queryFn: ({ signal }) => apiRequest<FriendsResponse>('/api/friends', { signal }),
    enabled: signedIn && enabled,
    // Same as the web: the list changes only when people are added.
    staleTime: 60_000,
  });
}
