import { NextResponse } from "next/server";
import { getAuthSession } from "@/lib/session";
import prisma from "@/lib/prisma";
import { publishGroupEvent, publishUserEvent } from "@/lib/realtime";
import { invalidateGroupCaches, invalidateUserCaches } from "@/lib/cache-invalidation";
import { inferExpenseCategory, normalizeExpenseCategory } from "@/lib/expense-categories";
import { displayName, findUserByEmailWithSelect } from "@/lib/users";
import { validateSoloParticipants } from "@/lib/solo-participants";
import { parseTransactionDate } from "@/lib/group-expense-service";
import { errorResponse, invalidBody, readJsonObject } from "@/lib/http";

export async function DELETE(
  req: Request,
  { params }: { params: Promise<{ expenseId: string }> }
) {
  try {
    const session = await getAuthSession();
    if (!session?.user?.email) return NextResponse.json({ message: "Unauthorized" }, { status: 401 });

    const { expenseId } = await params;

    const expense = await prisma.expense.findUnique({
      where: { id: expenseId },
      select: {
        id: true,
        description: true,
        amount: true,
        groupId: true,
        paidById: true,
        splits: {
          select: {
            userId: true,
          },
        },
      },
    });

    if (!expense) return NextResponse.json({ message: "Expense not found" }, { status: 404 });

    const user = await findUserByEmailWithSelect(session.user.email, {
      id: true,
      name: true,
    });

    if (!user) return NextResponse.json({ message: "Unauthorized" }, { status: 401 });

    if (expense.groupId) {
      const membership = await prisma.groupMember.findUnique({
        where: {
          groupId_userId: {
            groupId: expense.groupId,
            userId: user.id,
          },
        },
      });

      if (!membership) return NextResponse.json({ message: "Forbidden" }, { status: 403 });
    } else {
      const isParticipant =
        expense.paidById === user.id ||
        expense.splits.some((split) => split.userId === user.id);

      if (!isParticipant) {
        return NextResponse.json({ message: "Forbidden" }, { status: 403 });
      }
    }

    // Mark activity before deletion (since cascade deletes it)
    if (user) {
      await prisma.activity.create({
        data: {
          type: "EXPENSE_DELETED",
          message: `${displayName(user)} deleted "${expense.description}"`,
          groupId: expense.groupId,
          userId: user.id,
          metadata: { description: expense.description, amount: expense.amount }
        }
      });
    }

    // Because of onDelete: Cascade in Prisma Schema, deleting the Expense deletes the ExpenseSplits
    await prisma.expense.delete({
      where: { id: expenseId },
    });

    if (expense.groupId) {
      await invalidateGroupCaches(expense.groupId);
      await publishGroupEvent(expense.groupId, "EXPENSE_DELETED");
    } else {
      const participantIds = [...new Set([expense.paidById, ...expense.splits.map(s => s.userId)])];
      await Promise.all([
        ...participantIds.map(id => publishUserEvent(id, "EXPENSE_DELETED")),
        ...participantIds.map(id => invalidateUserCaches(id)),
      ]);
    }

    return NextResponse.json({ message: "Expense deleted successfully" }, { status: 200 });
  } catch (error) {
    return errorResponse("Delete expense error", error);
  }
}

