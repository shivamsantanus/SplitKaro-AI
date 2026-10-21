import prisma from "@/lib/prisma";
import { bumpCacheGeneration, deleteCache } from "@/lib/cache";
import { publishGroupEvent } from "@/lib/realtime";

// Every Redis step is already bounded; this also bounds the member read so a slow DB can't hold a response.
const NOTIFY_STEP_TIMEOUT_MS = 2000;

export function personalCacheGenerationKey(userId: string) {
  return `personal:gen:${userId}`;
}

function userCacheKeys(userId: string) {
  return [
    `groups:${userId}:active`,
    `groups:${userId}:archived`,
    `group:solo-transactions:${userId}`,
    `analytics:overview:${userId}`,
    `analytics:groups:${userId}`,
    `activities:${userId}`,
    `friends:${userId}`,
  ];
}

// Personal summaries and insights fold in each member's group-expense share, so a group
// mutation bumps the personal generation too (their keys embed it; no KEYS scan needed).
async function deleteUserCacheKeys(userIds: string[], extraKeys: string[] = []): Promise<void> {
  if (userIds.length === 0 && extraKeys.length === 0) return;
  await Promise.all([
    deleteCache([...extraKeys, ...userIds.flatMap(userCacheKeys)]),
    bumpCacheGeneration(userIds.map(personalCacheGenerationKey)),
  ]);
}

// Members are read at call time, so a caller that has just removed people (leave, remove,
// group delete) must pass their ids, or their stale entries outlive the membership.
export async function invalidateGroupCaches(groupId: string, departedUserIds: string[] = []): Promise<void> {
  let memberIds: string[] = [];
  try {
    const members = await prisma.groupMember.findMany({
      where: { groupId },
      select: { userId: true },
    });
    memberIds = members.map((m) => m.userId);
  } catch {
    // A failed member read still clears the departed users' entries below.
  }

  const userIds = Array.from(new Set([...memberIds, ...departedUserIds]));
  await deleteUserCacheKeys(
    userIds,
    userIds.map((userId) => `group:${groupId}:${userId}`)
  );
}

export async function invalidateUserCaches(userId: string): Promise<void> {
  await deleteUserCacheKeys([userId]);
}

export async function invalidatePersonalCaches(userId: string): Promise<void> {
  await Promise.all([
    bumpCacheGeneration(personalCacheGenerationKey(userId)),
    deleteCache(`analytics:overview:${userId}`),
  ]);
}

async function settleWithin(work: Promise<unknown>, ms: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, ms);
  });
  try {
    await Promise.race([work.then(() => undefined, () => undefined), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

// Post-commit fan-out: invalidate before publishing, so a client refetching on the event never
// re-reads the stale cache entry. Never throws: the write it follows has already committed.
export async function notifyGroupChanged(
  groupId: string,
  eventType: string,
  opts: { departedUserIds?: string[] } = {}
): Promise<void> {
  await settleWithin(invalidateGroupCaches(groupId, opts.departedUserIds ?? []), NOTIFY_STEP_TIMEOUT_MS);
  await settleWithin(publishGroupEvent(groupId, eventType), NOTIFY_STEP_TIMEOUT_MS);
}
