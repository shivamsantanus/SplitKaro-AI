import prisma from "./prisma";
import { deleteCache, deleteCachePattern } from "./cache";

async function deleteUserCacheKeys(userId: string): Promise<void> {
  await Promise.all([
    deleteCache(`groups:${userId}:active`),
    deleteCache(`groups:${userId}:archived`),
    deleteCache(`group:solo-transactions:${userId}`),
    deleteCache(`analytics:overview:${userId}`),
    deleteCache(`analytics:groups:${userId}`),
    deleteCache(`activities:${userId}`),
    deleteCache(`friends:${userId}`),
    // Personal summaries fold in each member's group-expense share, so a group
    // mutation can change them for every member.
    deleteCachePattern(`personal:summary:${userId}:*`),
  ]);
}

// Members are read at call time, so a caller that has just removed people (leave, remove,
// group delete) must pass their ids, or their stale entries outlive the membership.
export async function invalidateGroupCaches(groupId: string, departedUserIds: string[] = []): Promise<void> {
  try {
    const members = await prisma.groupMember.findMany({
      where: { groupId },
      select: { userId: true },
    });
    const userIds = Array.from(new Set([...members.map((m) => m.userId), ...departedUserIds]));

    await Promise.all([
      // Delete per-user group-detail cache keys directly (avoids KEYS command)
      ...userIds.map((userId) => deleteCache(`group:${groupId}:${userId}`)),
      ...userIds.map((userId) => deleteUserCacheKeys(userId)),
    ]);
  } catch {
    // fail-open — cache invalidation failures don't break mutations
  }
}

export async function invalidateUserCaches(userId: string): Promise<void> {
  try {
    await deleteUserCacheKeys(userId);
  } catch {
    // fail-open
  }
}

export async function invalidatePersonalCaches(
  userId: string,
  year: number,
  month: number
): Promise<void> {
  try {
    await Promise.all([
      // Clear the specific month key plus the unfiltered ":all:all" summary,
      // which the totals now depend on — a single-key delete left it stale.
      deleteCache(`personal:summary:${userId}:${year}:${month}`),
      deleteCachePattern(`personal:summary:${userId}:*`),
      deleteCachePattern(`personal:insights:${userId}:*`),
      deleteCache(`analytics:overview:${userId}`),
    ]);
  } catch {
    // fail-open
  }
}
