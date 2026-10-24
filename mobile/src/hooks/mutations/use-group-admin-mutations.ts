import { useMutation, useQueryClient } from '@tanstack/react-query';

import { apiRequest } from '@/api/client';
import type {
  DeleteGroupResponse,
  GroupRole,
  RemoveMemberResponse,
  UpdateGroupRequest,
  UpdateGroupResponse,
  UpdateMemberRoleResponse,
} from '@/api/types';
import { invalidateAfter } from '@/query/invalidate';

const enc = encodeURIComponent;

// Rename and archive. Admins only; the server answers 403 to anyone else.
export function useUpdateGroup(groupId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: UpdateGroupRequest) =>
      apiRequest<UpdateGroupResponse>(`/api/groups/${enc(groupId)}`, { method: 'PUT', body: input }),
    onSuccess: (_data, input) => {
      void invalidateAfter(queryClient, input.isArchived === undefined ? { type: 'groupUpdated', groupId } : { type: 'groupArchived', groupId });
    },
  });
}

export function useDeleteGroup(groupId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => apiRequest<DeleteGroupResponse>(`/api/groups/${enc(groupId)}`, { method: 'DELETE' }),
    onSuccess: () => {
      void invalidateAfter(queryClient, { type: 'groupRemoved', groupId });
    },
  });
}

export function useSetMemberRole(groupId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ memberId, role }: { memberId: string; role: GroupRole }) =>
      apiRequest<UpdateMemberRoleResponse>(`/api/groups/${enc(groupId)}/members/${enc(memberId)}`, {
        method: 'PATCH',
        body: { role },
      }),
    // A refusal can mean the shown roles are stale: refetch either way.
    onSettled: () => void invalidateAfter(queryClient, { type: 'roleChanged', groupId }),
  });
}

export function useRemoveMember(groupId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (memberId: string) =>
      apiRequest<RemoveMemberResponse>(`/api/groups/${enc(groupId)}/members/${enc(memberId)}`, { method: 'DELETE' }),
    onSettled: () => void invalidateAfter(queryClient, { type: 'memberRemoved', groupId }),
  });
}
