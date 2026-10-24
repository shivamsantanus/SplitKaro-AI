import { NextResponse } from "next/server";
import { getAuthSession } from "@/lib/session";
import { findUserByEmailWithSelect } from "@/lib/users";
import {
  parseMonthYearParams,
  personalTransactionService,
  resolveSummaryPeriod,
} from "@/lib/personal-transaction-service";
import { groupAnalyticsService } from "@/lib/group-analytics-service";
import { getExpenseCategoryLabel } from "@/lib/expense-categories";
import { getCache, setCache } from "@/lib/cache";
import { errorResponse } from "@/lib/http";

export async function GET(req: Request) {
  try {
    const session = await getAuthSession();

    if (!session?.user?.email) {
      return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
    }

    const user = await findUserByEmailWithSelect(session.user.email, { id: true });

    if (!user) {
      return NextResponse.json({ message: "User not found" }, { status: 404 });
    }

    // Q15: the app sends its local month, which can differ from the server's around midnight on the 1st. Only the
    // server's current month is cached, so the one key every invalidation deletes still covers it. The entry names
    // its month, so one written just before the server's month turned over is a miss, not last month's numbers.
    const { searchParams } = new URL(req.url);
    const { month, year } = resolveSummaryPeriod(parseMonthYearParams(searchParams));
    const current = resolveSummaryPeriod({});
    const period = `${year}-${month}`;
    const cacheKey =
      month === current.month && year === current.year ? `analytics:overview:${user.id}` : null;
    if (cacheKey) {
      const cached = await getCache<{ period?: unknown; overview?: unknown }>(cacheKey);
      if (cached?.period === period && cached.overview) return NextResponse.json(cached.overview);
    }

    const [personalSummary, groupSummary] = await Promise.all([
      personalTransactionService.getSummary(user.id, { month, year }),
      groupAnalyticsService.getSummary(user.id),
    ]);

    const result = {
      personal: {
        thisMonthAmount: personalSummary.totals.expense.monthlyAmount,
        thisMonthCount: personalSummary.totals.expense.monthlyCount,
        lifetimeAmount: personalSummary.totals.expense.lifetimeAmount,
        lifetimeCount: personalSummary.totals.expense.lifetimeCount,
        incomeMonthly: personalSummary.totals.income.monthlyAmount,
        netMonthly: personalSummary.totals.net.monthlyAmount,
        savingsRate: personalSummary.totals.savingsRate,
        topCategories: personalSummary.expenseByCategory
          .slice(0, 3)
          .map((item: { category: string; amount: number; count: number }) => ({
            ...item,
            label: getExpenseCategoryLabel(item.category),
          })),
        recentTransactions: personalSummary.recentTransactions.slice(0, 5),
      },
      groups: {
        totalPaid: groupSummary.totals.totalPaid,
        totalOwed: groupSummary.totals.totalOwed,
        netBalance: groupSummary.totals.netBalance,
        expenseCount: groupSummary.totals.expenseCount,
        topGroups: groupSummary.topGroups.slice(0, 3),
        recentExpenses: groupSummary.recentExpenses.slice(0, 5),
        recentActivity: groupSummary.recentActivity.slice(0, 5),
      },
    };
    if (cacheKey) await setCache(cacheKey, { period, overview: result }, 180);
    return NextResponse.json(result);
  } catch (error) {
    return errorResponse("Overview analytics error", error);
  }
}
