import { useQuery } from '@tanstack/react-query';

import { apiRequest } from '@/api/client';
import type { GroupListResponse } from '@/api/types';
import { useSignedIn } from '@/hooks/queries/use-signed-in';
import { queryKeys } from '@/query/query-keys';

// Order is undefined server-side (API_CONTRACT §7 #25); screens sort what they show.
export function useGroups(archived = false) {
  const signedIn = useSignedIn();
  return useQuery({
    queryKey: queryKeys.groups(archived),
    queryFn: ({ signal }) => apiRequest<GroupListResponse>(`/api/groups${archived ? '?archived=true' : ''}`, { signal }),
    enabled: signedIn,
  });
}
