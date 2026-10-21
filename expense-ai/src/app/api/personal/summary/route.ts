import { NextResponse } from "next/server";
import { getAuthSession } from "@/lib/session";
import { getExpenseCategoryLabel } from "@/lib/expense-categories";
import { getIncomeCategoryLabel } from "@/lib/income-categories";
import {
  parseMonthYearParams,
  personalTransactionService,
  resolveSummaryPeriod,
} from "@/lib/personal-transaction-service";
import { findUserByEmailWithSelect } from "@/lib/users";
import { getCache, getCacheGeneration, setCache } from "@/lib/cache";
import { personalCacheGenerationKey } from "@/lib/cache-invalidation";
import { errorResponse } from "@/lib/http";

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
    const { month, year } = resolveSummaryPeriod(parseMonthYearParams(searchParams));
    // Default on: a group expense you're part of is money you spent.
    const includeGroupExpenses = searchParams.get("includeGroup") !== "false";

    // Read before the DB query, so a mutation that lands meanwhile leaves this result on a dead key.
    const generation = await getCacheGeneration(personalCacheGenerationKey(user.id));
    // A failed generation read means Redis is unreliable right now: compute without caching.
    const cacheKey =
      generation === null
        ? null
        : `personal:summary:${user.id}:${generation}:${year}:${month}:${includeGroupExpenses ? "g1" : "g0"}`;
    if (cacheKey) {
      const cached = await getCache(cacheKey);
      if (cached) return NextResponse.json(cached);
    }

    const summary = await personalTransactionService.getSummary(user.id, {
      month,
      year,
      includeGroupExpenses,
    });

    const withLabel = (label: (category: string) => string) => (item: {
      category: string;
      amount: number;
      count: number;
    }) => ({ ...item, label: label(item.category) });

    const result = {
      ...summary,
      expenseByCategory: summary.expenseByCategory.map(withLabel(getExpenseCategoryLabel)),
      incomeByCategory: summary.incomeByCategory.map(withLabel(getIncomeCategoryLabel)),
    };
    if (cacheKey) await setCache(cacheKey, result, 120);
    return NextResponse.json(result);
  } catch (error) {
    return errorResponse("Personal summary fetch error", error);
  }
}
