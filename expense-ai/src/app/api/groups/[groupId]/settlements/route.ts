import { NextResponse } from "next/server";
import { getAuthSession } from "@/lib/session";
import { groupSettlementService } from "@/lib/group-settlement-service";
import { notifyGroupChanged } from "@/lib/cache-invalidation";
import { pushSettlementChange } from "@/lib/push-service";
import { beginIdempotent } from "@/lib/idempotency";
import { findUserByEmailWithSelect } from "@/lib/users";
import { errorResponse, invalidBody, readJsonObject } from "@/lib/http";

export async function GET(
  req: Request,
  { params }: { params: Promise<{ groupId: string }> }
) {
  try {
    const session = await getAuthSession();

    if (!session?.user?.email) {
      return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
    }

    const user = await findUserByEmailWithSelect(session.user.email, {
      id: true,
    });

    if (!user) {
      return NextResponse.json({ message: "User not found" }, { status: 404 });
    }

    const { groupId } = await params;
    const settlements = await groupSettlementService.list(groupId, user.id);

    return NextResponse.json(settlements);
  } catch (error) {
    return errorResponse("Group settlements fetch error", error);
  }
}

export async function POST(
  req: Request,
  { params }: { params: Promise<{ groupId: string }> }
) {
  try {
    const session = await getAuthSession();

    if (!session?.user?.email) {
      return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
    }

    const body = await readJsonObject(req);
    if (!body) return invalidBody();

    const user = await findUserByEmailWithSelect(session.user.email, {
      id: true,
      name: true,
    });

    if (!user) {
      return NextResponse.json({ message: "User not found" }, { status: 404 });
    }

    const { groupId } = await params;
    const { amount, payerId, receiverId } = body;

    const idem = await beginIdempotent(req, user.id, body);
    if (idem.kind === "respond") return idem.response;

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
  } catch (error) {
    return errorResponse("Group settlement create error", error);
  }
}
