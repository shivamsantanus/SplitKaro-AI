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

function keysFor(mutation: Mutation): QueryKey[] {
  switch (mutation.type) {
    case 'groupCreated':
      return [queryKeys.allGroups];
    case 'groupUpdated':
      return [queryKeys.group(mutation.groupId), queryKeys.allGroups, queryKeys.activities];
    case 'groupArchived':
      return [queryKeys.group(mutation.groupId), queryKeys.allGroups];
    case 'groupRemoved':
      return [queryKeys.allGroups, queryKeys.analytics, queryKeys.activities, queryKeys.friends, queryKeys.personal];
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
        queryKeys.personal,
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
    case 'personalChanged':
      return [queryKeys.personal, queryKeys.overview];
    case 'profileUpdated':
      return [queryKeys.me];
  }
}

export async function invalidateAfter(queryClient: QueryClient, mutation: Mutation) {
  // A deleted or left group must not be refetched (it would answer 403): drop it instead.
  if (mutation.type === 'groupRemoved') queryClient.removeQueries({ queryKey: queryKeys.group(mutation.groupId) });
  await Promise.all(keysFor(mutation).map((queryKey) => queryClient.invalidateQueries({ queryKey })));
}
