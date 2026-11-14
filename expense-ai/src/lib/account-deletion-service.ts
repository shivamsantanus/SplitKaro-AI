import prisma from "@/lib/prisma";
import type { Prisma } from "@/generated/prisma";
import { RequestError, logRouteError } from "@/lib/http";
import { isSettledAmount, toPaise } from "@/lib/debts";
import {
  GROUP_TX_OPTIONS,
  LedgerConflictError,
  buildGroupLedger,
  canExitGroup,
  computeNetBalances,
  loadGroupLedgers,
  lockGroupForUpdate,
  removeGroupRows,
  type GroupLedger,
  type LedgerClient,
} from "@/lib/group-ledger";
import { invalidateUserCaches, notifyGroupChanged } from "@/lib/cache-invalidation";
import { deleteCache } from "@/lib/cache";
import { publishUserEvent } from "@/lib/realtime";
import { withRedis, type AppRedisClient } from "@/lib/redis";
import {
  DELETED_USER_NAME,
  deletedAccountEmail,
  displayName,
  emailMatches,
  isDeletedAccountEmail,
  normalizeEmail,
  refreshProfileForOthers,
} from "@/lib/users";

export const ACCOUNT_UNSETTLED_MESSAGE = "Settle all your balances before deleting your account";
const ACCOUNT_NOT_FOUND = "User not found";
// A group joined (or a row of the same person created) between reading and locking costs one more pass.
const MAX_LOCK_PASSES = 3;
// Stays far below Postgres' 32767 bind-parameter limit for accounts with huge histories.
const DELETE_CHUNK = 5000;
const REDIS_CLEANUP_TIMEOUT_MS = 5000;

export type UnsettledGroup = { id: string; name: string; isMember: boolean };

export class AccountUnsettledError extends LedgerConflictError {
  constructor(
    readonly groups: UnsettledGroup[],
    readonly hasIndividualBalances: boolean
  ) {
    super(ACCOUNT_UNSETTLED_MESSAGE, "ACCOUNT_UNSETTLED");
  }
}

class LockSetChanged extends Error {
  constructor(
    readonly accountIds: string[],
    readonly groupIds: string[]
  ) {
    super("The account's rows or groups changed while locking");
  }
}

type GroupPlan =
  | { kind: "leave"; groupId: string; promote: { userId: string; name: string | null } | null }
  | { kind: "delete"; groupId: string; participantIds: string[] };

type GroupMemberRow = {
  groupId: string;
  userId: string;
  role: string;
  user: { name: string | null; isPlaceholder: boolean };
};

type GroupState = {
  ledgers: Map<string, GroupLedger>;
  groups: { id: string; name: string; simplifyDebts: boolean }[];
  membersByGroup: Map<string, GroupMemberRow[]>;
  placeholders: Map<string, boolean>;
};

type DeletionPlan = {
  groupPlans: Map<string, GroupPlan[]>;
  unsettled: UnsettledGroup[];
  hasIndividualBalances: boolean;
  privateExpenseIds: string[];
  privateSettlementIds: string[];
  ownedGuestIds: string[];
  personalActivityIds: string[];
};

type LockedAccount = { id: string; email: string; telegramChatId: string | null; whatsappPhone: string | null };

type DeletionOutcome = {
  accounts: LockedAccount[];
  left: { userId: string; groupId: string }[];
  deletedGroups: { userId: string; groupId: string; participantIds: string[] }[];
  promotions: { groupId: string; userId: string }[];
};

// Some addresses have a lowercase row and a legacy mixed-case one, and sign-in or an old cookie can
// resolve to either, so both are the same person: checked, and anonymised, together.
async function sameAccountIds(client: LedgerClient, userId: string): Promise<string[]> {
  const row = await client.user.findUnique({ where: { id: userId }, select: { email: true, isPlaceholder: true } });
  // A missing, guest or already deleted row is answered by the locked pass.
  if (!row || row.isPlaceholder || isDeletedAccountEmail(row.email)) return [userId];
  const rows = await client.user.findMany({
    where: { isPlaceholder: false, ...emailMatches(row.email) },
    select: { id: true },
  });
  return Array.from(new Set([userId, ...rows.map((match) => match.id)])).sort();
}

