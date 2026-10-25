import prisma from "@/lib/prisma";
import { inferExpenseCategory } from "@/lib/expense-categories";
import { RequestError } from "@/lib/http";
import { displayName } from "@/lib/users";
import { GROUP_TX_OPTIONS, lockGroupForShare } from "@/lib/group-ledger";
import { notifyGroupChanged } from "@/lib/cache-invalidation";
import { pushExpenseSaved } from "@/lib/push-service";
import {
  LIMITS,
  cleanText,
  equalSplits,
  parseCategory,
  parseMoney,
  parseSplits,
  parseTransactionDate,
  SPLIT_USER_NOT_MEMBER,
} from "@/lib/validation";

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

export const GROUP_NOT_FOUND = "Group not found";
export const PAYER_NOT_MEMBER = "Payer must be a member of this group";
export { SPLIT_USER_NOT_MEMBER };

export function parseDescription(value: unknown): string {
  return cleanText(value, { field: "Description", max: LIMITS.DESCRIPTION_MAX, required: true });
}

// Rows saved before the 200-character cap stay editable: resending the stored text unchanged keeps it as is.
export function parseEditedDescription(value: unknown, stored: string): string {
  if (typeof value === "string" && value.trim() === stored.trim()) return stored;
  return parseDescription(value);
}

const HOUR_MS = 3_600_000;
const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/;

// Edit forms send the stored date back either as the full timestamp or as a date-only string
// in the client's own timezone, which can be anywhere from UTC-12 to UTC+14.
function denotesStoredDate(value: unknown, stored: Date): boolean {
  const storedMs = stored.getTime();
  if (value instanceof Date) return value.getTime() === storedMs;
  if (typeof value === "number") return value === storedMs;
  if (typeof value !== "string") return false;
  const day = DATE_ONLY.exec(value.trim());
  if (!day) return Date.parse(value) === storedMs;
  const dayStart = new Date(0);
  dayStart.setUTCFullYear(Number(day[1]), Number(day[2]) - 1, Number(day[3]));
  return storedMs >= dayStart.getTime() - 14 * HOUR_MS && storedMs < dayStart.getTime() + 36 * HOUR_MS;
}

// A stored date outside today's window (before 2000, or over a year ahead) that is resent unchanged
// returns undefined, meaning "keep the stored date"; a new out-of-window date is still a 400.
export function parseEditedTransactionDate(value: unknown, stored: Date): Date | undefined {
  try {
    return parseTransactionDate(value);
  } catch (error) {
    if (denotesStoredDate(value, stored)) return undefined;
    throw error;
  }
}

// Absent/null/'' means "use the default payer"; any other non-string is a malformed body.
export function parseOptionalPayer(value: unknown): string | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value !== "string" || !value.trim()) throw new RequestError("Payer is required");
  return value;
}

function isPrismaError(error: unknown, code: string) {
  return (
    error instanceof Error &&
    error.name === "PrismaClientKnownRequestError" &&
    (error as { code?: unknown }).code === code
  );
}

// Bots save through groupExpenseService.create and then call this, like the expense routes.
export async function notifyGroupExpenseCreated(expense: { id: string; groupId: string | null }, actorId: string): Promise<void> {
  if (!expense.groupId) return;
  await notifyGroupChanged(expense.groupId, "EXPENSE_ADDED");
  pushExpenseSaved("added", actorId, expense.id);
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

  // Validates, then writes under the group's FOR SHARE lock so a concurrent exit, removal or
  // group delete can't interleave with the membership reads the splits depend on.
  async create(input: CreateGroupExpenseInput) {
    const amount = parseMoney(input.amount);
    const description = parseDescription(input.description);
    const requestedPayer = parseOptionalPayer(input.paidById);
    const transactionDate = parseTransactionDate(input.transactionDate);
    const category = parseCategory(input.category, "EXPENSE") ?? inferExpenseCategory(description);

    try {
      return await prisma.$transaction(async (tx) => {
        const group = await lockGroupForShare(tx, input.groupId);
        if (!group) throw new RequestError(GROUP_NOT_FOUND, 404);

        const members = await tx.groupMember.findMany({
          where: { groupId: input.groupId },
          select: { userId: true },
        });
        const memberIds = new Set(members.map((member) => member.userId));

        // Same answer for a missing group and one the caller isn't in, so ids can't be probed.
        if (!memberIds.has(input.requesterId)) throw new RequestError(GROUP_NOT_FOUND, 404);

        const payerUserId = requestedPayer ?? input.requesterId;
        if (!memberIds.has(payerUserId)) throw new RequestError(PAYER_NOT_MEMBER);

        const splits =
          parseSplits(input.splits, { amount, allowedUserIds: memberIds, preferUserId: payerUserId }) ??
          equalSplits(amount, members.map((member) => member.userId), { preferUserId: payerUserId });

        const newExpense = await tx.expense.create({
          data: {
            amount,
            description,
            category,
            groupId: input.groupId,
            paidById: payerUserId,
            createdById: input.requesterId,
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
          data: splits.map((split) => ({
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
              category,
              splitUserIds: splits.map((split) => split.userId),
              paidById: payerUserId,
            },
          },
        });

        return newExpense;
      }, GROUP_TX_OPTIONS);
    } catch (error) {
      // Backstop: the lock already blocks a concurrent group delete, so a groupId FK failure means it is gone.
      if (isPrismaError(error, "P2003")) throw new RequestError(GROUP_NOT_FOUND, 404);
      throw error;
    }
  },
};
