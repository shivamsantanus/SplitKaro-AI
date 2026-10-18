import { NextResponse } from "next/server";
import { getAuthSession } from "@/lib/session";
import { personalTransactionService } from "@/lib/personal-transaction-service";
import { findUserByEmailWithSelect } from "@/lib/users";
import { invalidatePersonalCaches } from "@/lib/cache-invalidation";
import { errorResponse, invalidBody, readJsonObject } from "@/lib/http";
import { TransactionType } from "@/generated/prisma";

function parseType(value: unknown): TransactionType | null {
  if (value === "INCOME") return TransactionType.INCOME;
  if (value === "EXPENSE") return TransactionType.EXPENSE;
  return null;
}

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
      type: parseType(body.type),
      transactionDate: body.transactionDate,
    });

    const d = transaction.transactionDate;
    await invalidatePersonalCaches(user.id, d.getFullYear(), d.getMonth() + 1);

    return NextResponse.json(transaction);
  } catch (error) {
    return errorResponse("Personal transaction update error", error);
  }
}

export async function DELETE(
  req: Request,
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

    const rawDate = new URL(req.url).searchParams.get("transactionDate");
    if (rawDate) {
      const d = new Date(rawDate);
      await invalidatePersonalCaches(user.id, d.getFullYear(), d.getMonth() + 1);
    }

    return NextResponse.json({ message: "Transaction deleted successfully" });
  } catch (error) {
    return errorResponse("Personal transaction delete error", error);
  }
}
