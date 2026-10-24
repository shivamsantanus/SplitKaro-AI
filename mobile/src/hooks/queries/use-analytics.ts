import { useQuery } from '@tanstack/react-query';

import { apiRequest } from '@/api/client';
import type { AnalyticsOverview, GroupAnalytics } from '@/api/types';
import { useSignedIn } from '@/hooks/queries/use-signed-in';
import { queryKeys } from '@/query/query-keys';

// Same 60 s staleTime as the web's analytics queries.
export function useOverview() {
  const signedIn = useSignedIn();
  return useQuery({
    queryKey: queryKeys.overview,
    // Q15: the device's month, read at fetch time, so "this month" turns over at local midnight, not the server's.
    queryFn: ({ signal }) => {
      const now = new Date();
      return apiRequest<AnalyticsOverview>(`/api/analytics/overview?month=${now.getMonth() + 1}&year=${now.getFullYear()}`, {
        signal,
      });
    },
    enabled: signedIn,
    staleTime: 60_000,
  });
}

export function useGroupAnalytics(enabled = true) {
  const signedIn = useSignedIn();
  return useQuery({
    queryKey: queryKeys.groupAnalytics,
    queryFn: ({ signal }) => apiRequest<GroupAnalytics>('/api/analytics/groups', { signal }),
    enabled: signedIn && enabled,
    staleTime: 60_000,
  });
}
