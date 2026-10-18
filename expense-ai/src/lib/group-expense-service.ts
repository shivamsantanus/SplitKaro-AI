import prisma from "@/lib/prisma";
import { inferExpenseCategory, normalizeExpenseCategory } from "@/lib/expense-categories";
import { RequestError } from "@/lib/http";
import { displayName } from "@/lib/users";

type CreateGroupExpenseInput = {
  groupId: string;
  requesterId: string;
  actorName: string | null;
  amount: unknown;
  description: unknown;
  paidById?: unknown;
  splits?: unknown;
  category?: unknown;
  transactionDate?: unknown;
};

// Absent or empty means "now". Epoch numbers stay accepted (date format policy is Phase 4).
export function parseTransactionDate(value: unknown): Date | undefined {
  if (value === undefined || value === null || value === "") return undefined;

  const date = typeof value === "string" || typeof value === "number" ? new Date(value) : null;

  if (!date || Number.isNaN(date.getTime())) {
    throw new RequestError("Transaction date is invalid");
  }

  return date;
}

export const groupExpenseService = {
  async assertGroupMember(groupId: string, userId: string) {
    const membership = await prisma.groupMember.findUnique({
      where: {
        groupId_userId: {
          groupId,
          userId,
        },
      },
      select: {
        groupId: true,
        userId: true,
      },
    });

    if (!membership) {
      throw new RequestError("You are not a member of this group", 403);
    }

    return membership;
  },

  async list(groupId: string, requesterId: string) {
    await this.assertGroupMember(groupId, requesterId);

    return prisma.expense.findMany({
      where: {
        groupId,
      },
      orderBy: {
        createdAt: "desc",
      },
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
        payer: {
          select: {
            id: true,
            name: true,
            isPlaceholder: true,
          },
        },
        splits: {
          select: {
            id: true,
            amount: true,
            expenseId: true,
            userId: true,
            user: {
              select: {
                id: true,
                name: true,
                isPlaceholder: true,
              },
            },
          },
        },
      },
    });
  },

  async create(input: CreateGroupExpenseInput) {
    await this.assertGroupMember(input.groupId, input.requesterId);

    const amount = Number(input.amount);

    if (!Number.isFinite(amount) || amount <= 0) {
      throw new RequestError("Amount must be greater than 0");
    }

    if (typeof input.description !== "string" || !input.description.trim()) {
      throw new RequestError("Description is required");
    }

    const description = input.description.trim();

    if (input.paidById !== undefined && input.paidById !== null && typeof input.paidById !== "string") {
      throw new RequestError("Payer must be a member of this group");
    }

    const transactionDate = parseTransactionDate(input.transactionDate);

    const members = await prisma.groupMember.findMany({
      where: { groupId: input.groupId },
      select: { userId: true },
    });

    const memberIds = new Set(members.map((member) => member.userId));
    const payerUserId = input.paidById || input.requesterId;

    if (!memberIds.has(payerUserId)) {
      throw new RequestError("Payer must be a member of this group");
    }

    let expenseSplitData: Array<{ userId: string; amount: number }> = [];

    if (Array.isArray(input.splits) && input.splits.length > 0) {
      const splits: unknown[] = input.splits;
      expenseSplitData = splits.map((split) => {
        const fields = typeof split === "object" && split !== null ? (split as Record<string, unknown>) : null;
        const userId = fields?.userId;

        if (typeof userId !== "string" || !memberIds.has(userId)) {
          throw new RequestError("All split users must be members of this group");
        }

        return { userId, amount: Number(fields?.amount) };
      });

      const totalSplitAmount = expenseSplitData.reduce((sum, split) => sum + split.amount, 0);

      if (Math.abs(totalSplitAmount - amount) > 0.1) {
        throw new RequestError("Split amounts must equal the total expense amount");
      }
    } else {
      const splitAmount = amount / members.length;
      expenseSplitData = members.map((member) => ({
        userId: member.userId,
        amount: splitAmount,
      }));
    }

    // A non-string category is treated as missing rather than crashing the normalizer.
    const expenseCategory =
      typeof input.category === "string" && input.category
        ? normalizeExpenseCategory(input.category)
        : inferExpenseCategory(description);

    return prisma.$transaction(async (tx) => {
      const newExpense = await tx.expense.create({
        data: {
          amount,
          description,
          category: expenseCategory,
          groupId: input.groupId,
          paidById: payerUserId,
          transactionDate: transactionDate ?? new Date(),
        },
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
          message: `${displayName({ name: input.actorName })} added "${description}"`,
          groupId: input.groupId,
          userId: input.requesterId,
          metadata: {
            amount,
            description,
            category: expenseCategory,
            splitUserIds: expenseSplitData.map((split) => split.userId),
            paidById: payerUserId,
          },
        },
      });

      return newExpense;
    });
  },
};
