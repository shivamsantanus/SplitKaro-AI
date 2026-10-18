import { NextResponse } from "next/server";
import { getAuthSession } from "@/lib/session";
import { groupSettlementService } from "@/lib/group-settlement-service";
import { publishGroupEvent } from "@/lib/realtime";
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

    const settlement = await groupSettlementService.create({
      groupId,
      requesterId: user.id,
      actorName: user.name,
      amount,
      payerId,
      receiverId,
    });

    await publishGroupEvent(groupId, "SETTLEMENT_ADDED");

    return NextResponse.json(settlement, { status: 201 });
  } catch (error) {
    return errorResponse("Group settlement create error", error);
  }
}
