import { NextResponse } from "next/server";
import { getAuthSession } from "@/lib/session";
import prisma from "@/lib/prisma";
import {
  groupExpenseService,
  notifyGroupExpenseCreated,
  parseDescription,
  parseOptionalPayer,
} from "@/lib/group-expense-service";
import { inferExpenseCategory } from "@/lib/expense-categories";
import { displayName, findUserByEmailWithSelect } from "@/lib/users";
import { assertParticipantsStillLive, notifySoloParticipants, validateSoloParticipants } from "@/lib/solo-participants";
import { errorResponse, invalidBody, readJsonObject } from "@/lib/http";
import { beginIdempotent } from "@/lib/idempotency";
import { pushExpenseChange } from "@/lib/push-service";
import { parseCategory, parseMoney, parseTransactionDate } from "@/lib/validation";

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

    if (groupId !== undefined && groupId !== null && typeof groupId !== "string") {
      return invalidBody();
    }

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

    const idem = await beginIdempotent(req, user.id, body);
    if (idem.kind === "respond") return idem.response;
    const claim = idem.kind === "claimed" ? idem : null;

    try {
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

        await claim?.complete(201, expense);
        await notifyGroupExpenseCreated(expense, user.id);
        return NextResponse.json(expense, { status: 201 });
      }

      const expenseAmount = parseMoney(amount);
      const expenseDescription = parseDescription(description);
      const payerUserId = parseOptionalPayer(paidById) ?? user.id;
      const expenseCategory = parseCategory(category, "EXPENSE") ?? inferExpenseCategory(expenseDescription);
      const expenseDate = parseTransactionDate(transactionDate);

      const expenseSplitData = await validateSoloParticipants({
        callerId: user.id,
        payerId: payerUserId,
        splits,
        amount: expenseAmount,
      });
      const splitUserIds = expenseSplitData.map((split) => split.userId);
      const participantIds = [...new Set([payerUserId, ...splitUserIds])];

      const expense = await prisma.$transaction(async (tx) => {
        await assertParticipantsStillLive(tx, participantIds);
        const newExpense = await tx.expense.create({
          data: {
            amount: expenseAmount,
            description: expenseDescription,
            category: expenseCategory,
            groupId: null,
            paidById: payerUserId,
            createdById: user.id,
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

        await tx.activity.create({
          data: {
            type: "EXPENSE_ADDED",
            message: `${displayName(user)} added "${expenseDescription}"`,
            groupId: null,
            userId: user.id,
            metadata: {
              amount: expenseAmount,
              description: expenseDescription,
              category: expenseCategory,
              splitUserIds,
              paidById: payerUserId,
              participantIds,
            },
          },
        });

        return newExpense;
      });

      await claim?.complete(201, expense);
      // The payer may be neither the caller nor in the splits ("A paid for me"), so it is added explicitly.
      await notifySoloParticipants([user.id, ...participantIds], "EXPENSE_ADDED");
      pushExpenseChange("added", user.id, {
        groupId: null,
        description: expenseDescription,
        amount: expenseAmount,
        involvedIds: participantIds,
      });

      return NextResponse.json(expense, { status: 201 });
    } catch (error) {
      await claim?.release();
      throw error;
    }
  } catch (error) {
    return errorResponse("Expense creation error", error);
  }
}
