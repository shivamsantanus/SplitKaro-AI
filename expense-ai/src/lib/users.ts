import prisma from "@/lib/prisma";
import type { Prisma, User } from "@/generated/prisma";
import { invalidateGroupCaches, invalidateUserCaches } from "@/lib/cache-invalidation";
import { publishGroupEvent, publishUserEvent } from "@/lib/realtime";
import { logRouteError } from "@/lib/http";

export const MAX_USER_NAME_LENGTH = 100;

export const DELETED_USER_NAME = "Deleted user";
// .invalid is reserved (RFC 2606), so no Google account or real inbox can ever own this address.
const DELETED_EMAIL_DOMAIN = "@deleted.invalid";

export function normalizeEmail(email: string) {
  return email.trim().toLowerCase();
}

// A deleted account keeps its row (other people's expenses still point at it) under this
// unique tombstone address, which no sign-in, lookup or add-by-email may ever resolve.
export function deletedAccountEmail(userId: string) {
  return `deleted-${userId}${DELETED_EMAIL_DOMAIN}`;
}

export function isDeletedAccountEmail(email: string) {
  return normalizeEmail(email).endsWith(DELETED_EMAIL_DOMAIN);
}

// Prisma compiles an insensitive `equals` to ILIKE without escaping, so `_` and `%` in
// an address matched other users (a_rav@x.com found aarav@x.com). The escaped pattern
// keeps case-insensitive matching for legacy mixed-case rows; the exact branch still
// matches the normal lowercase rows if a future Prisma escapes wildcards itself.
export function emailMatches(email: string): Prisma.UserWhereInput {
  const normalizedEmail = normalizeEmail(email);
  // An empty IN list matches no row.
  if (isDeletedAccountEmail(normalizedEmail)) return { id: { in: [] } };

  return {
    OR: [
      { email: normalizedEmail },
      { email: { equals: normalizedEmail.replace(/[\\%_]/g, "\\$&"), mode: "insensitive" } },
    ],
  };
}

export async function findUserByEmail(email: string) {
  const normalizedEmail = normalizeEmail(email);
  if (isDeletedAccountEmail(normalizedEmail)) return null;
  // Excludes placeholders so an OAuth sign-in can never attach to a guest row. The exact
  // lowercase row is looked up first: some addresses also have a legacy mixed-case row, and
  // picking that one would make upsertSignedInUser's email rewrite hit the unique index.
  return (
    (await prisma.user.findFirst({ where: { isPlaceholder: false, email: normalizedEmail } })) ??
    prisma.user.findFirst({ where: { isPlaceholder: false, ...emailMatches(normalizedEmail) } })
  );
}

// A sign-in only fills a blank name; it compares against the value it read, so a rename
// that lands between that read and this write is kept.
async function fillBlankName(user: User, name: string): Promise<User> {
  if (user.name?.trim()) return user;
  await prisma.user.updateMany({ where: { id: user.id, name: user.name }, data: { name } });
  return (await prisma.user.findUnique({ where: { id: user.id } })) ?? user;
}

// The provider name is used only for a new row or a blank stored name: a name the user
// chose is never overwritten by a sign-in.
export async function upsertSignedInUser(email: string, providerName: unknown) {
  const normalizedEmail = normalizeEmail(email);
  const fallbackName =
    (typeof providerName === "string" ? providerName.trim().slice(0, MAX_USER_NAME_LENGTH) : "") ||
    normalizedEmail.split("@")[0];
  // An account deletion committing between this read and the writes below leaves a tombstone:
  // the second pass then finds no row and creates a fresh account.
  for (let pass = 0; pass < 2; pass++) {
    const existingUser = await findUserByEmail(normalizedEmail);
    if (!existingUser) break;
    if (existingUser.email !== normalizedEmail) {
      // Matching the address read above keeps the rewrite off a row anonymised meanwhile.
      const { count } = await prisma.user.updateMany({
        where: { id: existingUser.id, email: existingUser.email },
        data: { email: normalizedEmail },
      });
      if (count === 0) continue;
    }
    const user = await fillBlankName({ ...existingUser, email: normalizedEmail }, fallbackName);
    if (!isDeletedAccountEmail(user.email)) return user;
  }

  try {
    return await prisma.user.create({ data: { email: normalizedEmail, name: fallbackName } });
  } catch (error) {
    // Two first sign-ins for one email (a double tap, a retried request, web and app at
    // once) race on the unique email; the loser signs in to the winner's row.
    const created = await findUserByEmail(normalizedEmail);
    if (created) return fillBlankName(created, fallbackName);
    throw error;
  }
}

// Activity text and debt labels are shown to other members, so a missing name must
// never fall back to the user's email address.
export function displayName(user: { name: string | null }) {
  return user.name?.trim() || "Someone";
}

