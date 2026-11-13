import { useMutation, useQueryClient } from '@tanstack/react-query';

import { ApiError, apiRequest } from '@/api/client';
import type { MessageResponse, RevokeAllSessionsResponse, UpdateMeRequest, UpdateMeResponse } from '@/api/types';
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

// DELETE /api/me's 409 ACCOUNT_UNSETTLED: what still has to be settled before the account can go.
export type AccountUnsettled = {
  groups: { id: string; name: string; isMember: boolean }[];
  hasIndividualBalances: boolean;
};

// Read defensively: an older or newer server may send less, and nothing here may crash the Me tab.
export function accountUnsettled(error: unknown): AccountUnsettled | null {
  if (!(error instanceof ApiError) || error.status !== 409 || error.code !== 'ACCOUNT_UNSETTLED') return null;
  const groups: unknown[] = Array.isArray(error.body?.groups) ? error.body.groups : [];
  return {
    groups: groups.flatMap((group) => {
      const { id, name, isMember } = (group ?? {}) as Record<string, unknown>;
      // isMember false: a group the user left whose ledger still has their balance; its detail is 403 for them.
      return typeof id === 'string' && id && typeof name === 'string' ? [{ id, name, isMember: isMember !== false }] : [];
    }),
    hasIndividualBalances: error.body?.hasIndividualBalances === true,
  };
}

// The server refuses while any balance is open (409, nothing deleted). On success it has already ended every
// session, so this device signs out locally only: no logout call, and nothing queued for a later revoke.
export function useDeleteAccount() {
  const { signOut } = useAuth();
  return useMutation({
    mutationFn: () => apiRequest<MessageResponse>('/api/me', { method: 'DELETE', body: { confirm: true } }),
    // Offline it fails at once with a message, instead of pausing and deleting the account whenever the phone reconnects.
    networkMode: 'always',
    onSuccess: () => signOut({ accountDeleted: true }),
    onError: async (error) => {
      if (!(error instanceof ApiError)) return;
      // The session is valid but its user no longer exists: the account is already gone.
      if (error.status === 404 && error.message === 'User not found') await signOut({ accountDeleted: true });
      // Still rejected after the client's refresh-and-retry: this session is dead, so finish signing out here.
      else if (error.status === 401) await signOut();
    },
  });
}
