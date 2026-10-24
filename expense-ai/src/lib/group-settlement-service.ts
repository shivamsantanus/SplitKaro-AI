import prisma from "@/lib/prisma";
import { RequestError } from "@/lib/http";
import { toPaise } from "@/lib/debts";
import {
  GROUP_TX_OPTIONS,
  computeNetBalances,
  computePairwise,
  loadGroupLedger,
  lockGroupForShare,
  lockGroupForUpdate,
  type LedgerClient,
} from "@/lib/group-ledger";
import { GROUP_NOT_FOUND } from "@/lib/group-expense-service";
import { displayName } from "@/lib/users";
import { canRecordGroupSettlement, isGroupAdminRole, settlementNotPartyError } from "@/lib/entry-permissions";
import { parseMoney } from "@/lib/validation";

export const NOT_GROUP_MEMBERS_MESSAGE = "Payer and receiver must both be members of this group";
export const BOTH_FORMER_MEMBERS_MESSAGE = "One person in this payment must be a current member of this group";
export const FORMER_MEMBER_TOO_LARGE_MESSAGE = "This payment is more than the balance with someone who left the group";
export const FORMER_MEMBER_DIRECTION_MESSAGE =
  "This payment goes the wrong way for the balance with someone who left the group";

// Thrown inside a FOR SHARE transaction that finds a former member: it is rolled back and rerun
// under FOR UPDATE, so two payments against the same leftover balance can't both pass the cap.
class ExclusiveLockNeeded extends Error {}

// A payment with someone who left may only clear (part of) the balance the group shows for them.
async function assertFormerMemberSettlement(
  tx: LedgerClient,
  groupId: string,
  simplifyDebts: boolean,
  payerId: string,
  receiverId: string,
  formerId: string,
  amount: number
) {
  const ledger = await loadGroupLedger(tx, groupId);
  if (!ledger.formerMemberIds.has(formerId)) {
    throw new RequestError(NOT_GROUP_MEMBERS_MESSAGE);
  }

  const formerPays = formerId === payerId;
  // Paise owed in this payment's direction: > 0 means the payment reduces the balance.
  let owedPaise: number;
  if (simplifyDebts) {
    const net = toPaise(computeNetBalances(ledger).get(formerId) ?? 0);
    owedPaise = formerPays ? -net : net;
  } else {
    const otherId = formerPays ? receiverId : payerId;
    const row = computePairwise(ledger, formerId).find((debt) => debt.userId === otherId);
    const pairwise = row ? toPaise(row.amount) : 0;
    owedPaise = formerPays ? -pairwise : pairwise;
  }

  if (owedPaise < 0) {
    throw new RequestError(FORMER_MEMBER_DIRECTION_MESSAGE, 400, "FORMER_MEMBER_SETTLEMENT_DIRECTION");
  }
  // A zero balance can take no payment at all, so it reads as "more than the balance".
  if (toPaise(amount) > owedPaise) {
    throw new RequestError(FORMER_MEMBER_TOO_LARGE_MESSAGE, 400, "FORMER_MEMBER_SETTLEMENT_TOO_LARGE");
  }
}

type CreateGroupSettlementInput = {
  groupId: string;
  requesterId: string;
  actorName: string | null;
  amount: unknown;
  payerId: unknown;
  receiverId: unknown;
  // The JWT's user id, which some clients send as payerId for "I paid"; mapped to requesterId.
  sessionUserId?: string;
};

const participantSelect = {
  id: true,
  name: true,
  isPlaceholder: true,
} as const;

export const groupSettlementService = {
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

    return prisma.settlement.findMany({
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
        payer: { select: participantSelect },
        receiver: { select: participantSelect },
      },
    });
  },

  async create(input: CreateGroupSettlementInput) {
    const amount = parseMoney(input.amount);
    const { receiverId } = input;
    const payerId =
      input.sessionUserId !== undefined && input.payerId === input.sessionUserId ? input.requesterId : input.payerId;

    if (typeof payerId !== "string" || !payerId || typeof receiverId !== "string" || !receiverId) {
      throw new RequestError("Payer and receiver are required");
    }

    if (payerId === receiverId) {
      throw new RequestError("Payer and receiver must be different users");
    }

    try {
      return await recordSettlement(input, amount, payerId, receiverId, false);
    } catch (error) {
      if (!(error instanceof ExclusiveLockNeeded)) throw error;
      return recordSettlement(input, amount, payerId, receiverId, true);
    }
  },
};

async function recordSettlement(
  input: CreateGroupSettlementInput,
  amount: number,
  payerId: string,
  receiverId: string,
  exclusive: boolean
) {
  return prisma.$transaction(async (tx) => {
    // A group deleted before (or while) this request waited on the lock: 404, never an FK 500.
    const group = exclusive ? await lockGroupForUpdate(tx, input.groupId) : await lockGroupForShare(tx, input.groupId);
    if (!group) {
      throw new RequestError(GROUP_NOT_FOUND, 404);
    }

    const memberships = await tx.groupMember.findMany({
      where: {
        groupId: input.groupId,
        userId: {
          in: [input.requesterId, payerId, receiverId],
        },
      },
      select: {
        userId: true,
        role: true,
      },
    });
    const memberIds = new Set(memberships.map((membership) => membership.userId));
    const requester = memberships.find((membership) => membership.userId === input.requesterId);

    // Same answer as a missing group, so an outsider can't probe which group ids exist.
    if (!requester) {
      throw new RequestError(GROUP_NOT_FOUND, 404);
    }

    // Only this group's guests (removed ones keep placeholderGroupId), so the answer says nothing about ids elsewhere.
    // Any other id counts as a person here, and the membership checks below reject it if it isn't in the group.
    const guests = await tx.user.findMany({
      where: { id: { in: [payerId, receiverId] }, isPlaceholder: true, placeholderGroupId: input.groupId },
      select: { id: true },
    });
    const guestIds = new Set(guests.map((guest) => guest.id));
    const party = (id: string) => ({ id, isPlaceholder: guestIds.has(id) });
    if (!canRecordGroupSettlement(party(payerId), party(receiverId), input.requesterId, isGroupAdminRole(requester.role))) {
      throw settlementNotPartyError();
    }

    const payerIsMember = memberIds.has(payerId);
    const receiverIsMember = memberIds.has(receiverId);
    if (!payerIsMember && !receiverIsMember) {
      throw new RequestError(BOTH_FORMER_MEMBERS_MESSAGE);
    }
    if (!payerIsMember || !receiverIsMember) {
      if (!exclusive) throw new ExclusiveLockNeeded();
      await assertFormerMemberSettlement(
        tx,
        input.groupId,
        group.simplifyDebts,
        payerId,
        receiverId,
        payerIsMember ? receiverId : payerId,
        amount
      );
    }

    const settlement = await tx.settlement.create({
      data: {
        amount,
        groupId: input.groupId,
        payerId,
        receiverId,
        createdById: input.requesterId,
      },
      select: {
        id: true,
        amount: true,
        createdAt: true,
        groupId: true,
        payerId: true,
        receiverId: true,
        payer: { select: participantSelect },
        receiver: { select: participantSelect },
      },
    });

    await tx.activity.create({
      data: {
        type: "SETTLEMENT_ADDED",
        message: `${displayName({ name: input.actorName })} recorded a payment of Rs ${amount} from ${displayName(settlement.payer)} to ${displayName(settlement.receiver)}`,
        groupId: input.groupId,
        userId: input.requesterId,
        metadata: {
          amount,
          payerId,
          receiverId,
        },
      },
    });

    return settlement;
  }, GROUP_TX_OPTIONS);
}