export async function PUT(
  req: Request,
  { params }: { params: Promise<{ expenseId: string }> }
) {
  try {
    const session = await getAuthSession();
    if (!session?.user?.email) return NextResponse.json({ message: "Unauthorized" }, { status: 401 });

    const { expenseId } = await params;

    const expense = await prisma.expense.findUnique({
      where: { id: expenseId },
      select: {
        id: true,
        groupId: true,
        paidById: true,
        payer: { select: { isPlaceholder: true, placeholderOwnerId: true } },
        group: {
          select: {
            members: {
              select: {
                userId: true,
              },
            },
          },
        },
        splits: {
          select: {
            userId: true,
          },
        },
      },
    });

    if (!expense) return NextResponse.json({ message: "Expense not found" }, { status: 404 });

    const user = await findUserByEmailWithSelect(session.user.email, {
      id: true,
      name: true,
    });

    if (!user) return NextResponse.json({ message: "Unauthorized" }, { status: 401 });

    let members: { userId: string }[] = [];
    let memberIds = new Set<string>();

    if (expense.groupId) {
      const membership = await prisma.groupMember.findUnique({
        where: {
          groupId_userId: {
            groupId: expense.groupId,
            userId: user.id,
          },
        },
      });

      if (!membership) return NextResponse.json({ message: "Forbidden" }, { status: 403 });
      if (!expense.group) {
        return NextResponse.json({ message: "Group not found" }, { status: 404 });
      }

      members = expense.group.members;
      memberIds = new Set(members.map((member) => member.userId));
    } else {
      const participantIds = new Set([
        expense.paidById,
        ...expense.splits.map((split) => split.userId),
      ]);

      // A guest cannot sign in, so its owner acts as the payer of what the guest paid.
      const actsAsPayer =
        expense.paidById === user.id ||
        (expense.payer.isPlaceholder && expense.payer.placeholderOwnerId === user.id);

      if (!actsAsPayer && !participantIds.has(user.id)) {
        return NextResponse.json({ message: "Forbidden" }, { status: 403 });
      }

      // Non-payers only see their own split, so a replace-all edit from them would erase the hidden shares.
      if (!actsAsPayer) {
        return NextResponse.json({ message: "Only the payer can edit this payment" }, { status: 403 });
      }

      memberIds = participantIds;
    }

    const body = await readJsonObject(req);
    if (!body) return invalidBody();

    const { amount, description, paidById, splits, category, transactionDate } = body;

    if (!amount || !description) {
      return NextResponse.json({ message: "Missing required fields" }, { status: 400 });
    }

    if (typeof description !== "string") {
      return NextResponse.json({ message: "Description is required" }, { status: 400 });
    }

    const expenseAmount = parseFloat(String(amount));

    if (!Number.isFinite(expenseAmount) || expenseAmount <= 0) {
      return NextResponse.json({ message: "Amount must be greater than 0" }, { status: 400 });
    }

    const expenseDate = parseTransactionDate(transactionDate);
    
    let expenseSplitData: { userId: string, amount: number }[] = [];
    const payerUserId = paidById || expense.paidById;
    // A non-string category is treated as missing rather than crashing the normalizer.
    const expenseCategory = typeof category === "string" && category
      ? normalizeExpenseCategory(category)
      : inferExpenseCategory(description);

    if (typeof payerUserId !== "string") {
      return NextResponse.json({ message: "Payer is required" }, { status: 400 });
    }

    if (expense.groupId && !memberIds.has(payerUserId)) {
      return NextResponse.json(
        { message: "Payer must be a member of this group" },
        { status: 400 }
      );
    }

    if (!expense.groupId) {
      // Re-validate against the incoming payer/splits, not the stored ones: an
      // edit can otherwise rewrite the caller out of their own payment.
      expenseSplitData = await validateSoloParticipants({
        callerId: user.id,
        payerId: payerUserId,
        splits,
      });

      const totalSplitAmount = expenseSplitData.reduce((sum, split) => sum + split.amount, 0);

      if (Math.abs(totalSplitAmount - expenseAmount) > 0.1) {
        return NextResponse.json({ message: "Split amounts must equal the total expense amount" }, { status: 400 });
      }
    } else if (Array.isArray(splits) && splits.length > 0) {
      // Validate Custom Splits
      const customSplits: unknown[] = splits;
      const fields = customSplits.map((split) =>
        typeof split === "object" && split !== null ? (split as Record<string, unknown>) : {}
      );

      const hasInvalidSplitUser = fields.some(
        (split) => typeof split.userId !== "string" || !memberIds.has(split.userId)
      );
      if (hasInvalidSplitUser) {
        return NextResponse.json(
          { message: "All split users must be members of this group" },
          { status: 400 }
        );
      }

      expenseSplitData = fields.map((split) => ({
        userId: String(split.userId),
        amount: Number(split.amount),
      }));
      const totalSplitAmount = expenseSplitData.reduce((sum, split) => sum + split.amount, 0);

      // Allow a small margin of error for floating point calculations
      if (Math.abs(totalSplitAmount - expenseAmount) > 0.1) {
         return NextResponse.json({ message: "Split amounts must equal the total expense amount" }, { status: 400 });
      }
    } else {
      // Group expense with no custom splits: fall back to an equal split.
      const splitAmount = expenseAmount / members.length;
      expenseSplitData = members.map((member) => ({
          userId: member.userId,
          amount: splitAmount,
      }));
    }

    // Update expense and recreate splits atomically
    const updatedExpense = await prisma.$transaction(async (tx) => {
      // 1. Update the core expense
      const updated = await tx.expense.update({
        where: { id: expenseId },
        data: {
          amount: expenseAmount,
          description,
          category: expenseCategory,
          paidById: payerUserId,
          ...(expenseDate && { transactionDate: expenseDate }),
        },
      });

      // 2. Delete old splits
      await tx.expenseSplit.deleteMany({
        where: { expenseId: expenseId },
      });

      // 3. Create new accurate splits
      await tx.expenseSplit.createMany({
        data: expenseSplitData.map((split) => ({
          expenseId: updated.id,
          userId: split.userId,
          amount: split.amount,
        })),
      });

      // Log activity
      await tx.activity.create({
        data: {
          type: "EXPENSE_EDITED",
          message: `${displayName(user)} updated "${description}"`,
          groupId: expense.groupId,
          userId: user.id,
          metadata: { description, amount: expenseAmount, category: expenseCategory }
        }
      });

      return updated;
    });

    if (expense.groupId) {
      await invalidateGroupCaches(expense.groupId);
      await publishGroupEvent(expense.groupId, "EXPENSE_UPDATED");
    } else {
      // Participants the edit removed still hold this payment in their cached ledger.
      const participantIds = [...new Set([
        expense.paidById,
        ...expense.splits.map((s) => s.userId),
        payerUserId,
        ...expenseSplitData.map((s) => s.userId),
      ])];
      await Promise.all([
        ...participantIds.map(id => publishUserEvent(id, "EXPENSE_UPDATED")),
        ...participantIds.map(id => invalidateUserCaches(id)),
      ]);
    }

    return NextResponse.json(updatedExpense, { status: 200 });
  } catch (error) {
    return errorResponse("Update expense error", error);
  }
}
