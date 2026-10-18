import { NextResponse } from "next/server";
import { getAuthSession } from "@/lib/session";
import { findUserByEmailWithSelect } from "@/lib/users";
import { groupAnalyticsService } from "@/lib/group-analytics-service";
import { getCache, setCache } from "@/lib/cache";
import { logRouteError } from "@/lib/http";

export async function GET() {
  try {
    const session = await getAuthSession();

    if (!session?.user?.email) {
      return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
    }

    const user = await findUserByEmailWithSelect(session.user.email, { id: true });

    if (!user) {
      return NextResponse.json({ message: "User not found" }, { status: 404 });
    }

    const cacheKey = `analytics:groups:${user.id}`;
    const cached = await getCache(cacheKey);
    if (cached) return NextResponse.json(cached);

    const summary = await groupAnalyticsService.getSummary(user.id);
    await setCache(cacheKey, summary, 180);
    return NextResponse.json(summary);
  } catch (error) {
    logRouteError("Group analytics error", error);
    return NextResponse.json({ message: "Something went wrong" }, { status: 500 });
  }
}
