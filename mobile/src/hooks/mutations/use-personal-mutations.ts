import { useMutation, useQueryClient } from '@tanstack/react-query';

import { ApiError, apiRequest } from '@/api/client';
import type {
  BatchCreatePersonalTransactionsResponse,
  CreatePersonalTransactionResponse,
  MessageResponse,
  PersonalParseResponse,
  PersonalTransactionInput,
  PersonalTransactionUpdateInput,
  UpdatePersonalTransactionResponse,
} from '@/api/types';
import { useKeyedCreate } from '@/hooks/mutations/use-ledger-mutations';
import { invalidateAfter } from '@/query/invalidate';

const enc = encodeURIComponent;

export function useSavePersonalTransaction() {
  const queryClient = useQueryClient();
  const after = () => invalidateAfter(queryClient, { type: 'personalChanged' });
  const create = useKeyedCreate(
    (input: PersonalTransactionInput, idempotencyKey) =>
      apiRequest<CreatePersonalTransactionResponse>('/api/personal/transactions', { method: 'POST', body: input, idempotencyKey }),
    after,
  );
  // PUT replaces the row, so a repeat of the same edit is harmless and needs no key.
  const update = useMutation({
    mutationFn: ({ id, input }: { id: string; input: PersonalTransactionUpdateInput }) =>
      apiRequest<UpdatePersonalTransactionResponse>(`/api/personal/transactions/${enc(id)}`, { method: 'PUT', body: input }),
    onSuccess: () => {
      void after();
    },
  });
  return { create, update };
}

export function useDeletePersonalTransaction() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (id: string) => {
      try {
        await apiRequest<MessageResponse>(`/api/personal/transactions/${enc(id)}`, { method: 'DELETE' });
      } catch (error) {
        // A retried DELETE whose first attempt landed: the row is gone, which is what was asked.
        if (error instanceof ApiError && error.status === 404 && error.message === 'Transaction not found') return;
        throw error;
      }
    },
    onSettled: () => void invalidateAfter(queryClient, { type: 'personalChanged' }),
  });
}

// All or nothing on the server (API_CONTRACT §2.2F): one key for the whole reviewed list.
export function useBatchCreatePersonal() {
  const queryClient = useQueryClient();
  return useKeyedCreate(
    (expenses: PersonalTransactionInput[], idempotencyKey) =>
      apiRequest<BatchCreatePersonalTransactionsResponse>('/api/personal/transactions/batch', {
        method: 'POST',
        body: { expenses },
        idempotencyKey,
      }),
    () => invalidateAfter(queryClient, { type: 'personalChanged' }),
  );
}

// A draft only: nothing is saved until the user reviews the rows and taps save.
export function useParsePersonal() {
  return useMutation({
    mutationFn: (text: string) =>
      apiRequest<PersonalParseResponse>('/api/personal/parse', { method: 'POST', body: { text } }),
  });
}
