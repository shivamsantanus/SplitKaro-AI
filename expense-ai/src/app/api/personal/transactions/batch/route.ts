import { NextResponse } from "next/server";
import { getAuthSession } from "@/lib/session";
import { personalTransactionService } from "@/lib/personal-transaction-service";
import { findUserByEmailWithSelect } from "@/lib/users";
import { invalidatePersonalCaches } from "@/lib/cache-invalidation";
import { errorResponse, invalidBody, readJsonObject } from "@/lib/http";
import { beginIdempotent } from "@/lib/idempotency";
import { LIMITS, readBoundedArray } from "@/lib/validation";

export async function POST(req: Request) {
  try {
    const session = await getAuthSession();

    if (!session?.user?.email) {
      return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
    }

    const body = await readJsonObject(req);
    if (!body) return invalidBody();

    // The cap is checked before the user lookup, so an oversized batch costs no DB work.
    const expenses = readBoundedArray(body.expenses, { field: "Transactions", min: 1, max: LIMITS.BATCH_MAX });

    const items: Record<string, unknown>[] = [];
    for (const item of expenses) {
      if (item === null || typeof item !== "object" || Array.isArray(item)) return invalidBody();
      items.push(item as Record<string, unknown>);
    }

    const user = await findUserByEmailWithSelect(session.user.email, { id: true });
    if (!user) {
      return NextResponse.json({ message: "User not found" }, { status: 404 });
    }

    const idem = await beginIdempotent(req, user.id, body);
    if (idem.kind === "respond") return idem.response;

    let transactions;
    try {
      transactions = await personalTransactionService.createMany(
        user.id,
        items.map((item) => ({
          amount: item.amount,
          description: item.description,
          category: item.category,
          type: item.type,
          transactionDate: item.transactionDate,
        }))
      );
    } catch (error) {
      if (idem.kind === "claimed") await idem.release();
      throw error;
    }

    const responseBody = { transactions };
    if (idem.kind === "claimed") await idem.complete(201, responseBody);
    // One generation bump per request, however many months the items span.
    await invalidatePersonalCaches(user.id);

    return NextResponse.json(responseBody, { status: 201 });
  } catch (error) {
    return errorResponse("Personal batch create error", error);
  }
}
