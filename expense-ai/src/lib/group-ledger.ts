import type { Prisma } from "@/generated/prisma";
import {
  buildNetBalances,
  buildPairwiseTransfers,
  describeTransfers,
  getUserDebtSummaries,
  isSettledAmount,
  simplifyGroupDebts,
  type GroupDebt,
} from "@/lib/debts";
import { RequestError } from "@/lib/http";
import { displayName } from "@/lib/users";

export type LedgerClient = Prisma.TransactionClient;

export const GROUP_TX_OPTIONS = { maxWait: 10000, timeout: 20000 } as const;

export const UNSETTLED_LEAVE_MESSAGE = "You can only leave after all your balances in this group are settled.";
export const UNSETTLED_REMOVE_MESSAGE =
  "A member can only be removed after all of their balances in this group are settled.";

export class LedgerConflictError extends RequestError {
  readonly code: string;

  constructor(message: string, code: string) {
    super(message, 409);
    this.code = code;
  }
}

export const groupUnsettledError = () =>
  new LedgerConflictError("Settle all balances before deleting this group", "GROUP_UNSETTLED");
export const expenseHasFormerMemberError = () =>
  new LedgerConflictError("This expense involves someone who left the group", "EXPENSE_HAS_FORMER_MEMBER");
// A deleted account's balances were zero when it went and must stay zero, as for someone who left a group.
export const participantDeletedError = () =>
  new LedgerConflictError("This payment involves a deleted account", "PARTICIPANT_DELETED");
export const formerMemberBalancesError = () =>
  new LedgerConflictError(
    "Someone who left this group still has balances, so debts must stay simplified",
    "FORMER_MEMBER_BALANCES"
  );

export type LockedGroup = {
  id: string;
  isArchived: boolean;
  simplifyDebts: boolean;
  createdById: string;
};

// Prisma has no row-lock API; locking the Group row first serializes every membership,
// settings and ledger decision for that group without bumping updatedAt. Prisma's tx timeout
// cannot interrupt a blocked statement, so SET LOCAL lock_timeout bounds each wait for the rest
// of this transaction (55P03 maps to a 503 in errorResponse); SET LOCAL is pgbouncer-safe.
export async function lockGroupForUpdate(tx: LedgerClient, groupId: string): Promise<LockedGroup | null> {
  await tx.$executeRaw`SET LOCAL lock_timeout = '5s'`;
  const rows = await tx.$queryRaw<LockedGroup[]>`SELECT id, "isArchived", "simplifyDebts", "createdById" FROM "Group" WHERE id = ${groupId} FOR UPDATE`;
  return rows[0] ?? null;
}

// FOR SHARE lets ledger writes run side by side while still blocking a concurrent exit, delete or toggle.
export async function lockGroupForShare(tx: LedgerClient, groupId: string): Promise<LockedGroup | null> {
  await tx.$executeRaw`SET LOCAL lock_timeout = '5s'`;
  const rows = await tx.$queryRaw<LockedGroup[]>`SELECT id, "isArchived", "simplifyDebts", "createdById" FROM "Group" WHERE id = ${groupId} FOR SHARE`;
  return rows[0] ?? null;
}

type NamedRef = { name: string | null } | null | undefined;

export type LedgerMemberInput = { userId: string; user: { name: string | null } };
export type LedgerExpenseInput = {
  paidById: string;
  payer?: NamedRef;
  splits: { userId: string; amount: number; user?: NamedRef }[];
};
export type LedgerSettlementInput = {
  payerId: string;
  receiverId: string;
  amount: number;
  payer?: NamedRef;
  receiver?: NamedRef;
};

export type LedgerExpense = { paidById: string; splits: { userId: string; amount: number }[] };
export type LedgerSettlement = { payerId: string; receiverId: string; amount: number };

export type GroupLedger = {
  groupId: string;
  memberIds: Set<string>;
  // Current members first (in member order), then everyone else the ledger names.
  participantIds: string[];
  formerMemberIds: Set<string>;
  names: Map<string, string>;
  expenses: LedgerExpense[];
  settlements: LedgerSettlement[];
};

