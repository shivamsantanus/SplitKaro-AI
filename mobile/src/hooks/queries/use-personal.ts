import { useQuery } from '@tanstack/react-query';

import { apiRequest } from '@/api/client';
import type { PersonalInsights, PersonalSummary, PersonalTransactionsResponse, TransactionType } from '@/api/types';
import { useSignedIn } from '@/hooks/queries/use-signed-in';
import { queryKeys } from '@/query/query-keys';

// Always send month (1-12) and year from the device's local date (API_CONTRACT §1.5);
// includeGroup is serialised only when false.
function monthQuery(month: number, year: number, extra: Record<string, string | undefined> = {}) {
  const params = new URLSearchParams({ month: String(month), year: String(year) });
  for (const [key, value] of Object.entries(extra)) if (value !== undefined) params.set(key, value);
  return params.toString();
}

export function usePersonalSummary(month: number, year: number, includeGroup = true) {
  const signedIn = useSignedIn();
  return useQuery({
    queryKey: queryKeys.personalSummary(year, month, includeGroup),
    queryFn: ({ signal }) =>
      apiRequest<PersonalSummary>(
        `/api/personal/summary?${monthQuery(month, year, { includeGroup: includeGroup ? undefined : 'false' })}`,
        { signal },
      ),
    enabled: signedIn,
  });
}

export function usePersonalTransactions(month: number, year: number, type?: TransactionType, includeGroup = true) {
  const signedIn = useSignedIn();
  return useQuery({
    queryKey: queryKeys.personalTransactions(year, month, type, includeGroup),
    queryFn: ({ signal }) =>
      apiRequest<PersonalTransactionsResponse>(
        `/api/personal/transactions?${monthQuery(month, year, { type, includeGroup: includeGroup ? undefined : 'false' })}`,
        { signal },
      ),
    enabled: signedIn,
  });
}

export function usePersonalInsights(month: number, year: number) {
  const signedIn = useSignedIn();
  return useQuery({
    queryKey: queryKeys.personalInsights(year, month),
    queryFn: ({ signal }) =>
      apiRequest<PersonalInsights>(`/api/personal/insights?${monthQuery(month, year)}`, { signal }),
    enabled: signedIn,
    // Same as the web: a fetch can spend an AI call (30 per hour per user).
    staleTime: 5 * 60_000,
  });
}
