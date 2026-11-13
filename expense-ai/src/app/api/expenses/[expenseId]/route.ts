import { NextResponse } from "next/server";
import type { Prisma } from "@/generated/prisma";
import { getAuthSession } from "@/lib/session";
import prisma from "@/lib/prisma";
import { notifyGroupChanged } from "@/lib/cache-invalidation";
import { pushExpenseChange, pushExpenseSaved } from "@/lib/push-service";
import { displayName, findUserByEmailWithSelect, lockUsersForWrite } from "@/lib/users";
import {
  notifySoloParticipants,
  validateSoloParticipants,
  type SplitInput,
} from "@/lib/solo-participants";
import {
  PAYER_NOT_MEMBER,
  SPLIT_USER_NOT_MEMBER,
  parseEditedDescription,
  parseEditedTransactionDate,
  parseOptionalPayer,
} from "@/lib/group-expense-service";
import {
  GROUP_TX_OPTIONS,
  assertNoFormerMemberInvolved,
  loadGroupLedger,
  lockGroupForShare,
  participantDeletedError,
  type LedgerClient,
} from "@/lib/group-ledger";
import { RequestError, errorResponse, invalidBody, readJsonObject } from "@/lib/http";
import {
  canManageGroupExpense,
  canManageSoloExpense,
  expenseNotYoursError,
  loadGroupRoster,
} from "@/lib/entry-permissions";
import { equalSplits, parseCategory, parseMoney, parseSplits } from "@/lib/validation";

const accessSelect = {
  id: true,
  groupId: true,
  paidById: true,
  createdById: true,
  payer: { select: { isPlaceholder: true, placeholderOwnerId: true } },
  splits: { select: { userId: true } },
} satisfies Prisma.ExpenseSelect;

const currentSelect = {
  ...accessSelect,
  description: true,
  amount: true,
  category: true,
  transactionDate: true,
} satisfies Prisma.ExpenseSelect;

type AccessExpense = Prisma.ExpenseGetPayload<{ select: typeof accessSelect }>;

const expenseNotFound = () => new RequestError("Expense not found", 404);

// Group membership and roles are read through the given client, so the re-check inside the
// transaction sees the state the group lock protects.
async function assertCanChange(client: LedgerClient, expense: AccessExpense, userId: string) {
  if (expense.groupId) {
    const roster = await loadGroupRoster(client, expense.groupId);
    if (!roster.memberIds.has(userId)) throw new RequestError("Forbidden", 403);
    if (!canManageGroupExpense(expense, userId, roster)) throw expenseNotYoursError();
    return;
  }

  if (canManageSoloExpense(expense, userId)) return;

  const isParticipant = expense.paidById === userId || expense.splits.some((split) => split.userId === userId);
  if (!isParticipant) throw new RequestError("Forbidden", 403);
  throw expenseNotYoursError();
}

// The group row is locked before anything else, so every ledger write for a group takes its
// locks in the same order. The expense row is then locked before it is read: the FOR SHARE group
// lock doesn't serialise two writers, and a solo payment has no group lock at all, so without it a
// racing PUT/DELETE would build its activity text and fan-out from a stale payer and splits.
async function lockAndReadExpense(tx: LedgerClient, expenseId: string, groupId: string | null) {
  if (groupId) {
    if (!(await lockGroupForShare(tx, groupId))) throw expenseNotFound();
  } else {
    // Mirrors lockGroupForShare: Prisma's tx timeout cannot interrupt a blocked statement, so
    // SET LOCAL lock_timeout bounds the row-lock wait (55P03 maps to a 503 in errorResponse).
    await tx.$executeRaw`SET LOCAL lock_timeout = '5s'`;
  }
  const { count } = await tx.expense.updateMany({
    where: { id: expenseId, groupId },
    data: { updatedAt: new Date() },
  });
  if (count === 0) throw expenseNotFound();
  const current = await tx.expense.findUnique({ where: { id: expenseId }, select: currentSelect });
  if (!current || current.groupId !== groupId) throw expenseNotFound();
  return current;
}

type ExpenseUpdate = {
  amount: number;
  description: string;
  category: string;
  paidById: string;
  transactionDate: Date | undefined;
  splits: SplitInput[];
};

