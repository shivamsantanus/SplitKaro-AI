import { useQuery } from '@tanstack/react-query';

import { apiRequest } from '@/api/client';
import type { MemberBalancesResponse } from '@/api/types';
import { useSignedIn } from '@/hooks/queries/use-signed-in';
import { queryKeys } from '@/query/query-keys';

// memberId is a userId (API_CONTRACT §7 #22).
export function useMemberBalances(groupId: string | null, memberId: string | null) {
  const signedIn = useSignedIn();
  return useQuery({
    queryKey: queryKeys.memberBalances(groupId ?? '', memberId ?? ''),
    queryFn: ({ signal }) =>
      apiRequest<MemberBalancesResponse>(
        `/api/groups/${encodeURIComponent(groupId ?? '')}/members/${encodeURIComponent(memberId ?? '')}/balances`,
        { signal },
      ),
    enabled: signedIn && !!groupId && !!memberId,
  });
}
