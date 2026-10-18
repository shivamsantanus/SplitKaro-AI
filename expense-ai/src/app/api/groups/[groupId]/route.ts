import { NextResponse } from "next/server";
import { getAuthSession } from "@/lib/session";
import prisma from "@/lib/prisma";
import { publishGroupEvent } from "@/lib/realtime";
import { buildNetBalances, buildPairwiseTransfers, describeTransfers, getUserDebtSummaries, simplifyGroupDebts } from "@/lib/debts";
import { displayName, findUserByEmailWithSelect } from "@/lib/users";
import { getCache, setCache } from "@/lib/cache";
import { invalidateGroupCaches } from "@/lib/cache-invalidation";
import { RequestError, errorResponse, invalidBody, readJsonObject } from "@/lib/http";

const soloParticipantSelect = { id: true, name: true, isPlaceholder: true } as const;

export async function GET(
  req: Request,
  { params }: { params: Promise<{ groupId: string }> }
) {
  try {
    const session = await getAuthSession();

    if (!session?.user?.email) {
      return NextResponse.json(
        { message: "Unauthorized" },
        { status: 401 }
      );
    }

    // Await params in Next.js 15+ / 16
    const { groupId } = await params;

    const user = await findUserByEmailWithSelect(session.user.email, {
      id: true,
    });

    if (!user) {
      return NextResponse.json({ message: "User not found" }, { status: 404 });
    }

    // Before the cache read so a departed member's live entry is never served; a deleted group is a 403 too.
    if (groupId !== "solo-transactions") {
      const membership = await prisma.groupMember.findUnique({
        where: { groupId_userId: { groupId, userId: user.id } },
        select: { id: true },
      });

      if (!membership) {
        return NextResponse.json(
          { message: "You are not a member of this group" },
          { status: 403 }
        );
      }
    }

    const cacheKey = `group:${groupId}:${user.id}`;
    const cached = await getCache(cacheKey);
    if (cached) return NextResponse.json(cached);

    if (groupId === "solo-transactions") {
        const [soloExpensesPaid, soloExpensesOwed, soloSettlements] = await Promise.all([
          // A guest cannot sign in, so its owner acts as the payer of what the guest paid.
          prisma.expense.findMany({
            where: {
              groupId: null,
              OR: [{ paidById: user.id }, { payer: { isPlaceholder: true, placeholderOwnerId: user.id } }],
            },
            include: {
              payer: { select: soloParticipantSelect },
              splits: { include: { user: { select: soloParticipantSelect } } }
            }
          }),
          // A non-payer sees only the payer and their own share, never the other participants.
          prisma.expenseSplit.findMany({
            where: { userId: user.id, expense: { groupId: null, paidById: { not: user.id } } },
            include: { expense: { include: {
              payer: { select: soloParticipantSelect },
              splits: { where: { userId: user.id }, include: { user: { select: soloParticipantSelect } } }
            } } }
          }),
          prisma.settlement.findMany({
            where: { groupId: null, OR: [{ payerId: user.id }, { receiverId: user.id }] },
            include: { payer: { select: soloParticipantSelect }, receiver: { select: soloParticipantSelect } }
          })
        ]);

        const actingPayerExpenseIds = new Set(soloExpensesPaid.map((exp) => exp.id));
        const allSoloExpenses = [
          ...soloExpensesPaid.map((exp) => ({ ...exp, youActAsPayer: true })),
          ...soloExpensesOwed
            .filter((split) => !actingPayerExpenseIds.has(split.expenseId))
            .map((split) => ({ ...split.expense, youActAsPayer: false }))
        ].sort((a,b) => b.createdAt.getTime() - a.createdAt.getTime());

        // Construct unique members
        const memberMap = new Map<string, { userId: string; user: { name: string | null; email?: string } }>();
        memberMap.set(user.id, { userId: user.id, user: { name: session.user.name || "You", email: session.user.email } });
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

        // Calculate debts logic similar to group but simplified
        const pairwiseDebts: Record<string, { userId: string; name: string; amount: number }> = {};
        memberMap.forEach((m) => {
            if (m.userId !== user.id) {
                pairwiseDebts[m.userId] = { userId: m.userId, name: displayName(m.user), amount: 0 };
            }
        });

        allSoloExpenses.forEach((exp) => {
            if (exp.paidById === user.id) {
                exp.splits.forEach((split) => {
                    if (split.userId !== user.id && pairwiseDebts[split.userId]) pairwiseDebts[split.userId].amount += split.amount;
                });
            } else {
                const mySplit = exp.splits.find((s) => s.userId === user.id);
                if (mySplit && pairwiseDebts[exp.paidById]) pairwiseDebts[exp.paidById].amount -= mySplit.amount;
            }
        });

        soloSettlements.forEach((sett) => {
            if (sett.payerId === user.id) {
                if (pairwiseDebts[sett.receiverId]) pairwiseDebts[sett.receiverId].amount += sett.amount;
            } else if (sett.receiverId === user.id) {
                if (pairwiseDebts[sett.payerId]) pairwiseDebts[sett.payerId].amount -= sett.amount;
            }
        });

        const soloResult = {
            id: "solo-transactions",
            name: "Individual Payments",
            isSolo: true,
            simplifyDebts: false,
            members: Array.from(memberMap.values()),
            expenses: allSoloExpenses,
            settlements: soloSettlements,
            debts: Object.values(pairwiseDebts).filter(d => Math.abs(d.amount) > 0.01)
        };
        await setCache(cacheKey, soloResult, 300);
        return NextResponse.json(soloResult);
    }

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
          payer: { select: { name: true } },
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
          payer: {
            select: {
              id: true,
              name: true,
            },
          },
          receiver: {
            select: {
              id: true,
              name: true,
            },
          },
        },
      }),
    ]);

    if (!group) {
      return NextResponse.json(
        { message: "Group not found" },
        { status: 404 }
      );
    }

    const activeMemberIds = new Set(members.map((member) => member.userId));
    activeMemberIds.add(user.id);
    const activeMembers = members
      .filter((member) => activeMemberIds.has(member.userId))
      .map((member) => ({
        userId: member.userId,
        name: displayName(member.user),
      }));

    const relevantExpenses = expenses
      .filter((expense) => activeMemberIds.has(expense.paidById))
      .map((expense) => ({
        paidById: expense.paidById,
        splits: expense.splits
          .filter((split) => activeMemberIds.has(split.userId))
          .map((split) => ({
            userId: split.userId,
            amount: split.amount,
          })),
      }));

    const relevantSettlements = settlements
      .filter((settlement) => activeMemberIds.has(settlement.payerId) && activeMemberIds.has(settlement.receiverId))
      .map((settlement) => ({
        payerId: settlement.payerId,
        receiverId: settlement.receiverId,
        amount: settlement.amount,
      }));

    let debtsArray: Array<{ userId: string; name: string; amount: number }>;
    let groupTransfers: Array<{ fromUserId: string; toUserId: string; amount: number }>;

    if (group.simplifyDebts) {
      const balances = buildNetBalances(activeMembers, relevantExpenses, relevantSettlements);
      groupTransfers = simplifyGroupDebts(balances);
      debtsArray = getUserDebtSummaries(user.id, activeMembers, groupTransfers);
    } else {
      const pairwiseDebts: Record<string, { userId: string; name: string; amount: number }> = {};

      members.forEach((member) => {
        if (member.userId !== user.id) {
          pairwiseDebts[member.userId] = {
            userId: member.userId,
            name: displayName(member.user),
            amount: 0,
          };
        }
      });

      expenses.forEach((exp) => {
        if (!activeMemberIds.has(exp.paidById)) {
          return;
        }

        if (exp.paidById === user.id) {
          exp.splits.forEach((split) => {
            if (
              activeMemberIds.has(split.userId) &&
              split.userId !== user.id &&
              pairwiseDebts[split.userId]
            ) {
              pairwiseDebts[split.userId].amount += split.amount;
            }
          });
        } else {
          const mySplit = exp.splits.find((split) => split.userId === user.id);
          if (mySplit && pairwiseDebts[exp.paidById]) {
            pairwiseDebts[exp.paidById].amount -= mySplit.amount;
          }
        }
      });

      settlements.forEach((settlement) => {
        if (!activeMemberIds.has(settlement.payerId) || !activeMemberIds.has(settlement.receiverId)) {
          return;
        }

        if (settlement.payerId === user.id) {
          if (pairwiseDebts[settlement.receiverId]) {
            pairwiseDebts[settlement.receiverId].amount += settlement.amount;
          }
        } else if (settlement.receiverId === user.id) {
          if (pairwiseDebts[settlement.payerId]) {
            pairwiseDebts[settlement.payerId].amount -= settlement.amount;
          }
        }
      });

      debtsArray = Object.values(pairwiseDebts).filter((debt) => Math.abs(debt.amount) > 0.01);
      groupTransfers = buildPairwiseTransfers(activeMembers, relevantExpenses, relevantSettlements);
    }

    // Simplified groups settle along the suggested transfers, so there the payee is the transfer target.
    const payeeIds = new Set(
      group.simplifyDebts
        ? groupTransfers
            .filter((transfer) => transfer.fromUserId === user.id && transfer.amount > 0.01)
            .map((transfer) => transfer.toUserId)
        : debtsArray.filter((debt) => debt.amount < -0.01).map((debt) => debt.userId)
    );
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
        member.userId === user.id ||
        (!member.user.isPlaceholder && payeeIds.has(member.userId) && actedIds.has(member.userId));
      return { ...member, user: { ...member.user, upiId: canSeeUpi ? member.user.upiId : null } };
    });

    const groupDebts = describeTransfers(activeMembers, groupTransfers);
    const groupResult = { ...group, members: visibleMembers, expenses, settlements, debts: debtsArray, groupDebts };
    await setCache(cacheKey, groupResult, 120);
    return NextResponse.json(groupResult);
  } catch (error) {
    return errorResponse("Group fetch error", error);
  }
}

