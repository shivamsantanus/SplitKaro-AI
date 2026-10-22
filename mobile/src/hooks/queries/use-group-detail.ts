import { keepPreviousData, useInfiniteQuery, useQuery } from '@tanstack/react-query';

import { ApiError, apiRequest } from '@/api/client';
import type { GroupFeedPage, GroupSummaryResponse, SoloGroupId } from '@/api/types';
import { useSignedIn } from '@/hooks/queries/use-signed-in';
import { queryKeys } from '@/query/query-keys';

const FEED_PAGE_SIZE = 30;

// Detail answers 403 for a missing, deleted or left group, and some writes answer 404
// `Group not found`; both mean "gone or not yours" (API_CONTRACT §7 #23).
export function isGroupGone(error: unknown) {
  return error instanceof ApiError && (error.status === 403 || error.status === 404);
}

// Header, members, balances and the Insights numbers, without the expense list (Q20).
export function useGroupSummary(groupId: string | SoloGroupId) {
  const signedIn = useSignedIn();
  return useQuery({
    queryKey: queryKeys.groupSummary(groupId),
    queryFn: ({ signal }) =>
      apiRequest<GroupSummaryResponse>(`/api/groups/${encodeURIComponent(groupId)}/summary`, { signal }),
    enabled: signedIn && !!groupId,
    // Keeps the last data on screen during a background refetch, as the web does (no skeleton flash).
    placeholderData: keepPreviousData,
  });
}

// Expenses and settlements merged newest first, one keyset page at a time.
export function useGroupFeed(groupId: string | SoloGroupId) {
  const signedIn = useSignedIn();
  return useInfiniteQuery({
    queryKey: queryKeys.groupFeed(groupId),
    queryFn: ({ pageParam, signal }) => {
      const params = new URLSearchParams({ limit: String(FEED_PAGE_SIZE) });
      if (pageParam) params.set('cursor', pageParam);
      return apiRequest<GroupFeedPage>(`/api/groups/${encodeURIComponent(groupId)}/feed?${params}`, { signal });
    },
    initialPageParam: null as string | null,
    getNextPageParam: (lastPage) => lastPage.nextCursor,
    enabled: signedIn && !!groupId,
  });
}
