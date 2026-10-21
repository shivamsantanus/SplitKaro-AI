import { NextResponse } from "next/server";
import { getAuthSession } from "@/lib/session";
import { personalTransactionService } from "@/lib/personal-transaction-service";
import { findUserByEmailWithSelect } from "@/lib/users";
import { invalidatePersonalCaches } from "@/lib/cache-invalidation";
import { errorResponse, invalidBody, readJsonObject } from "@/lib/http";

export async function PUT(
  req: Request,
  { params }: { params: Promise<{ transactionId: string }> }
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
    });

    if (!user) {
      return NextResponse.json({ message: "User not found" }, { status: 404 });
    }

    const { transactionId } = await params;

    const transaction = await personalTransactionService.update({
      transactionId,
      ownerId: user.id,
      amount: body.amount,
      description: body.description,
      category: body.category,
      type: body.type,
      transactionDate: body.transactionDate,
    });

    await invalidatePersonalCaches(user.id);

    return NextResponse.json(transaction);
  } catch (error) {
    return errorResponse("Personal transaction update error", error);
  }
}

export async function DELETE(
  _req: Request,
  { params }: { params: Promise<{ transactionId: string }> }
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

    const { transactionId } = await params;
    await personalTransactionService.remove(transactionId, user.id);

    // ?transactionDate= is still sent by the web but ignored: invalidation no longer depends on it.
    await invalidatePersonalCaches(user.id);

    return NextResponse.json({ message: "Transaction deleted successfully" });
  } catch (error) {
    return errorResponse("Personal transaction delete error", error);
  }
}