export type LedgerDebtRow = { userId: string; name: string; amount: number; isFormerMember: boolean };
export type LedgerGroupDebtRow = GroupDebt & { isFormerMember: boolean };
export type LedgerTransfer = { fromUserId: string; toUserId: string; amount: number };

export type ViewerBalances = {
  debts: LedgerDebtRow[];
  groupDebts: LedgerGroupDebtRow[];
  transfers: LedgerTransfer[];
  yourBalance: number;
  payeeIds: Set<string>;
};

// Names may come from the rows themselves (detail route) or from a User lookup (loader).
export function buildGroupLedger(
  groupId: string,
  members: LedgerMemberInput[],
  expenses: LedgerExpenseInput[],
  settlements: LedgerSettlementInput[],
  extraNames?: Map<string, string>
): GroupLedger {
  const memberIds = new Set(members.map((member) => member.userId));
  const participantIds = Array.from(memberIds);
  const seen = new Set(memberIds);
  const names = new Map<string, string>();
  for (const member of members) names.set(member.userId, displayName(member.user));

  const note = (userId: string, ref?: NamedRef) => {
    if (!seen.has(userId)) {
      seen.add(userId);
      participantIds.push(userId);
    }
    if (!names.has(userId)) {
      const extra = extraNames?.get(userId);
      if (extra !== undefined) names.set(userId, extra);
      else if (ref) names.set(userId, displayName(ref));
    }
  };

  const ledgerExpenses: LedgerExpense[] = expenses.map((expense) => {
    note(expense.paidById, expense.payer);
    return {
      paidById: expense.paidById,
      splits: expense.splits.map((split) => {
        note(split.userId, split.user);
        return { userId: split.userId, amount: split.amount };
      }),
    };
  });

  const ledgerSettlements: LedgerSettlement[] = settlements.map((settlement) => {
    note(settlement.payerId, settlement.payer);
    note(settlement.receiverId, settlement.receiver);
    return { payerId: settlement.payerId, receiverId: settlement.receiverId, amount: settlement.amount };
  });

  // A participant whose name never arrived (no ref, no lookup row) still gets a label.
  for (const id of participantIds) if (!names.has(id)) names.set(id, displayName({ name: null }));

  return {
    groupId,
    memberIds,
    participantIds,
    formerMemberIds: new Set(participantIds.filter((id) => !memberIds.has(id))),
    names,
    expenses: ledgerExpenses,
    settlements: ledgerSettlements,
  };
}

