import { NextResponse } from "next/server";
import { getAuthSession } from "@/lib/session";
import prisma from "@/lib/prisma";
import { groupSettlementService } from "@/lib/group-settlement-service";
import { publishUserEvent } from "@/lib/realtime";
import { invalidateUserCaches, notifyGroupChanged } from "@/lib/cache-invalidation";
import { pushSettlementChange } from "@/lib/push-service";
import { displayName, findUserByEmailWithSelect } from "@/lib/users";
import { assertParticipantsStillLive, validateSoloSettlement } from "@/lib/solo-participants";
import { RequestError, errorResponse, invalidBody, readJsonObject } from "@/lib/http";
import { beginIdempotent } from "@/lib/idempotency";
import { parseMoney } from "@/lib/validation";

export async function POST(req: Request) {
  try {
    const session = await getAuthSession();

    if (!session?.user?.email) {
      return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
    }

    const body = await readJsonObject(req);
    if (!body) return invalidBody();

    const { amount, groupId, payerId, receiverId } = body;

    if (groupId !== undefined && groupId !== null && typeof groupId !== "string") {
      return invalidBody();
    }

    const user = await findUserByEmailWithSelect(session.user.email, {
      id: true,
      name: true,
    });

    if (!user) {
      return NextResponse.json({ message: "User not found" }, { status: 404 });
    }

    const idem = await beginIdempotent(req, user.id, body);
    if (idem.kind === "respond") return idem.response;

    if (groupId) {
      let settlement;
      try {
        settlement = await groupSettlementService.create({
          groupId,
          requesterId: user.id,
          actorName: user.name,
          amount,
          payerId,
          receiverId,
          sessionUserId: session.user.id,
        });
      } catch (error) {
        if (idem.kind === "claimed") await idem.release();
        throw error;
      }

      if (idem.kind === "claimed") await idem.complete(201, settlement);
      // A former member on either side has no member row, so their caches are cleared explicitly.
      await notifyGroupChanged(groupId, "SETTLEMENT_ADDED", {
        departedUserIds: [settlement.payerId, settlement.receiverId],
      });
      pushSettlementChange("added", user.id, {
        groupId: settlement.groupId,
        payerId: settlement.payerId,
        receiverId: settlement.receiverId,
        amount: settlement.amount,
      });
      return NextResponse.json(settlement, { status: 201 });
    }

    // The JWT's user id and the DB id can differ for the same person; "I paid" maps to the DB id.
    const resolvedPayerId = payerId === session.user.id || payerId === user.id ? user.id : payerId;

    let settlement;
    try {
      const soloAmount = parseMoney(amount);
      if (typeof resolvedPayerId !== "string" || typeof receiverId !== "string") {
        throw new RequestError("Payer and receiver are required");
      }
      const soloPayerId = resolvedPayerId;
      const soloReceiverId = receiverId;
      const settlementAmount = await validateSoloSettlement({
        callerId: user.id,
        payerId: soloPayerId,
        receiverId: soloReceiverId,
        amount: soloAmount,
      });

      settlement = await prisma.$transaction(async (tx) => {
        await assertParticipantsStillLive(tx, [soloPayerId, soloReceiverId]);
        const newSettlement = await tx.settlement.create({
          data: {
            amount: settlementAmount,
            groupId: null,
            payerId: soloPayerId,
            receiverId: soloReceiverId,
            createdById: user.id,
          },
          include: {
            payer: { select: { id: true, name: true } },
            receiver: { select: { id: true, name: true } },
          }
        });

        await tx.activity.create({
          data: {
            type: "SETTLEMENT_ADDED",
            message: `${displayName(newSettlement.payer)} paid ₹${settlementAmount} to ${displayName(newSettlement.receiver)}`,
            groupId: null,
            userId: user.id,
            metadata: { amount: settlementAmount, payerId: soloPayerId, receiverId: soloReceiverId }
          }
        });

        return newSettlement;
      });
    } catch (error) {
      if (idem.kind === "claimed") await idem.release();
      throw error;
    }

    if (idem.kind === "claimed") await idem.complete(201, settlement);
    await Promise.all([invalidateUserCaches(settlement.payerId), invalidateUserCaches(settlement.receiverId)]);
    await Promise.all([
      publishUserEvent(settlement.payerId, "SETTLEMENT_ADDED"),
      publishUserEvent(settlement.receiverId, "SETTLEMENT_ADDED"),
    ]);
    pushSettlementChange("added", user.id, {
      groupId: settlement.groupId,
      payerId: settlement.payerId,
      receiverId: settlement.receiverId,
      amount: settlement.amount,
    });

    return NextResponse.json(settlement, { status: 201 });
  } catch (error) {
    return errorResponse("Settlement error", error);
  }
}
