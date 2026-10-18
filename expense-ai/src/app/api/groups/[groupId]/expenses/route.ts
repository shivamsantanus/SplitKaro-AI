import { NextResponse } from "next/server";
import { getAuthSession } from "@/lib/session";
import { groupExpenseService } from "@/lib/group-expense-service";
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
    const expenses = await groupExpenseService.list(groupId, user.id);

    return NextResponse.json(expenses);
  } catch (error) {
    return errorResponse("Group expenses fetch error", error);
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
    const { amount, description, paidById, splits, category } = body;

    const expense = await groupExpenseService.create({
      groupId,
      requesterId: user.id,
      actorName: user.name,
      amount,
      description,
      paidById,
      splits,
      category,
    });

    await publishGroupEvent(groupId, "EXPENSE_ADDED");

    return NextResponse.json(expense, { status: 201 });
  } catch (error) {
    return errorResponse("Group expense create error", error);
  }
}
