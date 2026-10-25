import type { QueryClient, QueryKey } from '@tanstack/react-query';

import { queryKeys } from '@/query/query-keys';

// The one place mutations decide what to refetch: the table in API_CONTRACT §4, which also
// fixes the web's inconsistent invalidation. Screens call this after a successful mutation.
export type Mutation =
  | { type: 'groupCreated' }
  | { type: 'groupUpdated'; groupId: string }
  | { type: 'groupArchived'; groupId: string }
  | { type: 'groupRemoved'; groupId: string }
  | { type: 'membersAdded'; groupId: string }
  | { type: 'roleChanged'; groupId: string }
  | { type: 'memberRemoved'; groupId: string }
  | { type: 'groupExpenseChanged'; groupId: string }
  | { type: 'soloExpenseChanged' }
  | { type: 'groupSettlement'; groupId: string }
  | { type: 'soloSettlement' }
  | { type: 'soloGuestCreated' }
  | { type: 'personalChanged' }
  | { type: 'profileUpdated' };

// Exported for realtime, which batches keys from many events before invalidating them once.
export function keysFor(mutation: Mutation): QueryKey[] {
  switch (mutation.type) {
    case 'groupCreated':
      return [queryKeys.allGroups];
    // A rename shows in your personal rows' group names too.
    case 'groupUpdated':
      return [queryKeys.group(mutation.groupId), queryKeys.allGroups, queryKeys.activities, queryKeys.personalSummaries, queryKeys.personalTransactionLists];
    case 'groupArchived':
      return [queryKeys.group(mutation.groupId), queryKeys.allGroups, queryKeys.activities];
    case 'groupRemoved':
      return [queryKeys.allGroups, queryKeys.analytics, queryKeys.activities, queryKeys.friends, queryKeys.personalSummaries, queryKeys.personalTransactionLists];
    case 'membersAdded':
    case 'memberRemoved':
      return [queryKeys.group(mutation.groupId), queryKeys.allGroups, queryKeys.friends, queryKeys.activities];
    case 'roleChanged':
      return [queryKeys.group(mutation.groupId), queryKeys.activities];
    case 'groupExpenseChanged':
      return [
        queryKeys.group(mutation.groupId),
        queryKeys.allGroups,
        queryKeys.analytics,
        queryKeys.activities,
        queryKeys.personalSummaries, queryKeys.personalTransactionLists,
      ];
    case 'soloExpenseChanged':
      return [queryKeys.soloGroup, queryKeys.allGroups, queryKeys.analytics, queryKeys.activities, queryKeys.friends];
    // ['group', id] is a prefix of the member-balances keys, so those refresh too.
    case 'groupSettlement':
      return [queryKeys.group(mutation.groupId), queryKeys.allGroups, queryKeys.analytics, queryKeys.activities];
    case 'soloSettlement':
      return [queryKeys.soloGroup, queryKeys.allGroups, queryKeys.analytics, queryKeys.activities];
    case 'soloGuestCreated':
      return [queryKeys.soloGuests];
    // Not the insights: each refetch is an AI call (30 per hour, API_CONTRACT §2.2F), and marking them stale still
    // refetches when the Personal tab remounts after a form closes. They catch up after their 5-minute staleTime.
    case 'personalChanged':
      return [queryKeys.personalSummaries, queryKeys.personalTransactionLists, queryKeys.overview];
    case 'profileUpdated':
      return [queryKeys.me];
  }
}

export async function invalidateAfter(queryClient: QueryClient, mutation: Mutation) {
  // A deleted or left group must not be refetched (it would answer 403): drop it instead.
  if (mutation.type === 'groupRemoved') queryClient.removeQueries({ queryKey: queryKeys.group(mutation.groupId) });
  await Promise.all(keysFor(mutation).map((queryKey) => queryClient.invalidateQueries({ queryKey })));
}
