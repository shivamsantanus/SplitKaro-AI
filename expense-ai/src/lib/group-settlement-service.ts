import prisma from "@/lib/prisma";
import { RequestError } from "@/lib/http";
import { displayName } from "@/lib/users";

type CreateGroupSettlementInput = {
  groupId: string;
  requesterId: string;
  actorName: string | null;
  amount: unknown;
  payerId: unknown;
  receiverId: unknown;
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
    await this.assertGroupMember(input.groupId, input.requesterId);

    const amount = Number(input.amount);
    const { payerId, receiverId } = input;

    if (!Number.isFinite(amount) || amount <= 0) {
      throw new RequestError("Amount must be greater than 0");
    }

    if (typeof payerId !== "string" || !payerId || typeof receiverId !== "string" || !receiverId) {
      throw new RequestError("Payer and receiver are required");
    }

    if (payerId === receiverId) {
      throw new RequestError("Payer and receiver must be different users");
    }

    const participants = await prisma.groupMember.findMany({
      where: {
        groupId: input.groupId,
        userId: {
          in: [payerId, receiverId],
        },
      },
      select: {
        userId: true,
      },
    });

    const participantIds = new Set(participants.map((participant) => participant.userId));

    if (!participantIds.has(payerId) || !participantIds.has(receiverId)) {
      throw new RequestError("Payer and receiver must both be members of this group");
    }

    return prisma.$transaction(async (tx) => {
      const settlement = await tx.settlement.create({
        data: {
          amount,
          groupId: input.groupId,
          payerId,
          receiverId,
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
    });
  },
};