export async function findUserByEmailWithSelect<T extends Prisma.UserSelect>(email: string, select: T) {
  const normalizedEmail = normalizeEmail(email);
  if (isDeletedAccountEmail(normalizedEmail)) return null;
  // Same order as findUserByEmail, so every route resolves the row sign-in resolved.
  return (
    (await prisma.user.findFirst({ where: { isPlaceholder: false, email: normalizedEmail }, select })) ??
    prisma.user.findFirst({ where: { isPlaceholder: false, ...emailMatches(normalizedEmail) }, select })
  );
}

// FOR KEY SHARE is what a foreign-key insert takes anyway, so writers never block each other,
// but it waits for an account deletion in flight (that holds the row FOR UPDATE) and then reads
// the committed row. Returns the ids that are missing or deleted, so a write that names a user
// can't land after the account was anonymised.
export async function lockUsersForWrite(tx: Prisma.TransactionClient, userIds: string[]): Promise<string[]> {
  const ids = Array.from(new Set(userIds)).sort();
  // Nothing to lock.
  if (ids.length === 0) return [];
  await tx.$executeRaw`SET LOCAL lock_timeout = '5s'`;
  const rows = await tx.$queryRaw<{ id: string; email: string }[]>`SELECT id, email FROM "User" WHERE id = ANY(${ids}) ORDER BY id FOR KEY SHARE`;
  const live = new Set(rows.filter((row) => !isDeletedAccountEmail(row.email)).map((row) => row.id));
  return ids.filter((id) => !live.has(id));
}

const PROFILE_FANOUT_TIMEOUT_MS = 2000;

async function invalidateProfileAudience(userId: string, nameChanged: boolean) {
  const inSolo = { groupId: null, OR: [{ paidById: userId }, { splits: { some: { userId } } }] };
  const [memberships, expenseGroups, settlementGroups, soloSplitUsers, soloPayers, soloSettlements] =
    await Promise.all([
      prisma.groupMember.findMany({ where: { userId }, select: { groupId: true } }),
      // The UPI ID is only in current members' group detail; the name also renders in
      // the old expenses and settlements of groups the user has left.
      nameChanged
        ? prisma.expense.findMany({
            where: { groupId: { not: null }, OR: [{ paidById: userId }, { splits: { some: { userId } } }] },
            select: { groupId: true },
            distinct: ["groupId"],
          })
        : [],
      nameChanged
        ? prisma.settlement.findMany({
            where: { groupId: { not: null }, OR: [{ payerId: userId }, { receiverId: userId }] },
            select: { groupId: true },
            distinct: ["groupId"],
          })
        : [],
      nameChanged
        ? prisma.expenseSplit.findMany({ where: { expense: inSolo }, select: { userId: true }, distinct: ["userId"] })
        : [],
      nameChanged
        ? prisma.expense.findMany({
            where: { groupId: null, splits: { some: { userId } } },
            select: { paidById: true },
            distinct: ["paidById"],
          })
        : [],
      nameChanged
        ? prisma.settlement.findMany({
            where: { groupId: null, OR: [{ payerId: userId }, { receiverId: userId }] },
            select: { payerId: true, receiverId: true },
            distinct: ["payerId", "receiverId"],
          })
        : [],
    ]);

  const groupIds = new Set<string>(memberships.map((m) => m.groupId));
  for (const row of [...expenseGroups, ...settlementGroups]) {
    if (row.groupId) groupIds.add(row.groupId);
  }

  const soloIds = new Set<string>([
    ...soloSplitUsers.map((s) => s.userId),
    ...soloPayers.map((e) => e.paidById),
    ...soloSettlements.flatMap((s) => [s.payerId, s.receiverId]),
  ]);
  soloIds.delete(userId);
  // Guests have no caches or event channel.
  const soloCounterparts =
    soloIds.size > 0
      ? await prisma.user.findMany({ where: { id: { in: [...soloIds] }, isPlaceholder: false }, select: { id: true } })
      : [];

  // Caches first, then events: an event sent earlier makes clients refetch and re-cache stale data.
  await Promise.all([
    invalidateUserCaches(userId),
    ...[...groupIds].map((groupId) => invalidateGroupCaches(groupId)),
    ...soloCounterparts.map(({ id }) => invalidateUserCaches(id)),
  ]);

  // The profile write is already committed, so a failed publish only delays other clients.
  await Promise.allSettled([
    publishUserEvent(userId, "PROFILE_UPDATED"),
    ...[...groupIds].map((groupId) => publishGroupEvent(groupId, "MEMBER_UPDATED")),
    ...soloCounterparts.map(({ id }) => publishUserEvent(id, "MEMBER_UPDATED")),
  ]);
}

// Never throws: the profile write is committed. Redis can hang during an outage, so the
// wait is bounded; stale caches then expire by TTL.
export async function refreshProfileForOthers(userId: string, nameChanged: boolean) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, PROFILE_FANOUT_TIMEOUT_MS);
  });
  try {
    await Promise.race([
      invalidateProfileAudience(userId, nameChanged).catch((error) => logRouteError("Profile fan-out error", error)),
      timeout,
    ]);
  } finally {
    clearTimeout(timer);
  }
}
