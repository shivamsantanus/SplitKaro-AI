import { NextResponse } from "next/server";
import { getAuthSession } from "@/lib/session";
import { errorResponse, invalidBody, readJsonObject } from "@/lib/http";
import { isRateLimited, rateLimitRetryAfter } from "@/lib/rate-limit";
import { parseExpensesFromText } from "@/lib/telegram-expense-parser";

// Matches the paste modal's limit; the cap lives here, not in the parser, so the bots are unaffected.
const MAX_TEXT_LENGTH = 3000;

export async function POST(req: Request) {
  try {
    const session = await getAuthSession();

    if (!session?.user?.email || !session.user.id) {
      return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
    }

    const body = await readJsonObject(req);
    if (!body) return invalidBody();

    const text = typeof body.text === "string" ? body.text.trim() : "";

    if (!text) {
      return NextResponse.json({ message: "Text is required" }, { status: 400 });
    }

    if (text.length > MAX_TEXT_LENGTH) {
      return NextResponse.json(
        { message: `Text is too long (max ${MAX_TEXT_LENGTH} characters)` },
        { status: 400 }
      );
    }

    // Shared with group parse and keyed by user id, so no email lands in a Redis key.
    // Fails open when Redis is down; Gemini's own quota is the backstop.
    if (await isRateLimited(`ai-parse:${session.user.id}`, 20, 60)) {
      return NextResponse.json(
        { message: "Too many requests. Please wait a minute and try again.", code: "rate_limited" },
        { status: 429, headers: { "Retry-After": "60" } }
      );
    }

    // Checked only after the minute bucket passes, so rejected retries never burn the daily budget.
    const dayRetryAfter = await rateLimitRetryAfter(`ai-parse-day:${session.user.id}`, 300, 86400);
    if (dayRetryAfter !== null) {
      return NextResponse.json(
        { message: "Daily limit reached. Please try again later.", code: "daily_limit" },
        { status: 429, headers: { "Retry-After": String(dayRetryAfter) } }
      );
    }

    const expenses = await parseExpensesFromText(text);

    if (expenses.length === 0) {
      return NextResponse.json(
        { message: "Nothing detected. Try speaking more clearly." },
        { status: 422 }
      );
    }

    return NextResponse.json({ expenses });
  } catch (error) {
    return errorResponse("Personal parse error:", error);
  }
}
