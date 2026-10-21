import { NextResponse } from "next/server";
import { getAuthSession } from "@/lib/session";
import { parseMonthYearParams, personalTransactionService } from "@/lib/personal-transaction-service";
import { findUserByEmailWithSelect } from "@/lib/users";
import { invalidatePersonalCaches } from "@/lib/cache-invalidation";
import { errorResponse, invalidBody, readJsonObject } from "@/lib/http";
import { beginIdempotent } from "@/lib/idempotency";
import { TransactionType } from "@/generated/prisma";

function parseType(value: unknown): TransactionType | null {
  if (value === "INCOME") return TransactionType.INCOME;
  if (value === "EXPENSE") return TransactionType.EXPENSE;
  return null;
}

export async function GET(req: Request) {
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

    const { searchParams } = new URL(req.url);
    const { month, year } = parseMonthYearParams(searchParams);
    const type = parseType(searchParams.get("type"));
    const includeGroupExpenses = searchParams.get("includeGroup") !== "false";

    const transactions = await personalTransactionService.list(user.id, {
      month,
      year,
      type,
      includeGroupExpenses,
    });
    return NextResponse.json(transactions);
  } catch (error) {
    return errorResponse("Personal transactions fetch error", error);
  }
}

export async function POST(req: Request) {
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

    const idem = await beginIdempotent(req, user.id, body);
    if (idem.kind === "respond") return idem.response;

    let transaction;
    try {
      transaction = await personalTransactionService.create({
        ownerId: user.id,
        amount: body.amount,
        description: body.description,
        category: body.category,
        type: body.type,
        transactionDate: body.transactionDate,
      });
    } catch (error) {
      if (idem.kind === "claimed") await idem.release();
      throw error;
    }

    if (idem.kind === "claimed") await idem.complete(201, transaction);
    await invalidatePersonalCaches(user.id);

    return NextResponse.json(transaction, { status: 201 });
  } catch (error) {
    return errorResponse("Personal transaction create error", error);
  }
}
