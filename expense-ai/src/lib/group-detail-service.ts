import prisma from "@/lib/prisma";
import { displayName } from "@/lib/users";
import { getCache, setCache } from "@/lib/cache";
import { RequestError } from "@/lib/http";
import { buildGroupLedger, buildViewerBalances } from "@/lib/group-ledger";
import { toPaise } from "@/lib/debts";
import { canManageGroupExpense, canUndoGroupSettlement, isGroupAdminRole } from "@/lib/entry-permissions";

const soloParticipantSelect = { id: true, name: true, isPlaceholder: true } as const;
const soloPayerSelect = { ...soloParticipantSelect, placeholderOwnerId: true } as const;

export const FEED_DEFAULT_LIMIT = 30;
export const FEED_MAX_LIMIT = 100;

export type GroupViewer = { id: string; name?: string | null; email: string };

// Cached copies come back from JSON, so dates may be ISO strings rather than Date objects.
type TimeValue = Date | string;

type DetailExpense = {
  id: string;
  amount: number;
  category: string | null;
  paidById: string;
  transactionDate: TimeValue;
  createdAt: TimeValue;
  splits: { userId: string; amount: number }[];
};

type DetailSettlement = {
  id: string;
  amount: number;
  payerId: string;
  receiverId: string;
  createdAt: TimeValue;
};

export type GroupDetailPayload = {
  id: string;
  expenses: DetailExpense[];
  settlements: DetailSettlement[];
  [key: string]: unknown;
};

export async function getGroupDetail(groupId: string, viewer: GroupViewer): Promise<GroupDetailPayload> {
  // Before the cache read so a departed member's live entry is never served; a deleted group is a 403 too.
  if (groupId !== "solo-transactions") {
    const membership = await prisma.groupMember.findUnique({
      where: { groupId_userId: { groupId, userId: viewer.id } },
      select: { id: true },
    });
    if (!membership) throw new RequestError("You are not a member of this group", 403);
  }

  const cacheKey = `group:${groupId}:${viewer.id}`;
  const cached = await getCache<GroupDetailPayload>(cacheKey);
  if (cached) return cached;

  if (groupId === "solo-transactions") {
    const soloResult = await buildSoloDetail(viewer);
    await setCache(cacheKey, soloResult, 300);
    return soloResult;
  }

  const groupResult = await buildGroupDetail(groupId, viewer.id);
  await setCache(cacheKey, groupResult, 120);
  return groupResult;
}

function withoutCreator<T extends { createdById: string | null }>(row: T): Omit<T, "createdById"> {
  const copy: Partial<T> = { ...row };
  delete copy.createdById;
  return copy as Omit<T, "createdById">;
}

