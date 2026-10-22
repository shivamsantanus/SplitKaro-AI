import { useQuery } from '@tanstack/react-query';

import { apiRequest } from '@/api/client';
import type { SoloGuestsResponse } from '@/api/types';
import { useSignedIn } from '@/hooks/queries/use-signed-in';
import { queryKeys } from '@/query/query-keys';

export function useSoloGuests(enabled = true) {
  const signedIn = useSignedIn();
  return useQuery({
    queryKey: queryKeys.soloGuests,
    queryFn: ({ signal }) => apiRequest<SoloGuestsResponse>('/api/solo/guests', { signal }),
    enabled: signedIn && enabled,
  });
}