// Groups the accounts are in, plus groups they left whose ledger still names them.
async function involvedGroupIds(client: LedgerClient, userIds: string[]): Promise<string[]> {
  const [memberships, expenses, settlements] = await Promise.all([
    client.groupMember.findMany({ where: { userId: { in: userIds } }, select: { groupId: true } }),
    client.expense.findMany({
      where: {
        groupId: { not: null },
        OR: [{ paidById: { in: userIds } }, { splits: { some: { userId: { in: userIds } } } }],
      },
      select: { groupId: true },
      distinct: ["groupId"],
    }),
    client.settlement.findMany({
      where: { groupId: { not: null }, OR: [{ payerId: { in: userIds } }, { receiverId: { in: userIds } }] },
      select: { groupId: true },
      distinct: ["groupId"],
    }),
  ]);
  const ids = new Set<string>();
  for (const row of [...memberships, ...expenses, ...settlements]) if (row.groupId) ids.add(row.groupId);
  return Array.from(ids).sort();
}

function activityPeople(metadata: Prisma.JsonValue): string[] {
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) return [];
  const ids: string[] = [];
  for (const key of ["splitUserIds", "participantIds"]) {
    const value = metadata[key];
    if (Array.isArray(value)) for (const id of value) if (typeof id === "string") ids.push(id);
  }
  for (const key of ["paidById", "payerId", "receiverId"]) {
    const value = metadata[key];
    if (typeof value === "string") ids.push(value);
  }
  return ids;
}

async function loadGroupState(client: LedgerClient, groupIds: string[]): Promise<GroupState> {
  const [ledgers, groups, members] = await Promise.all([
    loadGroupLedgers(client, groupIds),
    client.group.findMany({ where: { id: { in: groupIds } }, select: { id: true, name: true, simplifyDebts: true } }),
    client.groupMember.findMany({
      where: { groupId: { in: groupIds } },
      select: { groupId: true, userId: true, role: true, user: { select: { name: true, isPlaceholder: true } } },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    }),
  ]);

  const placeholders = new Map<string, boolean>();
  const membersByGroup = new Map<string, GroupMemberRow[]>();
  for (const member of members) {
    placeholders.set(member.userId, member.user.isPlaceholder);
    const list = membersByGroup.get(member.groupId);
    if (list) list.push(member);
    else membersByGroup.set(member.groupId, [member]);
  }
  const unknown = new Set<string>();
  for (const ledger of ledgers.values()) {
    for (const id of ledger.participantIds) if (!placeholders.has(id)) unknown.add(id);
  }
  if (unknown.size > 0) {
    const rows = await client.user.findMany({
      where: { id: { in: Array.from(unknown) } },
      select: { id: true, isPlaceholder: true },
    });
    for (const row of rows) placeholders.set(row.id, row.isPlaceholder);
  }
  return { ledgers, groups, membersByGroup, placeholders };
}

// `self` is every row of the person: none of them counts as someone else in a group.
function planGroups(state: GroupState, userId: string, self: Set<string>) {
  const plans: GroupPlan[] = [];
  const unsettled: UnsettledGroup[] = [];
  // A group deleted meanwhile is simply absent here: there is nothing left to leave.
  for (const group of state.groups) {
    const groupMembers = state.membersByGroup.get(group.id) ?? [];
    const own = groupMembers.find((member) => member.userId === userId);
    const otherReal = groupMembers.filter((member) => !self.has(member.userId) && !member.user.isPlaceholder);
    const ledger = state.ledgers.get(group.id) ?? buildGroupLedger(group.id, [], [], []);

    if (own && otherReal.length === 0) {
      // Nobody can open this group once the user is gone, so balances with or among its guests
      // don't block; a balance of someone who left it (a real account) still does.
      const nets = computeNetBalances(ledger);
      const blocked = ledger.participantIds.some(
        (id) => !self.has(id) && state.placeholders.get(id) !== true && !isSettledAmount(nets.get(id) ?? 0)
      );
      if (blocked) {
        unsettled.push({ id: group.id, name: group.name, isMember: true });
      } else {
        plans.push({
          kind: "delete",
          groupId: group.id,
          participantIds: Array.from(new Set([...ledger.participantIds, ...groupMembers.map((member) => member.userId)])),
        });
      }
      continue;
    }

    // The same rule as leaving: settled means zero paise, pairwise or net per the group setting.
    // A balance between two rows of the same person blocks too; the signed-in one can record it as paid.
    if (!canExitGroup(ledger, userId, group.simplifyDebts)) {
      unsettled.push({ id: group.id, name: group.name, isMember: Boolean(own) });
      continue;
    }
    // A settled former member: their old rows stay as the group's history.
    if (!own) continue;

    // Guests can't administer, so the earliest-joined real member inherits a group left without a real admin.
    const needsAdmin = own.role === "ADMIN" && !otherReal.some((member) => member.role === "ADMIN");
    const heir = needsAdmin ? otherReal[0] : undefined;
    plans.push({
      kind: "leave",
      groupId: group.id,
      promote: heir ? { userId: heir.userId, name: heir.user.name } : null,
    });
  }
  return { plans, unsettled };
}