export async function DELETE(
  req: Request,
  { params }: { params: Promise<{ groupId: string }> }
) {
  try {
    const session = await getAuthSession();
    if (!session?.user?.email) return NextResponse.json({ message: "Unauthorized" }, { status: 401 });

    const { groupId } = await params;

    const user = await findUserByEmailWithSelect(session.user.email, {
      id: true,
    });
    if (!user) return NextResponse.json({ message: "User not found" }, { status: 404 });

    const group = await prisma.group.findUnique({ where: { id: groupId }, select: { id: true } });
    if (!group) return NextResponse.json({ message: "Group not found" }, { status: 404 });

    const membership = await prisma.groupMember.findUnique({
      where: {
        groupId_userId: {
          groupId,
          userId: user.id,
        },
      },
      select: {
        role: true,
      },
    });

    if (!membership) {
      return NextResponse.json({ message: "You are not a member of this group" }, { status: 403 });
    }

    if (membership.role !== "ADMIN") {
      return NextResponse.json({ message: "Only group admins can delete this group" }, { status: 403 });
    }

    const memberIds = await prisma.$transaction(async (tx) => {
      const groupMembers = await tx.groupMember.findMany({ where: { groupId }, select: { userId: true } });
      const { count } = await tx.group.deleteMany({ where: { id: groupId } });
      // Two concurrent deletes: the loser finds nothing left to delete.
      if (count === 0) throw new RequestError("Group not found", 404);
      return groupMembers.map((member) => member.userId);
    });

    // After the commit, with ids captured before the cascade, so a racing read can't re-cache the group.
    await invalidateGroupCaches(groupId, memberIds);
    return NextResponse.json({ message: "Group deleted successfully" }, { status: 200 });
  } catch (error) {
    return errorResponse("Delete group error", error);
  }
}