export async function loadGroupLedgers(client: LedgerClient, groupIds: string[]): Promise<Map<string, GroupLedger>> {
  const ledgers = new Map<string, GroupLedger>();
  const ids = Array.from(new Set(groupIds));
  // Empty group list: nothing to query.
  if (ids.length === 0) return ledgers;

  const [members, expenses, settlements] = await Promise.all([
    client.groupMember.findMany({
      where: { groupId: { in: ids } },
      select: { groupId: true, userId: true, user: { select: { name: true } } },
    }),
    client.expense.findMany({
      where: { groupId: { in: ids } },
      select: { groupId: true, paidById: true, splits: { select: { userId: true, amount: true } } },
    }),
    client.settlement.findMany({
      where: { groupId: { in: ids } },
      select: { groupId: true, payerId: true, receiverId: true, amount: true },
    }),
  ]);

  const membersByGroup = new Map<string, LedgerMemberInput[]>();
  const expensesByGroup = new Map<string, LedgerExpenseInput[]>();
  const settlementsByGroup = new Map<string, LedgerSettlementInput[]>();
  const push = <T>(map: Map<string, T[]>, key: string, value: T) => {
    const list = map.get(key);
    if (list) list.push(value);
    else map.set(key, [value]);
  };
  for (const member of members) push(membersByGroup, member.groupId, member);
  for (const expense of expenses) if (expense.groupId) push(expensesByGroup, expense.groupId, expense);
  for (const settlement of settlements) if (settlement.groupId) push(settlementsByGroup, settlement.groupId, settlement);

  // A former member of one group may still be a member of another loaded group: their name
  // comes from that membership row, and only ids in no loaded group are looked up.
  const knownNames = new Map<string, string>();
  for (const member of members) knownNames.set(member.userId, displayName(member.user));
  const missing = new Set<string>();
  const want = (id: string) => {
    if (!knownNames.has(id)) missing.add(id);
  };
  for (const expense of expenses) {
    want(expense.paidById);
    for (const split of expense.splits) want(split.userId);
  }
  for (const settlement of settlements) {
    want(settlement.payerId);
    want(settlement.receiverId);
  }

  if (missing.size > 0) {
    const rows = await client.user.findMany({
      where: { id: { in: Array.from(missing) } },
      select: { id: true, name: true },
    });
    for (const row of rows) knownNames.set(row.id, displayName(row));
  }

  for (const groupId of ids) {
    ledgers.set(
      groupId,
      buildGroupLedger(
        groupId,
        membersByGroup.get(groupId) ?? [],
        expensesByGroup.get(groupId) ?? [],
        settlementsByGroup.get(groupId) ?? [],
        knownNames
      )
    );
  }
  return ledgers;
}

export async function loadGroupLedger(client: LedgerClient, groupId: string): Promise<GroupLedger> {
  const ledgers = await loadGroupLedgers(client, [groupId]);
  return ledgers.get(groupId) ?? buildGroupLedger(groupId, [], [], []);
}

function participantInfo(ledger: GroupLedger) {
  return ledger.participantIds.map((userId) => ({ userId, name: ledger.names.get(userId) ?? displayName({ name: null }) }));
}

export function computeNetBalances(ledger: GroupLedger): Map<string, number> {
  return buildNetBalances(participantInfo(ledger), ledger.expenses, ledger.settlements);
}

export function computeGroupTransfers(ledger: GroupLedger, simplifyDebts: boolean): LedgerTransfer[] {
  return simplifyDebts
    ? simplifyGroupDebts(computeNetBalances(ledger))
    : buildPairwiseTransfers(participantInfo(ledger), ledger.expenses, ledger.settlements);
}

function viewerDebts(ledger: GroupLedger, userId: string, transfers: LedgerTransfer[]): LedgerDebtRow[] {
  return getUserDebtSummaries(userId, participantInfo(ledger), transfers).map((debt) => ({
    ...debt,
    isFormerMember: ledger.formerMemberIds.has(debt.userId),
  }));
}

// Positive amount => that participant owes userId; negative => userId owes them.
export function computePairwise(ledger: GroupLedger, userId: string): LedgerDebtRow[] {
  return viewerDebts(ledger, userId, computeGroupTransfers(ledger, false));
}

export function buildViewerBalances(ledger: GroupLedger, viewerId: string, simplifyDebts: boolean): ViewerBalances {
  const transfers = computeGroupTransfers(ledger, simplifyDebts);
  const debts = viewerDebts(ledger, viewerId, transfers);
  const groupDebts = describeTransfers(participantInfo(ledger), transfers).map((row) => ({
    ...row,
    isFormerMember: ledger.formerMemberIds.has(row.fromUserId) || ledger.formerMemberIds.has(row.toUserId),
  }));
  // A former member is never a payee, so their UPI ID can't be unlocked through a leftover debt.
  const payeeIds = new Set(
    transfers
      .filter(
        (transfer) =>
          transfer.fromUserId === viewerId && !isSettledAmount(transfer.amount) && ledger.memberIds.has(transfer.toUserId)
      )
      .map((transfer) => transfer.toUserId)
  );
  return {
    debts,
    groupDebts,
    transfers,
    yourBalance: computeNetBalances(ledger).get(viewerId) ?? 0,
    payeeIds,
  };
}

