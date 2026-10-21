import { NextResponse } from "next/server";
import { getAuthSession } from "@/lib/session";
import { errorResponse, invalidBody, readJsonObject } from "@/lib/http";
import { consumeAiParseQuota } from "@/lib/rate-limit";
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

    // Shared with the other parse route and the bots; fails open when Redis is down.
    const quota = await consumeAiParseQuota(session.user.id);
    if (quota) {
      return NextResponse.json(
        { message: quota.message, code: quota.code },
        { status: 429, headers: { "Retry-After": String(quota.retryAfter) } }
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