async function planDeletion(client: LedgerClient, accountIds: string[], groupIds: string[]): Promise<DeletionPlan> {
  const accounts = new Set(accountIds);
  const state = await loadGroupState(client, groupIds);
  const groupPlans = new Map<string, GroupPlan[]>();
  const unsettledById = new Map<string, UnsettledGroup>();
  for (const userId of accountIds) {
    const { plans, unsettled } = planGroups(state, userId, accounts);
    groupPlans.set(userId, plans);
    for (const group of unsettled) {
      const seen = unsettledById.get(group.id);
      unsettledById.set(group.id, seen ? { ...seen, isMember: seen.isMember || group.isMember } : group);
    }
  }
  const unsettled = Array.from(unsettledById.values()).sort((a, b) => a.name.localeCompare(b.name));

  // Individual-payment guests are the user's private bookkeeping: the user and their guests
  // count as one side, so only a balance with anyone outside that side (a real account, or
  // another user's guest) blocks.
  const guests = await client.user.findMany({ where: { placeholderOwnerId: { in: accountIds } }, select: { id: true } });
  const self = new Set([...accountIds, ...guests.map((guest) => guest.id)]);
  const selfIds = Array.from(self);

  const [expenses, settlements, activities] = await Promise.all([
    client.expense.findMany({
      where: { groupId: null, OR: [{ paidById: { in: selfIds } }, { splits: { some: { userId: { in: selfIds } } } }] },
      select: { id: true, paidById: true, splits: { select: { userId: true, amount: true } } },
    }),
    client.settlement.findMany({
      where: { groupId: null, OR: [{ payerId: { in: selfIds } }, { receiverId: { in: selfIds } }] },
      select: { id: true, payerId: true, receiverId: true, amount: true },
    }),
    client.activity.findMany({ where: { userId: { in: accountIds }, groupId: null }, select: { id: true, metadata: true } }),
  ]);

  // Whole paise per ordered pair, the same payer-to-split rule the individual balances use.
  const owed = new Map<string, number>();
  const add = (debtorId: string, creditorId: string, paise: number) => {
    if (debtorId === creditorId) return;
    const key = `${debtorId}>${creditorId}`;
    owed.set(key, (owed.get(key) ?? 0) + paise);
  };
  for (const expense of expenses) {
    for (const split of expense.splits) add(split.userId, expense.paidById, toPaise(split.amount));
  }
  for (const settlement of settlements) add(settlement.payerId, settlement.receiverId, -toPaise(settlement.amount));

  let hasIndividualBalances = false;
  for (const [key, paise] of owed) {
    const [debtorId, creditorId] = key.split(">");
    if (self.has(debtorId) === self.has(creditorId)) continue;
    if (paise - (owed.get(`${creditorId}>${debtorId}`) ?? 0) !== 0) {
      hasIndividualBalances = true;
      break;
    }
  }

  return {
    groupPlans,
    unsettled,
    hasIndividualBalances,
    // Records with anyone outside that side are other people's history too, so they stay.
    privateExpenseIds: expenses
      .filter((expense) => self.has(expense.paidById) && expense.splits.every((split) => self.has(split.userId)))
      .map((expense) => expense.id),
    privateSettlementIds: settlements
      .filter((settlement) => self.has(settlement.payerId) && self.has(settlement.receiverId))
      .map((settlement) => settlement.id),
    ownedGuestIds: guests.map((guest) => guest.id),
    // Another person's activity feed shows the user's individual-payment rows that name them.
    personalActivityIds: activities
      .filter((activity) => activityPeople(activity.metadata).every((id) => self.has(id)))
      .map((activity) => activity.id),
  };
}

