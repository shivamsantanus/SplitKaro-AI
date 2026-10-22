import { keepPreviousData, useQuery } from '@tanstack/react-query';

import { ApiError, apiRequest } from '@/api/client';
import type { GroupDetailResponse, SoloGroupId } from '@/api/types';
import { useSignedIn } from '@/hooks/queries/use-signed-in';
import { queryKeys } from '@/query/query-keys';

// Detail answers 403 for a missing, deleted or left group, and some writes answer 404
// `Group not found`; both mean "gone or not yours" (API_CONTRACT §7 #23).
export function isGroupGone(error: unknown) {
  return error instanceof ApiError && (error.status === 403 || error.status === 404);
}

export function useGroupDetail(groupId: string | SoloGroupId | null) {
  const signedIn = useSignedIn();
  return useQuery({
    queryKey: queryKeys.group(groupId ?? ''),
    queryFn: ({ signal }) =>
      apiRequest<GroupDetailResponse>(`/api/groups/${encodeURIComponent(groupId ?? '')}`, { signal }),
    enabled: signedIn && !!groupId,
    // Keeps the last data on screen during a background refetch, as the web does (no skeleton flash).
    placeholderData: keepPreviousData,
  });
}
