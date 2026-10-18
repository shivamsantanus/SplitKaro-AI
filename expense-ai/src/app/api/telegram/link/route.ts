import { NextResponse, after } from "next/server";
import { getAuthSession } from "@/lib/session";
import { errorResponse, invalidBody, logRouteError, readJsonObject } from "@/lib/http";
import { escapeHtml, isLinkToken, linkTelegramChat, sendMessage } from "@/lib/telegram-bot";

export async function POST(req: Request) {
  try {
    const session = await getAuthSession();
    if (!session?.user?.id) {
      return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
    }

    const body = await readJsonObject(req);
    if (!body) return invalidBody();

    if (!isLinkToken(body.token)) {
      return NextResponse.json({ message: "A valid link token is required" }, { status: 400 });
    }

    const linked = await linkTelegramChat(session.user.id, body.token);

    // The user's name reaches the chat only now, after they confirmed on the web.
    after(async () => {
      try {
        const name = escapeHtml(linked.name?.trim() || "there");
        await sendMessage(
          linked.chatId,
          `✅ <b>Account linked!</b>\n\nHello, ${name}! You can now add expenses directly from Telegram.\n\nTry it:\n• <code>lunch 200</code>\n• <code>coffee 80, metro 30</code>`
        );
        if (linked.previousChatId) {
          await sendMessage(
            linked.previousChatId,
            "🔌 This chat is no longer linked to SplitKaro: your account was linked to another Telegram account.\n\nUse /start to link this chat again."
          );
        }
      } catch (error) {
        logRouteError("Telegram link notify error", error);
      }
    });

    return NextResponse.json({ linked: true });
  } catch (error) {
    return errorResponse("Telegram link error", error);
  }
}