function assertSettled(plan: Pick<DeletionPlan, "unsettled" | "hasIndividualBalances">) {
  if (plan.unsettled.length > 0 || plan.hasIndividualBalances) {
    throw new AccountUnsettledError(plan.unsettled, plan.hasIndividualBalances);
  }
}

async function inChunks(ids: string[], run: (chunk: string[]) => Promise<unknown>) {
  for (let i = 0; i < ids.length; i += DELETE_CHUNK) await run(ids.slice(i, i + DELETE_CHUNK));
}

async function applyGroupPlans(tx: LedgerClient, userId: string, plans: GroupPlan[], outcome: DeletionOutcome) {
  for (const groupPlan of plans) {
    const { groupId } = groupPlan;
    if (groupPlan.kind === "delete") {
      if (await removeGroupRows(tx, groupId)) {
        outcome.deletedGroups.push({ userId, groupId, participantIds: groupPlan.participantIds });
      }
      continue;
    }

    if (groupPlan.promote) {
      await tx.groupMember.updateMany({ where: { groupId, userId: groupPlan.promote.userId }, data: { role: "ADMIN" } });
      await tx.activity.create({
        data: {
          type: "MEMBER_ROLE_UPDATED",
          message: `${DELETED_USER_NAME} made ${displayName(groupPlan.promote)} admin`,
          groupId,
          userId,
          metadata: { memberId: groupPlan.promote.userId, role: "ADMIN" },
        },
      });
      outcome.promotions.push({ groupId, userId: groupPlan.promote.userId });
    }

    await tx.groupMember.deleteMany({ where: { groupId, userId } });
    // New rows carry no copy of the old name; rows written before the deletion keep theirs.
    await tx.activity.create({
      data: { type: "MEMBER_LEFT", message: `${DELETED_USER_NAME} left the group`, groupId, userId },
    });
    outcome.left.push({ userId, groupId });
  }
}

// Old MEMBER_ADDED rows kept the added address in metadata, and older messages could embed it.
// Every occurrence of the address goes, in any letter case; old names in message text stay.
async function scrubEmailFromActivities(tx: LedgerClient, email: string) {
  const address = normalizeEmail(email);
  // Every non-alphanumeric is escaped, so the address is matched literally; the guards keep it
  // from matching inside a longer address (bob@x.com in jimbob@x.com or bob@x.com.au).
  const escaped = address.replace(/[^a-z0-9]/g, "\\$&");
  const pattern = `(?<![A-Za-z0-9._%+-])${escaped}(?![A-Za-z0-9_-]|\\.[A-Za-z0-9])`;
  await tx.$executeRaw`
    UPDATE "Activity"
    SET message = regexp_replace(message, ${pattern}, ${DELETED_USER_NAME}, 'gi'),
        metadata = CASE WHEN metadata IS NULL THEN NULL
                        ELSE regexp_replace(metadata::text, ${pattern}, ${DELETED_USER_NAME}, 'gi')::jsonb END
    WHERE strpos(lower(message), ${address}) > 0 OR strpos(lower(metadata::text), ${address}) > 0`;
}

