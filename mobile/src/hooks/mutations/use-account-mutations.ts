import { useMutation, useQueryClient } from '@tanstack/react-query';

import { apiRequest } from '@/api/client';
import type { RevokeAllSessionsResponse, UpdateMeRequest, UpdateMeResponse } from '@/api/types';
import { useAuth } from '@/auth/auth-context';
import { invalidateAfter } from '@/query/invalidate';
import { queryKeys } from '@/query/query-keys';

export function useUpdateMe() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: UpdateMeRequest) => apiRequest<UpdateMeResponse>('/api/me', { method: 'PUT', body: input }),
    onSuccess: (profile) => {
      // The access token keeps the old name until its next refresh, so the response is the source of truth.
      queryClient.setQueryData(queryKeys.me, profile);
      void invalidateAfter(queryClient, { type: 'profileUpdated' });
    },
  });
}

// Revokes every install, this one included; then this device signs out locally as usual.
export function useSignOutEverywhere() {
  const { signOut } = useAuth();
  return useMutation({
    mutationFn: () => apiRequest<RevokeAllSessionsResponse>('/api/mobile/auth/sessions', { method: 'DELETE' }),
    onSuccess: () => signOut(),
  });
}
