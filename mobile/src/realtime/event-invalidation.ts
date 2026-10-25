import type { QueryClient, QueryKey } from '@tanstack/react-query';

import { keysFor } from '@/query/invalidate';
import { queryKeys } from '@/query/query-keys';

// Member events and GROUP_DELETED arrive twice (user and group channel), and a burst of edits
// shouldn't cancel and restart the same refetch several times.
const COALESCE_MS = 400;

type UpdatePayload = { type: string; groupId: string | undefined; userId: string | undefined };

// What one stream frame asks for: keys to invalidate, and a group that is now gone for us.
export type RealtimeEffect = { invalidate: readonly QueryKey[]; dropGroup?: string };

const personal = [queryKeys.personalSummaries, queryKeys.personalTransactionLists];

// Missed events are never replayed, so every (re)connect refetches what may be on screen.
// Not the personal insights: each refetch is an AI call (see invalidate.ts).
export const CONNECTED_EFFECT: RealtimeEffect = {
  invalidate: [
    ['group'],
    queryKeys.allGroups,
    queryKeys.analytics,
    queryKeys.activities,
    queryKeys.friends,
    ...personal,
    queryKeys.me,
  ],
};

const userChannelFallback = [
  queryKeys.allGroups,
  queryKeys.analytics,
  queryKeys.activities,
  queryKeys.friends,
  queryKeys.soloGroup,
];

export function parseUpdate(data: string): UpdatePayload | null {
  let value: unknown;
  try {
    value = JSON.parse(data);
  } catch {
    return null;
  }
  if (!value || typeof value !== 'object') return null;
  const { type, groupId, userId } = value as Record<string, unknown>;
  if (typeof type !== 'string') return null;
  return {
    type,
    groupId: typeof groupId === 'string' && groupId ? groupId : undefined,
    userId: typeof userId === 'string' && userId ? userId : undefined,
  };
}

// API_CONTRACT §3.2 "Mobile should invalidate", plus personal data on expense events and `me` on
// PROFILE_UPDATED, which the web misses. Unknown types fall back to the web's generic handling.
export function effectOf({ type, groupId, userId }: UpdatePayload, myId: string | undefined): RealtimeEffect {
  // userId is the recipient and only arrives on our own user channel, so an unloaded `me` still means us.
  const aboutMe = userId !== undefined && (myId === undefined || userId === myId);

  if (groupId) {
    switch (type) {
      case 'EXPENSE_ADDED':
      case 'EXPENSE_UPDATED':
      case 'EXPENSE_DELETED':
        return { invalidate: keysFor({ type: 'groupExpenseChanged', groupId }) };
      case 'SETTLEMENT_ADDED':
      case 'SETTLEMENT_DELETED':
        return { invalidate: keysFor({ type: 'groupSettlement', groupId }) };
      case 'GROUP_CREATED':
        return { invalidate: [queryKeys.group(groupId), queryKeys.allGroups, queryKeys.activities] };
      case 'GROUP_UPDATED':
        return { invalidate: [...keysFor({ type: 'groupUpdated', groupId }), queryKeys.analytics] };
      case 'GROUP_DELETED':
        return { invalidate: keysFor({ type: 'groupRemoved', groupId }), dropGroup: groupId };
      case 'MEMBER_ADDED':
        // Joining adds a row to the group analytics too.
        return {
          invalidate: [...keysFor({ type: 'membersAdded', groupId }), ...(aboutMe ? [queryKeys.analytics] : [])],
        };
      case 'MEMBER_ROLE_UPDATED':
        return { invalidate: keysFor({ type: 'roleChanged', groupId }) };
      case 'MEMBER_REMOVED':
      case 'MEMBER_LEFT':
        return aboutMe
          ? { invalidate: keysFor({ type: 'groupRemoved', groupId }), dropGroup: groupId }
          : { invalidate: keysFor({ type: 'memberRemoved', groupId }) };
      case 'MEMBER_UPDATED':
        return { invalidate: [queryKeys.group(groupId), queryKeys.allGroups, queryKeys.activities] };
      default:
        return {
          invalidate: [
            queryKeys.group(groupId),
            queryKeys.allGroups,
            queryKeys.analytics,
            queryKeys.activities,
            queryKeys.friends,
          ],
        };
    }
  }

  switch (type) {
    case 'EXPENSE_ADDED':
    case 'EXPENSE_UPDATED':
    case 'EXPENSE_DELETED':
      return { invalidate: [...keysFor({ type: 'soloExpenseChanged' }), ...personal] };
    case 'SETTLEMENT_ADDED':
    case 'SETTLEMENT_DELETED':
      return { invalidate: keysFor({ type: 'soloSettlement' }) };
    case 'PROFILE_UPDATED':
      return { invalidate: [queryKeys.me, ...userChannelFallback] };
    case 'MEMBER_UPDATED':
      return { invalidate: [queryKeys.soloGroup, queryKeys.friends, queryKeys.activities] };
    default:
      return { invalidate: userChannelFallback };
  }
}

function isPrefix(prefix: QueryKey, key: QueryKey) {
  return prefix.length <= key.length && prefix.every((part, i) => JSON.stringify(part) === JSON.stringify(key[i]));
}

export function createInvalidationBatcher(queryClient: QueryClient) {
  let keys: QueryKey[] = [];
  let dropped = new Set<string>();
  let timer: ReturnType<typeof setTimeout> | undefined;

  function flush() {
    timer = undefined;
    const batch = keys;
    const gone = dropped;
    keys = [];
    dropped = new Set();

    for (const groupId of gone) {
      // An inactive gone group must not be refetched (it answers 403), so drop it. An open screen
      // for it refetches once instead, gets the 403 and shows "Group not available".
      queryClient.removeQueries({ queryKey: queryKeys.group(groupId), type: 'inactive' });
      batch.push(queryKeys.group(groupId));
    }

    // Invalidating ['analytics'] and then ['analytics','overview'] would cancel and restart the
    // same refetch, so keep only the broadest key of each family.
    const unique = batch.filter(
      (key, i) => !batch.some((other, j) => j !== i && isPrefix(other, key) && (other.length < key.length || j < i)),
    );
    for (const queryKey of unique) void queryClient.invalidateQueries({ queryKey });
  }

  return {
    add(effect: RealtimeEffect) {
      keys.push(...effect.invalidate);
      if (effect.dropGroup) dropped.add(effect.dropGroup);
      timer ??= setTimeout(flush, COALESCE_MS);
    },
    dispose() {
      clearTimeout(timer);
      timer = undefined;
      keys = [];
      dropped = new Set();
    },
  };
}