export async function PUT(
  req: Request,
  { params }: { params: Promise<{ groupId: string }> }
) {
  try {
    const session = await getAuthSession();
    if (!session?.user?.email) return NextResponse.json({ message: "Unauthorized" }, { status: 401 });

    const body = await readJsonObject(req);
    if (!body) return invalidBody();

    const { name, isArchived, simplifyDebts } = body;
    if (name !== undefined && name !== null && typeof name !== "string") {
      return NextResponse.json({ message: "Group name is required" }, { status: 400 });
    }
    // A blank name means "no rename", so a group can never be renamed to "".
    const newName = typeof name === "string" && name.trim() ? name.trim() : null;

    const { groupId } = await params;

    const user = await findUserByEmailWithSelect(session.user.email, {
      id: true,
      name: true,
    });
    if (!user) return NextResponse.json({ message: "User not found" }, { status: 404 });

    const group = await prisma.group.findUnique({ where: { id: groupId } });
    if (!group) return NextResponse.json({ message: "Group not found" }, { status: 404 });

    const membership = await prisma.groupMember.findUnique({
      where: {
        groupId_userId: {
          groupId,
          userId: user.id,
        },
      },
      select: {
        role: true,
      },
    });

    if (!membership) {
      return NextResponse.json({ message: "You are not a member of this group" }, { status: 403 });
    }

    if (membership.role !== "ADMIN") {
      return NextResponse.json({ message: "Only group admins can edit this group" }, { status: 403 });
    }

    const actorName = displayName(user);

    const updatedGroup = await prisma.$transaction(async (tx) => {
      const updateData: { name?: string; isArchived?: boolean; simplifyDebts?: boolean } = {};
      if (newName) updateData.name = newName;
      if (typeof isArchived === "boolean") updateData.isArchived = isArchived;
      if (typeof simplifyDebts === "boolean") updateData.simplifyDebts = simplifyDebts;

      const updated = await tx.group.update({
        where: { id: groupId },
        data: updateData,
      });

      if (newName && newName !== group.name) {
        await tx.activity.create({
          data: {
            type: "GROUP_RENAMED",
            message: `${actorName} renamed the group to "${newName}"`,
            groupId: groupId,
            userId: user.id,
            metadata: { oldName: group.name, newName }
          }
        });
      }

      if (isArchived === true && !group.isArchived) {
        await tx.activity.create({
          data: {
            type: "GROUP_ARCHIVED",
            message: `${actorName} archived the group "${updated.name}"`,
            groupId: groupId,
            userId: user.id,
          }
        });
      }

      if (typeof simplifyDebts === "boolean" && simplifyDebts !== group.simplifyDebts) {
        await tx.activity.create({
          data: {
            type: "GROUP_SIMPLIFICATION_UPDATED",
            message: `${actorName} ${simplifyDebts ? "enabled" : "disabled"} simplified debt view in "${updated.name}"`,
            groupId,
            userId: user.id,
            metadata: { simplifyDebts },
          },
        });
      }

      return updated;
    });

    await Promise.all([
      publishGroupEvent(groupId, "GROUP_UPDATED"),
      invalidateGroupCaches(groupId),
    ]);

    return NextResponse.json(updatedGroup, { status: 200 });
  } catch (error) {
    return errorResponse("Update group error", error);
  }
}
