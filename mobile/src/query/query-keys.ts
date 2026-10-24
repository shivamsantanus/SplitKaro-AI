import type { TransactionType } from '@/api/types';

// The web's query keys (API_CONTRACT §4), so invalidation rules and realtime handling carry over.
// Prefix matching matters: invalidating ['group', id] also refreshes ['group', id, 'balances', …].
export const queryKeys = {
  me: ['me'] as const,
  groups: (archived: boolean) => ['groups', { archived }] as const,
  allGroups: ['groups'] as const,
  group: (groupId: string) => ['group', groupId] as const,
  soloGroup: ['group', 'solo-transactions'] as const,
  // Under ['group', id], so every rule that refreshes the group refreshes these too.
  groupSummary: (groupId: string) => ['group', groupId, 'summary'] as const,
  groupFeed: (groupId: string) => ['group', groupId, 'feed'] as const,
  memberBalances: (groupId: string, memberId: string) => ['group', groupId, 'balances', memberId] as const,
  activities: ['activities'] as const,
  friends: ['friends'] as const,
  soloGuests: ['soloGuests'] as const,
  analytics: ['analytics'] as const,
  overview: ['analytics', 'overview'] as const,
  groupAnalytics: ['analytics', 'groups'] as const,
  personal: ['personal'] as const,
  personalSummaries: ['personal', 'summary'] as const,
  personalTransactionLists: ['personal', 'transactions'] as const,
  personalSummary: (year: number, month: number, includeGroup: boolean) =>
    ['personal', 'summary', year, month, includeGroup] as const,
  personalTransactions: (year: number, month: number, type: TransactionType | undefined, includeGroup: boolean) =>
    ['personal', 'transactions', year, month, type ?? 'ALL', includeGroup] as const,
  personalInsights: (year: number, month: number) => ['personal', 'insights', year, month] as const,
};