async function buildSoloDetail(viewer: GroupViewer) {
  const [soloExpensesPaid, soloExpensesOwed, soloSettlements] = await Promise.all([
    // Full view: a guest cannot sign in, so its owner acts as the payer of what the guest paid; and
    // whoever added a payment edits it (Q33), so they see every share they entered.
    prisma.expense.findMany({
      where: {
        groupId: null,
        OR: [
          { paidById: viewer.id },
          { payer: { isPlaceholder: true, placeholderOwnerId: viewer.id } },
          { createdById: viewer.id },
        ],
      },
      include: {
        payer: { select: soloPayerSelect },
        splits: { include: { user: { select: soloParticipantSelect } } }
      }
    }),
    // A non-payer sees only the payer and their own share, never the other participants.
    prisma.expenseSplit.findMany({
      where: { userId: viewer.id, expense: { groupId: null, paidById: { not: viewer.id } } },
      include: { expense: { include: {
        payer: { select: soloParticipantSelect },
        splits: { where: { userId: viewer.id }, include: { user: { select: soloParticipantSelect } } }
      } } }
    }),
    prisma.settlement.findMany({
      where: { groupId: null, OR: [{ payerId: viewer.id }, { receiverId: viewer.id }] },
      include: { payer: { select: soloParticipantSelect }, receiver: { select: soloParticipantSelect } }
    })
  ]);

  const fullViewExpenseIds = new Set(soloExpensesPaid.map((exp) => exp.id));
  // createdById and the guest owner are stripped: on a trimmed row they could name a hidden co-participant.
  const allSoloExpenses = [
    ...soloExpensesPaid.map(({ createdById, payer: { placeholderOwnerId, ...payer }, ...exp }) => {
      const youActAsPayer = exp.paidById === viewer.id || (payer.isPlaceholder && placeholderOwnerId === viewer.id);
      return { ...exp, payer, youActAsPayer, canManage: createdById ? createdById === viewer.id : youActAsPayer };
    }),
    ...soloExpensesOwed
      .filter((split) => !fullViewExpenseIds.has(split.expenseId))
      .map(({ expense }) => ({ ...withoutCreator(expense), youActAsPayer: false, canManage: false }))
  ].sort((a,b) => b.createdAt.getTime() - a.createdAt.getTime());

  // Construct unique members
  const memberMap = new Map<string, { userId: string; user: { name: string | null; email?: string } }>();
  memberMap.set(viewer.id, { userId: viewer.id, user: { name: viewer.name || "You", email: viewer.email } });
  allSoloExpenses.forEach(exp => {
    memberMap.set(exp.paidById, { userId: exp.paidById, user: exp.payer });
    exp.splits.forEach((split) => {
      memberMap.set(split.userId, { userId: split.userId, user: split.user });
    });
  });
  soloSettlements.forEach((sett) => {
    memberMap.set(sett.payerId, { userId: sett.payerId, user: sett.payer });
    memberMap.set(sett.receiverId, { userId: sett.receiverId, user: sett.receiver });
  });

  // Summed in whole paise like the group ledger: float sums of legacy half-paisa splits leave a residue no payment can clear.
  const pairwiseDebts: Record<string, { userId: string; name: string; paise: number }> = {};
  memberMap.forEach((m) => {
    if (m.userId !== viewer.id) {
      pairwiseDebts[m.userId] = { userId: m.userId, name: displayName(m.user), paise: 0 };
    }
  });

  allSoloExpenses.forEach((exp) => {
    if (exp.paidById === viewer.id) {
      exp.splits.forEach((split) => {
        if (split.userId !== viewer.id && pairwiseDebts[split.userId]) pairwiseDebts[split.userId].paise += toPaise(split.amount);
      });
    } else {
      const mySplit = exp.splits.find((s) => s.userId === viewer.id);
      if (mySplit && pairwiseDebts[exp.paidById]) pairwiseDebts[exp.paidById].paise -= toPaise(mySplit.amount);
    }
  });

  soloSettlements.forEach((sett) => {
    if (sett.payerId === viewer.id) {
      if (pairwiseDebts[sett.receiverId]) pairwiseDebts[sett.receiverId].paise += toPaise(sett.amount);
    } else if (sett.receiverId === viewer.id) {
      if (pairwiseDebts[sett.payerId]) pairwiseDebts[sett.payerId].paise -= toPaise(sett.amount);
    }
  });

  return {
    id: "solo-transactions",
    name: "Individual Payments",
    isSolo: true,
    simplifyDebts: false,
    members: Array.from(memberMap.values()),
    expenses: allSoloExpenses,
    // The viewer is always one side of these, and either side may undo (Q31).
    settlements: soloSettlements.map((settlement) => ({ ...withoutCreator(settlement), canUndo: true })),
    debts: Object.values(pairwiseDebts)
      .filter(d => d.paise !== 0)
      .map(({ userId, name, paise }) => ({ userId, name, amount: paise / 100 }))
  };
}