async function writeExpenseUpdate(
  tx: LedgerClient,
  expenseId: string,
  update: ExpenseUpdate,
  activity: { message: string; groupId: string | null; userId: string; metadata: Prisma.InputJsonObject }
) {
  const { count } = await tx.expense.updateMany({
    where: { id: expenseId },
    data: {
      amount: update.amount,
      description: update.description,
      category: update.category,
      paidById: update.paidById,
      ...(update.transactionDate && { transactionDate: update.transactionDate }),
    },
  });
  // Unreachable while lockAndReadExpense holds the row lock; kept as a backstop so a miss is a 404, never a P2025 500.
  if (count === 0) throw expenseNotFound();

  await tx.expenseSplit.deleteMany({ where: { expenseId } });
  await tx.expenseSplit.createMany({
    data: update.splits.map((split) => ({ expenseId, userId: split.userId, amount: split.amount })),
  });

  await tx.activity.create({ data: { type: "EXPENSE_EDITED", ...activity } });

  return tx.expense.findUniqueOrThrow({ where: { id: expenseId } });
}

export async function DELETE(
  req: Request,
  { params }: { params: Promise<{ expenseId: string }> }
) {
  try {
    const session = await getAuthSession();
    if (!session?.user?.email) return NextResponse.json({ message: "Unauthorized" }, { status: 401 });

    const { expenseId } = await params;

    const existing = await prisma.expense.findUnique({
      where: { id: expenseId },
      select: { groupId: true },
    });

    if (!existing) return NextResponse.json({ message: "Expense not found" }, { status: 404 });

    const user = await findUserByEmailWithSelect(session.user.email, {
      id: true,
      name: true,
    });

    if (!user) return NextResponse.json({ message: "Unauthorized" }, { status: 401 });

    const deleted = await prisma.$transaction(async (tx) => {
      const current = await lockAndReadExpense(tx, expenseId, existing.groupId);
      await assertCanChange(tx, current, user.id);

      const splitUserIds = current.splits.map((split) => split.userId);
      if (current.groupId) {
        assertNoFormerMemberInvolved(await loadGroupLedger(tx, current.groupId), [current.paidById, ...splitUserIds]);
      } else if ((await lockUsersForWrite(tx, [current.paidById, ...splitUserIds])).length > 0) {
        throw participantDeletedError();
      }

      const { count } = await tx.expense.deleteMany({ where: { id: expenseId } });
      // A concurrent DELETE committed first: 404, and its activity row stays the only one.
      if (count === 0) throw expenseNotFound();

      const participantIds = [...new Set([current.paidById, ...splitUserIds])];
      await tx.activity.create({
        data: {
          type: "EXPENSE_DELETED",
          message: `${displayName(user)} deleted "${current.description}"`,
          groupId: current.groupId,
          userId: user.id,
          metadata: current.groupId
            ? { description: current.description, amount: current.amount }
            : {
                description: current.description,
                amount: current.amount,
                paidById: current.paidById,
                splitUserIds,
                participantIds,
              },
        },
      });

      return { groupId: current.groupId, participantIds, description: current.description, amount: current.amount };
    }, GROUP_TX_OPTIONS);

    if (deleted.groupId) {
      await notifyGroupChanged(deleted.groupId, "EXPENSE_DELETED");
    } else {
      await notifySoloParticipants([user.id, ...deleted.participantIds], "EXPENSE_DELETED");
    }
    pushExpenseChange("deleted", user.id, {
      groupId: deleted.groupId,
      description: deleted.description,
      amount: deleted.amount,
      involvedIds: deleted.participantIds,
    });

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

    const existing = await prisma.expense.findUnique({
      where: { id: expenseId },
      select: accessSelect,
    });

    if (!existing) return NextResponse.json({ message: "Expense not found" }, { status: 404 });

    const user = await findUserByEmailWithSelect(session.user.email, {
      id: true,
      name: true,
    });

    if (!user) return NextResponse.json({ message: "Unauthorized" }, { status: 401 });

    // Authorization runs before the body is read, so a refused caller learns nothing from validation.
    await assertCanChange(prisma, existing, user.id);

    const body = await readJsonObject(req);
    if (!body) return invalidBody();

    const amount = parseMoney(body.amount);
    const requestedPayer = parseOptionalPayer(body.paidById);
    const category = parseCategory(body.category, "EXPENSE");
    const groupId = existing.groupId;
    // Description and date are checked against the locked row, so an unchanged value saved before
    // today's caps passes through instead of blocking an edit to another field.
    const parseEdited = (current: { description: string; transactionDate: Date }) => ({
      description: parseEditedDescription(body.description, current.description),
      transactionDate: parseEditedTransactionDate(body.transactionDate, current.transactionDate),
    });

    if (groupId) {
      const splitInput = parseSplits(body.splits, { amount, preferUserId: requestedPayer ?? existing.paidById });

      const updated = await prisma.$transaction(async (tx) => {
        const current = await lockAndReadExpense(tx, expenseId, groupId);
        await assertCanChange(tx, current, user.id);
        const { description, transactionDate } = parseEdited(current);

        const members = await tx.groupMember.findMany({
          where: { groupId },
          select: { userId: true },
        });
        const memberIds = new Set(members.map((member) => member.userId));
        const payerUserId = requestedPayer ?? current.paidById;

        // Checked before membership, so a former member in the stored or the new payer/splits is a 409, not a 400.
        assertNoFormerMemberInvolved(await loadGroupLedger(tx, groupId), [
          current.paidById,
          ...current.splits.map((split) => split.userId),
          payerUserId,
          ...(splitInput ?? []).map((split) => split.userId),
        ]);

        if (!memberIds.has(payerUserId)) throw new RequestError(PAYER_NOT_MEMBER);
        if (splitInput?.some((split) => !memberIds.has(split.userId))) {
          throw new RequestError(SPLIT_USER_NOT_MEMBER);
        }

        const splits =
          splitInput ?? equalSplits(amount, members.map((member) => member.userId), { preferUserId: payerUserId });
        // A PUT without a category keeps the stored one rather than re-inferring it.
        const expenseCategory = category ?? current.category;

        return writeExpenseUpdate(
          tx,
          expenseId,
          { amount, description, category: expenseCategory, paidById: payerUserId, transactionDate, splits },
          {
            message: `${displayName(user)} updated "${description}"`,
            groupId,
            userId: user.id,
            metadata: { description, amount, category: expenseCategory },
          }
        );
      }, GROUP_TX_OPTIONS);

      await notifyGroupChanged(groupId, "EXPENSE_UPDATED");
      // Read before the lock, so a racing edit can only add or miss a notification, never block one.
      pushExpenseSaved("edited", user.id, expenseId, [existing.paidById, ...existing.splits.map((split) => split.userId)]);
      return NextResponse.json(updated, { status: 200 });
    }

    // Re-validate against the incoming payer/splits, not the stored ones: an
    // edit can otherwise rewrite the caller out of their own payment.
    const validateFor = (payerId: string, client?: LedgerClient) =>
      validateSoloParticipants({ callerId: user.id, payerId, splits: body.splits, amount }, client);
    const prevalidatedPayer = requestedPayer ?? existing.paidById;
    const prevalidatedSplits = await validateFor(prevalidatedPayer);

    const { updated, participantIds } = await prisma.$transaction(async (tx) => {
      const current = await lockAndReadExpense(tx, expenseId, null);
      await assertCanChange(tx, current, user.id);
      const { description, transactionDate } = parseEdited(current);

      // "Keep the payer" means the payer on the locked row; a concurrent edit may have changed it since the pre-check.
      const payerUserId = requestedPayer ?? current.paidById;
      const splits = payerUserId === prevalidatedPayer ? prevalidatedSplits : await validateFor(payerUserId, tx);
      const splitUserIds = splits.map((split) => split.userId);

      // Participants the edit removes still need to see it and to have their caches cleared.
      const participantIds = [
        ...new Set([current.paidById, ...current.splits.map((split) => split.userId), payerUserId, ...splitUserIds]),
      ];
      if ((await lockUsersForWrite(tx, participantIds)).length > 0) throw participantDeletedError();
      const expenseCategory = category ?? current.category;

      const updated = await writeExpenseUpdate(
        tx,
        expenseId,
        { amount, description, category: expenseCategory, paidById: payerUserId, transactionDate, splits },
        {
          message: `${displayName(user)} updated "${description}"`,
          groupId: null,
          userId: user.id,
          metadata: {
            description,
            amount,
            category: expenseCategory,
            paidById: payerUserId,
            splitUserIds,
            participantIds,
          },
        }
      );

      return { updated, participantIds };
    }, GROUP_TX_OPTIONS);

    await notifySoloParticipants([user.id, ...participantIds], "EXPENSE_UPDATED");
    pushExpenseChange("edited", user.id, {
      groupId: null,
      description: updated.description,
      amount: updated.amount,
      involvedIds: participantIds,
    });

    return NextResponse.json(updated, { status: 200 });
  } catch (error) {
    return errorResponse("Update expense error", error);
  }
}
