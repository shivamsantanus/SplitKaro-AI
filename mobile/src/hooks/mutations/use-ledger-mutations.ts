import { useMutation, useQueryClient, type MutateOptions } from '@tanstack/react-query';
import { useCallback, useRef } from 'react';

import { ApiError, apiRequest, newIdempotencyKey } from '@/api/client';
import type {
  AddGuestsResponse,
  AddMembersResponse,
  CreateExpenseResponse,
  CreateGroupResponse,
  CreateSettlementResponse,
  CreateSoloGuestResponse,
  ExpenseInput,
  ExpenseUpdateInput,
  GroupParseResponse,
  LeaveGroupResponse,
  MessageResponse,
  SoloGroupId,
  UpdateExpenseResponse,
} from '@/api/types';
import { useSubmitKey } from '@/hooks/use-submit-key';
import { invalidateAfter } from '@/query/invalidate';

export const SOLO_GROUP_ID: SoloGroupId = 'solo-transactions';

const enc = encodeURIComponent;

// A retried DELETE whose first attempt landed answers 404: the row is gone, which is what was asked.
async function deleteAllowingGone(url: string, goneMessage: string) {
  try {
    await apiRequest<MessageResponse>(url, { method: 'DELETE' });
  } catch (error) {
    if (error instanceof ApiError && error.status === 404 && error.message === goneMessage) return;
    throw error;
  }
}

// Refetches are started, not awaited: a save ends (and its form closes) when the server confirms it, not when every
// affected list has reloaded, which can take several requests.
export function useKeyedCreate<Input, Output>(send: (input: Input, idempotencyKey: string) => Promise<Output>, after: (input: Input) => Promise<unknown>) {
  const key = useSubmitKey();
  // isPending is a render snapshot, so two taps in one frame (or Enter plus the button) would both get through.
  const inFlight = useRef(false);
  const mutation = useMutation({
    mutationFn: (input: Input) => send(input, key.current()),
    onSuccess: (_data, input) => {
      key.reset();
      void after(input);
    },
    // KEY_REUSED means an earlier attempt with this key was saved (its response was lost): show it (API_CONTRACT §1.10).
    onError: (error, input) => {
      if (error instanceof ApiError && error.code === 'IDEMPOTENCY_KEY_REUSED') void after(input);
    },
    onSettled: () => {
      inFlight.current = false;
    },
  });
  const { mutate: run } = mutation;
  const mutate = useCallback(
    (input: Input, options?: MutateOptions<Output, Error, Input>) => {
      if (inFlight.current) return;
      inFlight.current = true;
      run(input, options);
    },
    [run],
  );
  return { ...mutation, mutate };
}

export function useCreateGroup() {
  const queryClient = useQueryClient();
  return useKeyedCreate(
    (name: string, idempotencyKey) =>
      apiRequest<CreateGroupResponse>('/api/groups', { method: 'POST', body: { name }, idempotencyKey }),
    () => invalidateAfter(queryClient, { type: 'groupCreated' }),
  );
}

export function useSaveExpense(groupId: string) {
  const queryClient = useQueryClient();
  const solo = groupId === SOLO_GROUP_ID;
  const after = () =>
    invalidateAfter(queryClient, solo ? { type: 'soloExpenseChanged' } : { type: 'groupExpenseChanged', groupId });
  const create = useKeyedCreate(
    (input: ExpenseInput, idempotencyKey) =>
      apiRequest<CreateExpenseResponse>('/api/expenses', { method: 'POST', body: input, idempotencyKey }),
    after,
  );
  // PUT replaces the row, so a repeat of the same edit is harmless and needs no key.
  const update = useMutation({
    mutationFn: ({ expenseId, input }: { expenseId: string; input: ExpenseUpdateInput }) =>
      apiRequest<UpdateExpenseResponse>(`/api/expenses/${enc(expenseId)}`, { method: 'PUT', body: input }),
    onSuccess: () => {
      void after();
    },
  });
  return { create, update };
}

export function useDeleteExpense(groupId: string) {
  const queryClient = useQueryClient();
  const solo = groupId === SOLO_GROUP_ID;
  return useMutation({
    mutationFn: (expenseId: string) => deleteAllowingGone(`/api/expenses/${enc(expenseId)}`, 'Expense not found'),
    // A refusal (EXPENSE_NOT_YOURS, a former member) can mean the shown permissions are stale: refetch either way.
    onSettled: () =>
      void invalidateAfter(queryClient, solo ? { type: 'soloExpenseChanged' } : { type: 'groupExpenseChanged', groupId }),
  });
}