async function buildGroupDetail(groupId: string, viewerId: string) {
  const [group, members, expenses, settlements] = await Promise.all([
    prisma.group.findUnique({
      where: { id: groupId },
      select: {
        id: true,
        name: true,
        isArchived: true,
        simplifyDebts: true,
        createdAt: true,
        updatedAt: true,
        createdById: true,
      },
    }),
    prisma.groupMember.findMany({
      where: {
        groupId,
      },
      select: {
        id: true,
        role: true,
        createdAt: true,
        groupId: true,
        userId: true,
        user: {
          select: {
            id: true,
            name: true,
            email: true,
            upiId: true,
            isPlaceholder: true,
          },
        },
      },
    }),
    prisma.expense.findMany({
      where: { groupId },
      orderBy: { transactionDate: "desc" },
      select: {
        id: true,
        description: true,
        category: true,
        amount: true,
        transactionDate: true,
        createdAt: true,
        updatedAt: true,
        groupId: true,
        paidById: true,
        createdById: true,
        payer: { select: { name: true, isPlaceholder: true } },
        splits: {
          select: {
            id: true,
            amount: true,
            expenseId: true,
            userId: true,
            user: { select: { name: true } },
          },
        },
      },
    }),
    prisma.settlement.findMany({
      where: {
        groupId,
      },
      orderBy: {
        createdAt: "desc",
      },
      select: {
        id: true,
        amount: true,
        createdAt: true,
        groupId: true,
        payerId: true,
        receiverId: true,
        createdById: true,
        payer: {
          select: {
            id: true,
            name: true,
            isPlaceholder: true,
          },
        },
        receiver: {
          select: {
            id: true,
            name: true,
            isPlaceholder: true,
          },
        },
      },
    }),
  ]);

  if (!group) throw new RequestError("Group not found", 404);

  // Full ledger: rows naming a former member stay visible, flagged isFormerMember.
  const ledger = buildGroupLedger(groupId, members, expenses, settlements);
  const { debts, groupDebts, payeeIds } = buildViewerBalances(ledger, viewerId, group.simplifyDebts);

  const upiCandidateIds = members
    .filter((member) => !member.user.isPlaceholder && member.user.upiId && payeeIds.has(member.userId))
    .map((member) => member.userId);
  // Only payees who have acted in the group, so a fabricated "paid by" expense can't unlock a UPI ID.
  const actedIds = new Set<string>([group.createdById]);
  if (upiCandidateIds.some((id) => !actedIds.has(id))) {
    const acted = await prisma.activity.findMany({
      where: { groupId, userId: { in: upiCandidateIds } },
      distinct: ["userId"],
      select: { userId: true },
    });
    acted.forEach((activity) => actedIds.add(activity.userId));
  }

  const visibleMembers = members.map((member) => {
    const canSeeUpi =
      member.userId === viewerId ||
      (!member.user.isPlaceholder && payeeIds.has(member.userId) && actedIds.has(member.userId));
    return { ...member, user: { ...member.user, upiId: canSeeUpi ? member.user.upiId : null } };
  });

  // Per-viewer flags are safe to cache: the key is per viewer, and member and role changes clear it.
  const roster = {
    memberIds: new Set(members.map((member) => member.userId)),
    adminIds: new Set(members.filter((member) => isGroupAdminRole(member.role)).map((member) => member.userId)),
  };
  const viewerIsAdmin = roster.adminIds.has(viewerId);
  const expenseRows = expenses.map(({ createdById, ...expense }) => ({
    ...expense,
    canManage: canManageGroupExpense({ ...expense, createdById }, viewerId, roster),
  }));
  const settlementRows = settlements.map(({ createdById, ...settlement }) => ({
    ...settlement,
    canUndo: canUndoGroupSettlement({ ...settlement, createdById }, viewerId, viewerIsAdmin),
  }));

  return { ...group, members: visibleMembers, expenses: expenseRows, settlements: settlementRows, debts, groupDebts };
}

