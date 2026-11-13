import prisma from "@/lib/prisma";
import { RequestError } from "@/lib/http";
import { displayName, lockUsersForWrite } from "@/lib/users";
import { GROUP_TX_OPTIONS, lockGroupForShare, participantDeletedError } from "@/lib/group-ledger";
import {
  canUndoGroupSettlement,
  canUndoSoloSettlement,
  isGroupAdminRole,
  settlementUndoForbiddenError,
} from "@/lib/entry-permissions";

export const PAYMENT_NOT_FOUND = "Payment not found";

const paymentNotFound = () => new RequestError(PAYMENT_NOT_FOUND, 404);

const partySelect = { id: true, name: true, isPlaceholder: true } as const;

export type UndoneSettlement = { groupId: string | null; payerId: string; receiverId: string; amount: number };

// Q31: deleting a payment restores the dues, because balances are recomputed from the ledger.
// Undo is allowed when one side has since left: the reopened balance shows on their "(left)" row.
export async function undoSettlement(
  settlementId: string,
  requester: { id: string; name: string | null }
): Promise<UndoneSettlement> {
  const existing = await prisma.settlement.findUnique({ where: { id: settlementId }, select: { groupId: true } });
  if (!existing) throw paymentNotFound();

  return prisma.$transaction(async (tx) => {
    // Group row first, as every ledger write does; FOR SHARE still waits out a capped former-member
    // payment (FOR UPDATE), so that one is checked against a ledger that already reflects this undo.
    if (existing.groupId) {
      if (!(await lockGroupForShare(tx, existing.groupId))) throw paymentNotFound();
    } else {
      await tx.$executeRaw`SET LOCAL lock_timeout = '5s'`;
    }
    const locked = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "Settlement" WHERE id = ${settlementId} FOR UPDATE`;
    if (locked.length === 0) throw paymentNotFound();

    const current = await tx.settlement.findUnique({
      where: { id: settlementId },
      select: {
        amount: true,
        groupId: true,
        payerId: true,
        receiverId: true,
        createdById: true,
        payer: { select: partySelect },
        receiver: { select: partySelect },
      },
    });
    if (!current || current.groupId !== existing.groupId) throw paymentNotFound();

    if (current.groupId) {
      const membership = await tx.groupMember.findUnique({
        where: { groupId_userId: { groupId: current.groupId, userId: requester.id } },
        select: { role: true },
      });
      // Same answer as a missing payment, so an outsider can't probe which ids exist.
      if (!membership) throw paymentNotFound();
      if (!canUndoGroupSettlement(current, requester.id, isGroupAdminRole(membership.role))) {
        throw settlementUndoForbiddenError();
      }
    } else if (!canUndoSoloSettlement(current, requester.id)) {
      // Individual payments are visible only to their two sides, and the recorder is always one of them.
      throw paymentNotFound();
    }

    // After the access checks, so an outsider still gets the plain 404. Undoing would reopen a balance
    // the deleted account can never settle.
    if ((await lockUsersForWrite(tx, [current.payerId, current.receiverId])).length > 0) throw participantDeletedError();

    const { count } = await tx.settlement.deleteMany({ where: { id: settlementId } });
    // Unreachable while the row lock is held; a concurrent undo that committed first is a 404 and writes no second activity.
    if (count === 0) throw paymentNotFound();

    await tx.activity.create({
      data: {
        type: "SETTLEMENT_DELETED",
        message: current.groupId
          ? `${displayName(requester)} undid a payment of Rs ${current.amount} from ${displayName(current.payer)} to ${displayName(current.receiver)}`
          : `${displayName(requester)} undid a payment of ₹${current.amount} from ${displayName(current.payer)} to ${displayName(current.receiver)}`,
        groupId: current.groupId,
        userId: requester.id,
        metadata: { amount: current.amount, payerId: current.payerId, receiverId: current.receiverId },
      },
    });

    return { groupId: current.groupId, payerId: current.payerId, receiverId: current.receiverId, amount: current.amount };
  }, GROUP_TX_OPTIONS);
}