export type SettlementDraft = { groupId: string; payerId: string; receiverId: string; amount: number };

export function useRecordSettlement(groupId: string) {
  const queryClient = useQueryClient();
  const solo = groupId === SOLO_GROUP_ID;
  return useKeyedCreate(
    ({ payerId, receiverId, amount }: Omit<SettlementDraft, 'groupId'>, idempotencyKey) =>
      apiRequest<CreateSettlementResponse>('/api/settlements', {
        method: 'POST',
        body: { amount, payerId, receiverId, groupId: solo ? null : groupId },
        idempotencyKey,
      }),
    () => invalidateAfter(queryClient, solo ? { type: 'soloSettlement' } : { type: 'groupSettlement', groupId }),
  );
}

export function useUndoSettlement(groupId: string) {
  const queryClient = useQueryClient();
  const solo = groupId === SOLO_GROUP_ID;
  return useMutation({
    mutationFn: (settlementId: string) => deleteAllowingGone(`/api/settlements/${enc(settlementId)}`, 'Payment not found'),
    onSettled: () =>
      void invalidateAfter(queryClient, solo ? { type: 'soloSettlement' } : { type: 'groupSettlement', groupId }),
  });
}

export function useAddMember(groupId: string) {
  const queryClient = useQueryClient();
  return useKeyedCreate(
    (email: string, idempotencyKey) =>
      apiRequest<AddMembersResponse>(`/api/groups/${enc(groupId)}/members`, {
        method: 'POST',
        body: { emails: [email] },
        idempotencyKey,
      }),
    () => invalidateAfter(queryClient, { type: 'membersAdded', groupId }),
  );
}

export function useAddGuest(groupId: string) {
  const queryClient = useQueryClient();
  return useKeyedCreate(
    (name: string, idempotencyKey) =>
      apiRequest<AddGuestsResponse>(`/api/groups/${enc(groupId)}/members/placeholder`, {
        method: 'POST',
        body: { names: [name] },
        idempotencyKey,
      }),
    () => invalidateAfter(queryClient, { type: 'membersAdded', groupId }),
  );
}

// The New Group screen's people: registered ones by email (one all-or-nothing request), then guests by name. Each
// request gets its own key; a failure is returned, not thrown, because the group already exists by then and the
// screen goes to it either way, saying what didn't get added.
export function useAddPeopleToNewGroup() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ groupId, emails, guests }: { groupId: string; emails: string[]; guests: string[] }) => {
      const failures: unknown[] = [];
      if (emails.length > 0) {
        try {
          await apiRequest<AddMembersResponse>(`/api/groups/${enc(groupId)}/members`, {
            method: 'POST',
            body: { emails },
            idempotencyKey: newIdempotencyKey(),
          });
        } catch (error) {
          failures.push(error);
        }
      }
      if (guests.length > 0) {
        try {
          await apiRequest<AddGuestsResponse>(`/api/groups/${enc(groupId)}/members/placeholder`, {
            method: 'POST',
            body: { names: guests },
            idempotencyKey: newIdempotencyKey(),
          });
        } catch (error) {
          failures.push(error);
        }
      }
      return failures;
    },
    onSettled: (_data, _error, { groupId }) => void invalidateAfter(queryClient, { type: 'membersAdded', groupId }),
  });
}

export function useLeaveGroup(groupId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => apiRequest<LeaveGroupResponse>(`/api/groups/${enc(groupId)}/leave`, { method: 'POST' }),
    onSuccess: () => {
      void invalidateAfter(queryClient, { type: 'groupRemoved', groupId });
    },
  });
}

export function useCreateSoloGuest() {
  const queryClient = useQueryClient();
  return useKeyedCreate(
    (name: string, idempotencyKey) =>
      apiRequest<CreateSoloGuestResponse>('/api/solo/guests', { method: 'POST', body: { name }, idempotencyKey }),
    () => invalidateAfter(queryClient, { type: 'soloGuestCreated' }),
  );
}

// A draft only (API_CONTRACT §2.2C): nothing is saved until the user reviews it and taps save.
export function useParseExpense(groupId: string) {
  return useMutation({
    mutationFn: (message: string) =>
      apiRequest<GroupParseResponse>(`/api/groups/${enc(groupId)}/parse`, { method: 'POST', body: { message } }),
  });
}
