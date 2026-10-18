import { NextResponse } from "next/server";
import { getAuthSession } from "@/lib/session";
import prisma from "@/lib/prisma";
import { groupSettlementService } from "@/lib/group-settlement-service";
import { publishGroupEvent, publishUserEvent } from "@/lib/realtime";
import { invalidateGroupCaches, invalidateUserCaches } from "@/lib/cache-invalidation";
import { displayName, findUserByEmailWithSelect } from "@/lib/users";
import { validateSoloSettlement } from "@/lib/solo-participants";
import { errorResponse, invalidBody, readJsonObject } from "@/lib/http";

export async function POST(req: Request) {
  try {
    const session = await getAuthSession();

    if (!session?.user?.email) {
      return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
    }

    const body = await readJsonObject(req);
    if (!body) return invalidBody();

    const { amount, groupId, payerId, receiverId } = body;

    if (!amount || !payerId || !receiverId) {
      return NextResponse.json(
        { message: "Missing required fields" },
        { status: 400 }
      );
    }

    if (typeof payerId !== "string" || typeof receiverId !== "string") {
      return NextResponse.json({ message: "Payer and receiver are required" }, { status: 400 });
    }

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

    // If the client sent its own session ID as payerId, replace it with the
    // server-verified user.id (found by email). This prevents JWT-token vs
    // database-ID mismatches from breaking the group membership check.
    const sessionUserId = session.user.id
    const resolvedPayerId = (payerId === sessionUserId || payerId === user.id)
      ? user.id
      : payerId

    if (groupId) {
      const settlement = await groupSettlementService.create({
        groupId,
        requesterId: user.id,
        actorName: user.name,
        amount,
        payerId: resolvedPayerId,
        receiverId,
      });

      await invalidateGroupCaches(groupId);
      await publishGroupEvent(groupId, "SETTLEMENT_ADDED");
      return NextResponse.json(settlement, { status: 201 });
    }

    const settlementAmount = await validateSoloSettlement({
      callerId: user.id,
      payerId: resolvedPayerId,
      receiverId,
      amount,
    });

    // Create settlement and log activity
    const settlement = await prisma.$transaction(async (tx) => {
      const newSettlement = await tx.settlement.create({
        data: {
          amount: settlementAmount,
          groupId: null,
          payerId: resolvedPayerId,
          receiverId,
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
          metadata: { amount: settlementAmount, payerId: resolvedPayerId, receiverId }
        }
      });

      return newSettlement;
    });

    await Promise.all([
      publishUserEvent(resolvedPayerId, "SETTLEMENT_ADDED"),
      publishUserEvent(receiverId, "SETTLEMENT_ADDED"),
      invalidateUserCaches(resolvedPayerId),
      invalidateUserCaches(receiverId),
    ]);

    return NextResponse.json(settlement, { status: 201 });
  } catch (error) {
    return errorResponse("Settlement error", error);
  }
}
