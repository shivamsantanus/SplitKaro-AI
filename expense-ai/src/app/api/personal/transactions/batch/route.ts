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

export async function POST(req: Request) {
  try {
    const session = await getAuthSession();

    if (!session?.user?.email) {
      return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
    }

    const body = await readJsonObject(req);
    if (!body) return invalidBody();

    const { expenses } = body;

    if (!Array.isArray(expenses) || expenses.length === 0) {
      return NextResponse.json({ message: "expenses array required" }, { status: 400 });
    }

    const items: Record<string, unknown>[] = [];
    for (const item of expenses as unknown[]) {
      if (item === null || typeof item !== "object" || Array.isArray(item)) return invalidBody();
      items.push(item as Record<string, unknown>);
    }

    const user = await findUserByEmailWithSelect(session.user.email, { id: true });
    if (!user) {
      return NextResponse.json({ message: "User not found" }, { status: 404 });
    }

    const transactions = await personalTransactionService.createMany(
      user.id,
      items.map((item) => ({
        amount: item.amount,
        description: item.description,
        category: item.category,
        type: parseType(item.type),
        transactionDate: item.transactionDate,
      }))
    );

    const monthKeys = new Set(
      transactions.map((t) => `${t.transactionDate.getFullYear()}-${t.transactionDate.getMonth() + 1}`)
    );
    await Promise.all(
      [...monthKeys].map((key) => {
        const [year, month] = key.split("-").map(Number);
        return invalidatePersonalCaches(user.id, year, month);
      })
    );

    return NextResponse.json({ transactions }, { status: 201 });
  } catch (error) {
    return errorResponse("Personal batch create error", error);
  }
}
