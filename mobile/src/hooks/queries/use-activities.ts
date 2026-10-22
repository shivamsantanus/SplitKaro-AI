import { useQuery } from '@tanstack/react-query';

import { apiRequest } from '@/api/client';
import type { ActivitiesResponse } from '@/api/types';
import { useSignedIn } from '@/hooks/queries/use-signed-in';
import { queryKeys } from '@/query/query-keys';

export function useActivities(enabled = true) {
  const signedIn = useSignedIn();
  return useQuery({
    queryKey: queryKeys.activities,
    queryFn: ({ signal }) => apiRequest<ActivitiesResponse>('/api/activities', { signal }),
    enabled: signedIn && enabled,
  });
}
