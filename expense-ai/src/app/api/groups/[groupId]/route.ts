import { NextResponse } from "next/server";
import { getAuthSession } from "@/lib/session";
import prisma from "@/lib/prisma";
import { publishUserEvent } from "@/lib/realtime";
import { displayName, findUserByEmailWithSelect } from "@/lib/users";
import { getCache, setCache } from "@/lib/cache";
import { notifyGroupChanged } from "@/lib/cache-invalidation";
import { RequestError, errorResponse, invalidBody, readJsonObject } from "@/lib/http";
import {
  GROUP_TX_OPTIONS,
  assertNoFormerMemberResidue,
  buildGroupLedger,
  buildViewerBalances,
  groupUnsettledError,
  isGroupSettled,
  loadGroupLedger,
  lockGroupForUpdate,
} from "@/lib/group-ledger";
import { toPaise } from "@/lib/debts";
import { LIMITS, cleanText, parseOptionalBoolean } from "@/lib/validation";

const GROUP_NOT_FOUND = "Group not found";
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
        // Summed in whole paise like the group ledger: float sums of legacy half-paisa splits leave a residue no payment can clear.
        const pairwiseDebts: Record<string, { userId: string; name: string; paise: number }> = {};
        memberMap.forEach((m) => {
            if (m.userId !== user.id) {
                pairwiseDebts[m.userId] = { userId: m.userId, name: displayName(m.user), paise: 0 };
            }
        });

        allSoloExpenses.forEach((exp) => {
            if (exp.paidById === user.id) {
                exp.splits.forEach((split) => {
                    if (split.userId !== user.id && pairwiseDebts[split.userId]) pairwiseDebts[split.userId].paise += toPaise(split.amount);
                });
            } else {
                const mySplit = exp.splits.find((s) => s.userId === user.id);
                if (mySplit && pairwiseDebts[exp.paidById]) pairwiseDebts[exp.paidById].paise -= toPaise(mySplit.amount);
            }
        });

        soloSettlements.forEach((sett) => {
            if (sett.payerId === user.id) {
                if (pairwiseDebts[sett.receiverId]) pairwiseDebts[sett.receiverId].paise += toPaise(sett.amount);
            } else if (sett.receiverId === user.id) {
                if (pairwiseDebts[sett.payerId]) pairwiseDebts[sett.payerId].paise -= toPaise(sett.amount);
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
            debts: Object.values(pairwiseDebts)
              .filter(d => d.paise !== 0)
              .map(({ userId, name, paise }) => ({ userId, name, amount: paise / 100 }))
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

    // Full ledger: rows naming a former member stay visible, flagged isFormerMember.
    const ledger = buildGroupLedger(groupId, members, expenses, settlements);
    const { debts, groupDebts, payeeIds } = buildViewerBalances(ledger, user.id, group.simplifyDebts);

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

    const groupResult = { ...group, members: visibleMembers, expenses, settlements, debts, groupDebts };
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

    const { participantIds, realMemberIds } = await prisma.$transaction(async (tx) => {
      // Non-members get the same 404 as a missing group, so the answer reveals nothing.
      const locked = await lockGroupForUpdate(tx, groupId);
      if (!locked) throw new RequestError(GROUP_NOT_FOUND, 404);

      const membership = await tx.groupMember.findUnique({
        where: { groupId_userId: { groupId, userId: user.id } },
        select: { role: true },
      });
      if (!membership) throw new RequestError(GROUP_NOT_FOUND, 404);
      if (membership.role !== "ADMIN") {
        throw new RequestError("Only group admins can delete this group", 403);
      }

      const ledger = await loadGroupLedger(tx, groupId);
      if (!isGroupSettled(ledger)) throw groupUnsettledError();

      const groupMembers = await tx.groupMember.findMany({
        where: { groupId },
        select: { userId: true, user: { select: { isPlaceholder: true } } },
      });

      // Guests cascade with the group; one still referenced outside it (legacy rows) is detached
      // instead, so the RESTRICT foreign keys keep that outside history intact.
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
      if (count === 0) throw new RequestError(GROUP_NOT_FOUND, 404);

      return {
        participantIds: Array.from(new Set([...ledger.participantIds, ...groupMembers.map((member) => member.userId)])),
        realMemberIds: groupMembers.filter((member) => !member.user.isPlaceholder).map((member) => member.userId),
      };
    }, GROUP_TX_OPTIONS);

    // After the commit, with ids captured before the cascade, so a racing read can't re-cache the group.
    await notifyGroupChanged(groupId, "GROUP_DELETED", { departedUserIds: participantIds });
    await Promise.all(realMemberIds.map((memberId) => publishUserEvent(memberId, "GROUP_DELETED", { groupId })));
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

    const rawName = body.name ?? undefined;
    if (rawName !== undefined && typeof rawName !== "string") throw new RequestError("Group name must be text");
    const isArchived = parseOptionalBoolean(body.isArchived, "isArchived");
    const simplifyDebts = parseOptionalBoolean(body.simplifyDebts, "simplifyDebts");

    const { groupId } = await params;

    const user = await findUserByEmailWithSelect(session.user.email, {
      id: true,
      name: true,
    });
    if (!user) return NextResponse.json({ message: "User not found" }, { status: 404 });

    const actorName = displayName(user);

    const { group: updatedGroup, changed } = await prisma.$transaction(async (tx) => {
      const locked = await lockGroupForUpdate(tx, groupId);
      if (!locked) throw new RequestError(GROUP_NOT_FOUND, 404);

      const membership = await tx.groupMember.findUnique({
        where: { groupId_userId: { groupId, userId: user.id } },
        select: { role: true },
      });
      if (!membership) throw new RequestError(GROUP_NOT_FOUND, 404);
      if (membership.role !== "ADMIN") {
        throw new RequestError("Only group admins can edit this group", 403);
      }

      const group = await tx.group.findUnique({ where: { id: groupId } });
      if (!group) throw new RequestError(GROUP_NOT_FOUND, 404);

      // The settings form resends the stored name with every toggle; a name saved before the 100-character
      // cap and whitespace collapsing is unchanged, not a rename. A blank (or invisible-only) name means
      // "no rename", so a group can never be renamed to "".
      const newName =
        rawName === undefined || rawName.trim() === group.name.trim()
          ? undefined
          : cleanText(rawName, { field: "Group name", max: LIMITS.NAME_MAX });

      const updateData: { name?: string; isArchived?: boolean; simplifyDebts?: boolean } = {};
      if (newName !== undefined && newName !== group.name) updateData.name = newName;
      if (isArchived !== undefined && isArchived !== group.isArchived) updateData.isArchived = isArchived;
      if (simplifyDebts !== undefined && simplifyDebts !== group.simplifyDebts) updateData.simplifyDebts = simplifyDebts;

      // Same-value toggles and an empty body are a 200 no-op: nothing written, nothing published.
      if (Object.keys(updateData).length === 0) return { group, changed: false };

      if (updateData.simplifyDebts === false) {
        await assertNoFormerMemberResidue(tx, groupId);
      }

      const updated = await tx.group.update({
        where: { id: groupId },
        data: updateData,
      });

      if (updateData.name !== undefined) {
        await tx.activity.create({
          data: {
            type: "GROUP_RENAMED",
            message: `${actorName} renamed the group to "${updateData.name}"`,
            groupId,
            userId: user.id,
            metadata: { oldName: group.name, newName: updateData.name },
          },
        });
      }

      if (updateData.isArchived !== undefined) {
        await tx.activity.create({
          data: {
            type: updateData.isArchived ? "GROUP_ARCHIVED" : "GROUP_UNARCHIVED",
            message: `${actorName} ${updateData.isArchived ? "archived" : "unarchived"} the group "${updated.name}"`,
            groupId,
            userId: user.id,
          },
        });
      }

      if (updateData.simplifyDebts !== undefined) {
        await tx.activity.create({
          data: {
            type: "GROUP_SIMPLIFICATION_UPDATED",
            message: `${actorName} ${updateData.simplifyDebts ? "enabled" : "disabled"} simplified debt view in "${updated.name}"`,
            groupId,
            userId: user.id,
            metadata: { simplifyDebts: updateData.simplifyDebts },
          },
        });
      }

      return { group: updated, changed: true };
    }, GROUP_TX_OPTIONS);

    if (changed) await notifyGroupChanged(groupId, "GROUP_UPDATED");

    return NextResponse.json(updatedGroup, { status: 200 });
  } catch (error) {
    return errorResponse("Update group error", error);
  }
}