async function deleteLocked(
  tx: LedgerClient,
  userId: string,
  accountIds: string[],
  groupIds: string[]
): Promise<DeletionOutcome> {
  // Group rows first, in id order, as every ledger write takes them; then the accounts' rows in id
  // order, which waits out any write still holding a foreign-key lock on them (lockUsersForWrite).
  for (const groupId of groupIds) await lockGroupForUpdate(tx, groupId);
  await tx.$executeRaw`SET LOCAL lock_timeout = '5s'`;
  const rows = await tx.$queryRaw<
    { id: string; email: string; isPlaceholder: boolean; telegramChatId: string | null; whatsappPhone: string | null }[]
  >`SELECT id, email, "isPlaceholder", "telegramChatId", "whatsappPhone" FROM "User" WHERE id = ANY(${accountIds}) ORDER BY id FOR UPDATE`;
  const own = rows.find((row) => row.id === userId);
  // A parallel deletion that committed first leaves a tombstone: same answer as a missing row.
  if (!own || own.isPlaceholder || isDeletedAccountEmail(own.email)) {
    throw new RequestError(ACCOUNT_NOT_FOUND, 404);
  }

  const currentIds = await sameAccountIds(tx, userId);
  const current = await involvedGroupIds(tx, currentIds);
  const lockedIds = new Set(accountIds);
  const lockedGroups = new Set(groupIds);
  if (currentIds.some((id) => !lockedIds.has(id)) || current.some((id) => !lockedGroups.has(id))) {
    throw new LockSetChanged(
      Array.from(new Set([...accountIds, ...currentIds])).sort(),
      Array.from(new Set([...groupIds, ...current])).sort()
    );
  }
  const accounts = rows.filter((row) => currentIds.includes(row.id));
  const ids = accounts.map((account) => account.id);
  const self = new Set(ids);

  const plan = await planDeletion(tx, ids, current);
  assertSettled(plan);

  const outcome: DeletionOutcome = { accounts, left: [], deletedGroups: [], promotions: [] };
  for (const [index, id] of ids.entries()) {
    if (index === 0) {
      await applyGroupPlans(tx, id, plan.groupPlans.get(id) ?? [], outcome);
      continue;
    }
    // The rows before this one already left or deleted groups, so this row is planned again on that state.
    const state = await loadGroupState(tx, await involvedGroupIds(tx, [id]));
    const replanned = planGroups(state, id, self);
    assertSettled({ unsettled: replanned.unsettled, hasIndividualBalances: false });
    await applyGroupPlans(tx, id, replanned.plans, outcome);
  }

  await inChunks(plan.privateExpenseIds, (chunk) => tx.expense.deleteMany({ where: { id: { in: chunk } } }));
  await inChunks(plan.privateSettlementIds, (chunk) => tx.settlement.deleteMany({ where: { id: { in: chunk } } }));
  // A guest still named by a record that stays (one shared with someone else) stays with it.
  await inChunks(plan.ownedGuestIds, (chunk) =>
    tx.user.deleteMany({
      where: {
        id: { in: chunk },
        placeholderOwnerId: { in: ids },
        expensesPaid: { none: {} },
        expenseSplits: { none: {} },
        settlementsSent: { none: {} },
        settlementsReceived: { none: {} },
        memberships: { none: {} },
      },
    })
  );
  await inChunks(plan.personalActivityIds, (chunk) => tx.activity.deleteMany({ where: { id: { in: chunk } } }));
  await tx.personalTransaction.deleteMany({ where: { ownerId: { in: ids } } });
  // DeviceToken and PushTicket cascade from MobileSession; the second delete is a backstop.
  await tx.mobileSession.deleteMany({ where: { userId: { in: ids } } });
  await tx.deviceToken.deleteMany({ where: { userId: { in: ids } } });
  for (const email of new Set(accounts.map((account) => normalizeEmail(account.email)))) {
    await scrubEmailFromActivities(tx, email);
  }

  for (const id of ids) {
    await tx.user.update({
      where: { id },
      data: {
        name: DELETED_USER_NAME,
        email: deletedAccountEmail(id),
        upiId: null,
        password: null,
        telegramChatId: null,
        whatsappPhone: null,
      },
    });
  }

  return outcome;
}

async function scanKeys(redis: AppRedisClient, pattern: string): Promise<string[]> {
  try {
    const keys: string[] = [];
    let cursor = "0";
    do {
      const reply = await redis.scan(cursor, { MATCH: pattern, COUNT: 500 });
      cursor = String(reply.cursor);
      keys.push(...reply.keys);
    } while (cursor !== "0");
    return keys;
  } catch (error) {
    // Only the local dev-redis stand-in lacks SCAN, and it holds few keys. On a real Redis a failed
    // SCAN (timeout, network) must not turn into a keyspace-blocking KEYS: TTLs clear what is missed.
    if (error instanceof Error && /unknown command/i.test(error.message)) return redis.keys(pattern);
    return [];
  }
}

