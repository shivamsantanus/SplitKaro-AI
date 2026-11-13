import { NextResponse } from "next/server";
import { getAuthSession } from "@/lib/session";
import prisma from "@/lib/prisma";
import { displayName, findUserByEmailWithSelect, lockUsersForWrite } from "@/lib/users";
import { getCache, setCache } from "@/lib/cache";
import { invalidateUserCaches } from "@/lib/cache-invalidation";
import { publishUserEvent } from "@/lib/realtime";
import { RequestError, errorResponse, invalidBody, readJsonObject } from "@/lib/http";
import { beginIdempotent } from "@/lib/idempotency";
import { buildGroupLedger, buildViewerBalances, loadGroupLedgers, type LedgerDebtRow } from "@/lib/group-ledger";
import { toPaise } from "@/lib/debts";
import { LIMITS, cleanText } from "@/lib/validation";

type GroupMemberSummary = {
  groupId: string;
  userId: string;
  user: {
    name: string | null;
  };
};

type GroupTotalSpentSummary = {
  groupId: string;
  _sum: {
    amount: number | null;
  };
};

export async function POST(req: Request) {
  try {
    const session = await getAuthSession();

    if (!session?.user?.email) {
      return NextResponse.json(
        { message: "Unauthorized" },
        { status: 401 }
      );
    }

    const body = await readJsonObject(req);
    if (!body) return invalidBody();

    const name = cleanText(body.name, { field: "Group name", max: LIMITS.NAME_MAX, required: true });

    const user = await findUserByEmailWithSelect(session.user.email, {
      id: true,
    });

    if (!user) {
      return NextResponse.json(
        { message: "User not found" },
        { status: 404 }
      );
    }

    const idem = await beginIdempotent(req, user.id, body);
    if (idem.kind === "respond") return idem.response;

    let group;
    try {
      // Create group and add the user as ADMIN member in a transaction
      group = await prisma.$transaction(async (tx) => {
        // Waits out an account deletion in flight: an anonymised row must not become a new group's admin.
        if ((await lockUsersForWrite(tx, [user.id])).length > 0) throw new RequestError("User not found", 404);

        const newGroup = await tx.group.create({
          data: {
            name,
            createdById: user.id,
          },
        });

        await tx.groupMember.create({
          data: {
            groupId: newGroup.id,
            userId: user.id,
            role: "ADMIN",
          },
        });

        return newGroup;
      });
    } catch (error) {
      if (idem.kind === "claimed") await idem.release();
      throw error;
    }

    if (idem.kind === "claimed") await idem.complete(201, group);
    await invalidateUserCaches(user.id);
    // Lets the creator's open realtime streams subscribe to the new group now, not at their next re-check.
    await publishUserEvent(user.id, "GROUP_CREATED", { groupId: group.id });
    return NextResponse.json(group, { status: 201 });
  } catch (error) {
    return errorResponse("Group creation error", error);
  }
}

