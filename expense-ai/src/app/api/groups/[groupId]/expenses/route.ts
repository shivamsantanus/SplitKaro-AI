import { NextResponse } from "next/server";
import { getAuthSession } from "@/lib/session";
import { groupExpenseService, notifyGroupExpenseCreated } from "@/lib/group-expense-service";
import { findUserByEmailWithSelect } from "@/lib/users";
import { errorResponse, invalidBody, readJsonObject } from "@/lib/http";
import { beginIdempotent } from "@/lib/idempotency";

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

// Legacy twin of POST /api/expenses with a groupId: same service, lock, idempotency and fan-out.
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
    const { amount, description, paidById, splits, category, transactionDate } = body;

    const idem = await beginIdempotent(req, user.id, body);
    if (idem.kind === "respond") return idem.response;
    const claim = idem.kind === "claimed" ? idem : null;

    try {
      const expense = await groupExpenseService.create({
        groupId,
        requesterId: user.id,
        actorName: user.name,
        amount,
        description,
        paidById,
        splits,
        category,
        transactionDate,
      });

      await claim?.complete(201, expense);
      await notifyGroupExpenseCreated(expense, user.id);

      return NextResponse.json(expense, { status: 201 });
    } catch (error) {
      await claim?.release();
      throw error;
    }
  } catch (error) {
    return errorResponse("Group expense create error", error);
  }
}