// Personal entries keyed by the user id or by the old bot identities. Bounded and never throws:
// the deletion is committed, and whatever is missed expires by TTL (at most a day).
async function clearPersonalRedis(account: LockedAccount) {
  const userId = account.id;
  const keys = ["users-find", "add-member", "ai-parse", "ai-parse-day", "ai-insights", "account-delete", "account-check"].map(
    (bucket) => `ratelimit:${bucket}:${userId}`
  );
  if (account.telegramChatId) {
    const chatId = account.telegramChatId;
    keys.push(...["pending", "awaiting", "gexp", "gawait", "gpend", "gsel"].map((kind) => `tg:${kind}:${chatId}`));
  }
  if (account.whatsappPhone) {
    const phone = account.whatsappPhone;
    keys.push(
      ...["pending", "awaiting", "gexp", "gawait", "gpend", "gsel", "gselawait"].map((kind) => `wa:${kind}:${phone}`),
      `wa:welcome_token:${phone}`
    );
  }

  await invalidateUserCaches(userId);
  await deleteCache(keys);
  try {
    await withRedis(
      async (redis) => {
        for (const pattern of [`idem:v1:${userId}:*`, `personal:summary:${userId}:*`, `personal:insights:${userId}:*`]) {
          const found = await scanKeys(redis, pattern);
          if (found.length > 0) await redis.del(found);
        }
      },
      { timeoutMs: REDIS_CLEANUP_TIMEOUT_MS }
    );
  } catch (error) {
    logRouteError("Account deletion cache cleanup error", error);
  }
}

// Invalidate before publishing, as every mutation does; no push notification for the deletion itself.
async function fanOut(outcome: DeletionOutcome) {
  await Promise.all([
    ...outcome.left.map(async ({ userId, groupId }) => {
      await notifyGroupChanged(groupId, "MEMBER_LEFT", { departedUserIds: [userId] });
      await publishUserEvent(userId, "MEMBER_LEFT", { groupId });
    }),
    ...outcome.deletedGroups.map(async ({ userId, groupId, participantIds }) => {
      await notifyGroupChanged(groupId, "GROUP_DELETED", { departedUserIds: participantIds });
      await publishUserEvent(userId, "GROUP_DELETED", { groupId });
    }),
    ...outcome.promotions.map(({ groupId, userId: promotedId }) =>
      publishUserEvent(promotedId, "MEMBER_ROLE_UPDATED", { groupId })
    ),
  ]);
  for (const account of outcome.accounts) {
    // Others' cached names and individual balances now show "Deleted user".
    await refreshProfileForOthers(account.id, true);
    await clearPersonalRedis(account);
  }
}

async function unlockedPass(userId: string) {
  const accountIds = await sameAccountIds(prisma, userId);
  const groupIds = await involvedGroupIds(prisma, accountIds);
  return { accountIds, groupIds, plan: await planDeletion(prisma, accountIds, groupIds) };
}

export type AccountDeletionCheck = { allowed: boolean; groups: UnsettledGroup[]; hasIndividualBalances: boolean };

// Read only. It is exactly the DELETE's first pass, so the two never disagree; a balance that changes
// in between is caught by the DELETE's locked pass (409).
export async function checkAccountDeletion(userId: string): Promise<AccountDeletionCheck> {
  const { plan } = await unlockedPass(userId);
  return {
    allowed: plan.unsettled.length === 0 && !plan.hasIndividualBalances,
    groups: plan.unsettled,
    hasIndividualBalances: plan.hasIndividualBalances,
  };
}

// Anonymises the account (with any legacy row of the same address) in one transaction, only while
// every balance is settled. The unlocked first pass answers a refusal without taking any lock; the
// locked pass checks everything again.
export async function deleteAccount(userId: string): Promise<void> {
  const first = await unlockedPass(userId);
  assertSettled(first.plan);
  let { accountIds, groupIds } = first;

  for (let pass = 1; ; pass++) {
    let outcome: DeletionOutcome;
    try {
      outcome = await prisma.$transaction((tx) => deleteLocked(tx, userId, accountIds, groupIds), GROUP_TX_OPTIONS);
    } catch (error) {
      if (!(error instanceof LockSetChanged)) throw error;
      // Joining groups as fast as this locks them: answer like any other lock contention.
      if (pass >= MAX_LOCK_PASSES) throw new RequestError("The server is busy, please try again", 503);
      accountIds = error.accountIds;
      groupIds = error.groupIds;
      continue;
    }
    await fanOut(outcome);
    return;
  }
}