export async function GET(req: Request) {
  try {
    const session = await getAuthSession();

    if (!session?.user?.email) {
      return NextResponse.json(
        { message: "Unauthorized" },
        { status: 401 }
      );
    }

    const user = await findUserByEmailWithSelect(session.user.email, {
      id: true,
    });



    const { searchParams } = new URL(req.url);
    const includeArchived = searchParams.get("archived") === "true";

    if (!user) {
       return NextResponse.json({ message: "User not found" }, { status: 404 });
    }

    const cacheKey = `groups:${user.id}:${includeArchived ? "archived" : "active"}`;
    const cached = await getCache(cacheKey);
    if (cached) return NextResponse.json(cached);

    const memberships = await prisma.groupMember.findMany({
      where: {
        userId: user.id,
        group: {
          isArchived: includeArchived,
        },
      },
      select: {
        groupId: true,
        group: {
          select: {
            id: true,
            name: true,
            simplifyDebts: true,
          },
        },
      },
    });

    const groupIds = memberships.map((membership) => membership.groupId);

    const [members, totalSpentByGroup, ledgers] = await Promise.all([
      groupIds.length > 0 ? prisma.groupMember.findMany({
        where: {
          groupId: {
            in: groupIds,
          },
        },
        select: {
          groupId: true,
          userId: true,
          user: {
            select: {
              name: true,
            },
          },
        },
      }) : Promise.resolve([]),
      groupIds.length > 0 ? prisma.expense.groupBy({
        by: ["groupId"],
        where: {
          groupId: {
            in: groupIds,
          },
        },
        _sum: {
          amount: true,
        },
      }) : Promise.resolve([]),
      // Full ledgers (former members included), so the list matches the group detail view.
      loadGroupLedgers(prisma, groupIds),
    ]);

    const membersByGroup = new Map<string, GroupMemberSummary[]>();
    const totalSpentMap = new Map<string, number>();

    for (const member of members) {
      const groupMembers = membersByGroup.get(member.groupId) ?? [];
      groupMembers.push(member);
      membersByGroup.set(member.groupId, groupMembers);
    }

    for (const summary of totalSpentByGroup as GroupTotalSpentSummary[]) {
      totalSpentMap.set(summary.groupId, summary._sum.amount ?? 0);
    }

    const groups: Array<{
      id: string;
      name: string;
      totalSpent: number;
      yourBalance: number;
      debts: (Omit<LedgerDebtRow, "isFormerMember"> & { isFormerMember?: boolean })[];
      members: string[];
      simplifyDebts?: boolean;
      isSolo?: boolean;
    }> = memberships.map((membership) => {
      const groupMembers = membersByGroup.get(membership.groupId) ?? [];
      const ledger = ledgers.get(membership.groupId) ?? buildGroupLedger(membership.groupId, [], [], []);
      const balances = buildViewerBalances(ledger, user.id, membership.group.simplifyDebts);

      return {
        id: membership.group.id,
        name: membership.group.name,
        totalSpent: totalSpentMap.get(membership.groupId) ?? 0,
        yourBalance: balances.yourBalance,
        debts: balances.debts,
        members: groupMembers.map(member => member.user.name?.substring(0, 2).toUpperCase() || "??"),
        simplifyDebts: membership.group.simplifyDebts,
      };
    });

    // Individual (Group-less) Transactions
    const [soloExpensesPaid, soloExpensesOwed, soloSettlements] = await Promise.all([
      prisma.expense.findMany({
        where: { groupId: null, paidById: user.id },
        include: { splits: { include: { user: { select: { id: true, name: true } } } } }
      }),
      prisma.expenseSplit.findMany({
        where: { userId: user.id, expense: { groupId: null, paidById: { not: user.id } } },
        include: { expense: { include: { payer: { select: { id: true, name: true } } } } }
      }),
      prisma.settlement.findMany({
        where: { groupId: null, OR: [{ payerId: user.id }, { receiverId: user.id }] },
        include: { payer: { select: { id: true, name: true } }, receiver: { select: { id: true, name: true } } }
      })
    ]);

    // Process Solo Transactions into a virtual "Group" for easier frontend consumption
    // Summed in whole paise like the group ledger: float sums of legacy half-paisa splits leave a residue no payment can clear.
    const soloPairwise: Record<string, { userId: string, name: string, paise: number }> = {};

    // 1. Solo Expenses Paid by Me
    soloExpensesPaid.forEach(exp => {
      exp.splits.forEach(split => {
        if (split.userId !== user.id) {
          if (!soloPairwise[split.userId]) {
            soloPairwise[split.userId] = {
              userId: split.userId,
              name: displayName(split.user),
              paise: 0,
            };
          }
          soloPairwise[split.userId].paise += toPaise(split.amount);
        }
      });
    });

    // 2. Solo Expenses Owed by Me
    soloExpensesOwed.forEach(split => {
      const payerId = split.expense.paidById;
      const payerName = displayName(split.expense.payer);
      if (!soloPairwise[payerId]) soloPairwise[payerId] = { userId: payerId, name: payerName, paise: 0 };
      soloPairwise[payerId].paise -= toPaise(split.amount);
    });

    // 3. Solo Settlements
    soloSettlements.forEach(sett => {
      if (sett.payerId === user.id) {
        if (!soloPairwise[sett.receiverId]) {
          soloPairwise[sett.receiverId] = {
            userId: sett.receiverId,
            name: displayName(sett.receiver),
            paise: 0,
          };
        }
        soloPairwise[sett.receiverId].paise += toPaise(sett.amount);
      } else if (sett.receiverId === user.id) {
        if (!soloPairwise[sett.payerId]) {
          soloPairwise[sett.payerId] = {
            userId: sett.payerId,
            name: displayName(sett.payer),
            paise: 0,
          };
        }
        soloPairwise[sett.payerId].paise -= toPaise(sett.amount);
      }
    });

    const soloPairs = Object.values(soloPairwise).filter(d => d.paise !== 0);
    const soloDebts = soloPairs.map(({ userId, name, paise }) => ({ userId, name, amount: paise / 100 }));
    const soloBalance = soloPairs.reduce((acc, d) => acc + d.paise, 0) / 100;

    const groupList = groups.filter(g => g !== null);

    if (soloDebts.length > 0) {
      groupList.push({
        id: "solo-transactions",
        name: "Individual Payments",
        totalSpent: soloExpensesPaid.reduce((acc, e) => acc + e.amount, 0),
        yourBalance: soloBalance,
        debts: soloDebts,
        members: ["👤"],
        isSolo: true
      });
    }

    await setCache(cacheKey, groupList, 120);
    return NextResponse.json(groupList);
  } catch (error) {
    return errorResponse("Failed to fetch groups", error);
  }
}