// The web's Insights, computed over every expense so a paged client shows the same numbers.
export function toGroupSummary(detail: GroupDetailPayload, viewerId: string) {
  const { expenses, settlements, ...rest } = detail;
  const categoryTotals = new Map<string, { total: number; count: number }>();
  let total = 0;
  let myShare = 0;
  let iPaid = 0;
  for (const expense of expenses) {
    total += expense.amount;
    myShare += expense.splits.find((split) => split.userId === viewerId)?.amount ?? 0;
    if (expense.paidById === viewerId) iPaid += expense.amount;
    const category = expense.category || "OTHER";
    const entry = categoryTotals.get(category) ?? { total: 0, count: 0 };
    entry.total += expense.amount;
    entry.count += 1;
    categoryTotals.set(category, entry);
  }
  const settledOut = settlements
    .filter((settlement) => settlement.payerId === viewerId)
    .reduce((sum, settlement) => sum + settlement.amount, 0);
  const categories = Array.from(categoryTotals, ([category, entry]) => ({ category, ...entry }))
    .sort((left, right) => right.total - left.total);

  return {
    ...rest,
    stats: {
      expenseCount: expenses.length,
      settlementCount: settlements.length,
      total,
      myShare,
      iPaid,
      settledOut,
      categories,
    },
  };
}

type FeedCursor = { t: number; id: string };

export function parseFeedQuery(searchParams: URLSearchParams): { limit: number; cursor: FeedCursor | null } {
  const rawLimit = searchParams.get("limit");
  let limit = FEED_DEFAULT_LIMIT;
  if (rawLimit !== null) {
    if (!/^\d{1,3}$/.test(rawLimit)) throw new RequestError("Invalid limit", 400);
    limit = Number(rawLimit);
    if (limit < 1 || limit > FEED_MAX_LIMIT) throw new RequestError("Invalid limit", 400);
  }

  const rawCursor = searchParams.get("cursor");
  if (rawCursor === null || rawCursor === "") return { limit, cursor: null };
  return { limit, cursor: decodeCursor(rawCursor) };
}

function decodeCursor(raw: string): FeedCursor {
  if (raw.length > 200 || !/^[A-Za-z0-9_-]+$/.test(raw)) throw new RequestError("Invalid cursor", 400);
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(raw, "base64url").toString("utf8"));
  } catch {
    throw new RequestError("Invalid cursor", 400);
  }
  if (
    typeof parsed !== "object" || parsed === null ||
    !Number.isSafeInteger((parsed as FeedCursor).t) ||
    typeof (parsed as FeedCursor).id !== "string" ||
    (parsed as FeedCursor).id.length === 0 || (parsed as FeedCursor).id.length > 64
  ) {
    throw new RequestError("Invalid cursor", 400);
  }
  return { t: (parsed as FeedCursor).t, id: (parsed as FeedCursor).id };
}

function encodeCursor(cursor: FeedCursor): string {
  return Buffer.from(JSON.stringify(cursor)).toString("base64url");
}

// Same order as the web's merged feed (transactionDate, else createdAt, newest first), with the id
// as a tie-break so a keyset cursor never skips or repeats rows that share a timestamp.
export function toGroupFeedPage(detail: GroupDetailPayload, limit: number, cursor: FeedCursor | null) {
  const items = [
    ...detail.expenses.map((expense) => ({ t: new Date(expense.transactionDate || expense.createdAt).getTime(), item: { kind: "expense" as const, ...expense } })),
    ...detail.settlements.map((settlement) => ({ t: new Date(settlement.createdAt).getTime(), item: { kind: "settlement" as const, ...settlement } })),
  ].sort((a, b) => b.t - a.t || (a.item.id < b.item.id ? 1 : a.item.id > b.item.id ? -1 : 0));

  const start = cursor
    ? items.findIndex(({ t, item }) => t < cursor.t || (t === cursor.t && item.id < cursor.id))
    : 0;
  const page = start === -1 ? [] : items.slice(start, start + limit);
  const last = page[page.length - 1];
  const hasMore = start !== -1 && start + limit < items.length;

  return {
    items: page.map(({ item }) => item),
    nextCursor: hasMore && last ? encodeCursor({ t: last.t, id: last.item.id }) : null,
  };
}