export function formerMemberIdsIn(
  ledger: Pick<GroupLedger, "formerMemberIds">,
  userIds: Iterable<string>
): string[] {
  const found = new Set<string>();
  for (const id of userIds) if (ledger.formerMemberIds.has(id)) found.add(id);
  return Array.from(found);
}

export function assertNoFormerMemberInvolved(ledger: Pick<GroupLedger, "formerMemberIds">, userIds: Iterable<string>) {
  if (formerMemberIdsIn(ledger, userIds).length > 0) throw expenseHasFormerMemberError();
}

// Settled means zero paise, the same rule the displayed rows use, so a guard only blocks on a
// balance the user can see and settle (a 1-paisa rounding remainder included).
export function canExitGroup(ledger: GroupLedger, userId: string, simplifyDebts: boolean): boolean {
  if (simplifyDebts) {
    return isSettledAmount(computeNetBalances(ledger).get(userId) ?? 0);
  }
  return computePairwise(ledger, userId).length === 0;
}

export function isGroupSettled(ledger: GroupLedger): boolean {
  for (const net of computeNetBalances(ledger).values()) {
    if (!isSettledAmount(net)) return false;
  }
  return true;
}

export function hasFormerMemberResidue(ledger: GroupLedger): boolean {
  // No former member in the ledger: skip the O(participants^2) pairwise pass.
  if (ledger.formerMemberIds.size === 0) return false;
  return computeGroupTransfers(ledger, false).some(
    (transfer) => ledger.formerMemberIds.has(transfer.fromUserId) || ledger.formerMemberIds.has(transfer.toUserId)
  );
}

export type ExitKind = "leave" | "remove";

export async function assertCanExitGroup(
  tx: LedgerClient,
  groupId: string,
  userId: string,
  simplifyDebts: boolean,
  exit: ExitKind
) {
  const ledger = await loadGroupLedger(tx, groupId);
  if (!canExitGroup(ledger, userId, simplifyDebts)) {
    throw new RequestError(exit === "leave" ? UNSETTLED_LEAVE_MESSAGE : UNSETTLED_REMOVE_MESSAGE, 400, "MEMBER_UNSETTLED");
  }
}

export async function assertGroupSettled(tx: LedgerClient, groupId: string) {
  const ledger = await loadGroupLedger(tx, groupId);
  if (!isGroupSettled(ledger)) throw groupUnsettledError();
}

export async function assertNoFormerMemberResidue(tx: LedgerClient, groupId: string) {
  const ledger = await loadGroupLedger(tx, groupId);
  if (hasFormerMemberResidue(ledger)) throw formerMemberBalancesError();
}

// Deletes a locked group with everything that cascades from it. Guests cascade with the group;
// one still referenced outside it (legacy rows) is detached instead, so the RESTRICT foreign keys
// keep that outside history intact. Returns false when the group was already gone.
export async function removeGroupRows(tx: LedgerClient, groupId: string): Promise<boolean> {
  const outside = { OR: [{ groupId: null }, { groupId: { not: groupId } }] };
  const detached = await tx.user.findMany({
    where: {
      placeholderGroupId: groupId,
      OR: [
        { expensesPaid: { some: outside } },
        { expenseSplits: { some: { expense: outside } } },
        { settlementsSent: { some: outside } },
        { settlementsReceived: { some: outside } },
        { memberships: { some: { groupId: { not: groupId } } } },
      ],
    },
    select: { id: true },
  });
  if (detached.length > 0) {
    await tx.user.updateMany({
      where: { id: { in: detached.map((guest) => guest.id) } },
      data: { placeholderGroupId: null },
    });
  }

  // ExpenseSplit/Settlement user FKs are RESTRICT and guest users cascade from Group, so relying on cascade order breaks.
  await tx.expense.deleteMany({ where: { groupId } });
  await tx.settlement.deleteMany({ where: { groupId } });
  const { count } = await tx.group.deleteMany({ where: { id: groupId } });
  return count > 0;
}
