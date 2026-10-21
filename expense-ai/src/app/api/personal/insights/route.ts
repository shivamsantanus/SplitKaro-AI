import { NextResponse } from "next/server";
import { getAuthSession } from "@/lib/session";
import { personalInsightsService } from "@/lib/personal-insights-service";
import { parseMonthYearParams, resolveSummaryPeriod } from "@/lib/personal-transaction-service";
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

    const user = await findUserByEmailWithSelect(session.user.email, { id: true });

    if (!user) {
      return NextResponse.json({ message: "User not found" }, { status: 404 });
    }

    const { searchParams } = new URL(req.url);
    // No params resolves to the current month, so it shares the explicit current month's entry.
    const { month, year } = resolveSummaryPeriod(parseMonthYearParams(searchParams));

    const generation = await getCacheGeneration(personalCacheGenerationKey(user.id));
    // A failed generation read means Redis is unreliable right now: compute without caching.
    const cacheKey = generation === null ? null : `personal:insights:${user.id}:${generation}:${year}:${month}`;
    if (cacheKey) {
      const cached = await getCache(cacheKey);
      if (cached) return NextResponse.json(cached);
    }

    const insights = await personalInsightsService.generate(user.id, { month, year });

    // Only cache real results — an empty/failed run should retry next load.
    if (cacheKey && insights.insights.length > 0) {
      await setCache(cacheKey, insights, 10800); // 3h — AI output changes slowly
    }

    return NextResponse.json(insights);
  } catch (error) {
    return errorResponse("Personal insights error", error);
  }
}
