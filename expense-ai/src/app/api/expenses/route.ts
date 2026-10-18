import { NextResponse } from "next/server";
import { getAuthSession } from "@/lib/session";
import prisma from "@/lib/prisma";
import { groupExpenseService, parseTransactionDate } from "@/lib/group-expense-service";
import { publishGroupEvent, publishUserEvent } from "@/lib/realtime";
import { invalidateGroupCaches, invalidateUserCaches } from "@/lib/cache-invalidation";
import { inferExpenseCategory, normalizeExpenseCategory } from "@/lib/expense-categories";
import { displayName, findUserByEmailWithSelect } from "@/lib/users";
import { validateSoloParticipants } from "@/lib/solo-participants";
import { errorResponse, invalidBody, readJsonObject } from "@/lib/http";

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

    const { amount, description, groupId, paidById, splits, category, transactionDate } = body;

    if (!amount || !description) {
      return NextResponse.json(
        { message: "Missing required fields" },
        { status: 400 }
      );
    }

    if (typeof description !== "string") {
      return NextResponse.json({ message: "Description is required" }, { status: 400 });
    }

    if (groupId !== undefined && groupId !== null && typeof groupId !== "string") {
      return invalidBody();
    }

    // Find the user by email
    const user = await findUserByEmailWithSelect(session.user.email, {
      id: true,
      name: true,
    });

    if (!user) {
      return NextResponse.json(
        { message: "User not found" },
        { status: 404 }
      );
    }

    if (groupId) {
      const expense = await groupExpenseService.create({
        groupId,
        requesterId: user.id,
        actorName: user.name,
        amount,
        description,
        paidById,
        splits,
        category,
        transactionDate,
      });

      await invalidateGroupCaches(groupId);
      await publishGroupEvent(groupId, "EXPENSE_ADDED");
      return NextResponse.json(expense, { status: 201 });
    }

    const expenseAmount = parseFloat(String(amount));

    if (!Number.isFinite(expenseAmount) || expenseAmount <= 0) {
      return NextResponse.json({ message: "Amount must be greater than 0" }, { status: 400 });
    }

    const payerUserId = paidById || user.id;

    if (typeof payerUserId !== "string") {
      return NextResponse.json({ message: "Payer is required" }, { status: 400 });
    }

    // A non-string category is treated as missing rather than crashing the normalizer.
    const expenseCategory = typeof category === "string" && category
      ? normalizeExpenseCategory(category)
      : inferExpenseCategory(description);
    const expenseDate = parseTransactionDate(transactionDate);

    const expenseSplitData = await validateSoloParticipants({
      callerId: user.id,
      payerId: payerUserId,
      splits,
    });

    const totalSplitAmount = expenseSplitData.reduce((sum, split) => sum + split.amount, 0);

    if (Math.abs(totalSplitAmount - expenseAmount) > 0.1) {
      return NextResponse.json({ message: "Split amounts must equal the total expense amount" }, { status: 400 });
    }

    // Create the expense and splits in a transaction
    const expense = await prisma.$transaction(async (tx) => {
      const newExpense = await tx.expense.create({
        data: {
          amount: expenseAmount,
          description,
          category: expenseCategory,
          groupId: null,
          paidById: payerUserId,
          transactionDate: expenseDate ?? new Date(),
        },
      });

      await tx.expenseSplit.createMany({
        data: expenseSplitData.map((split) => ({
          expenseId: newExpense.id,
          userId: split.userId,
          amount: split.amount,
        })),
      });

      // Create activity log
      await tx.activity.create({
        data: {
          type: "EXPENSE_ADDED",
          message: `${displayName(user)} added "${description}"`,
          groupId: null,
          userId: user.id,
          metadata: {
            amount: expenseAmount,
            description,
            category: expenseCategory,
            splitUserIds: expenseSplitData.map((split) => split.userId),
            paidById: payerUserId,
          }
        }
      });

      return newExpense;
    });

    const participantIds = [user.id, ...expenseSplitData.map(s => s.userId).filter(id => id !== user.id)];
    await Promise.all([
      ...participantIds.map(id => publishUserEvent(id, "EXPENSE_ADDED")),
      ...participantIds.map(id => invalidateUserCaches(id)),
    ]);

    return NextResponse.json(expense, { status: 201 });
  } catch (error) {
    return errorResponse("Expense creation error", error);
  }
}
