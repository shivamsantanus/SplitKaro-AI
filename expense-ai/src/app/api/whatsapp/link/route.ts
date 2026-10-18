import { NextResponse, after } from "next/server";
import { getAuthSession } from "@/lib/session";
import { errorResponse, invalidBody, logRouteError, readJsonObject } from "@/lib/http";
import { isLinkToken, linkWhatsAppPhone, sendMessage } from "@/lib/whatsapp-bot";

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

    const linked = await linkWhatsAppPhone(session.user.id, body.token);

    // The user's name reaches the chat only now, after they confirmed on the web.
    after(async () => {
      try {
        const name = linked.name?.trim() || "there";
        await sendMessage(
          linked.phone,
          `✅ *Account linked!*\n\nHello, ${name}! You can now add expenses directly from WhatsApp.\n\nTry it:\n• lunch 200\n• coffee 80, metro 30`
        );
        if (linked.previousPhone) {
          await sendMessage(
            linked.previousPhone,
            "🔌 This number is no longer linked to SplitKaro: your account was linked to another WhatsApp number.\n\nSend /start to link this number again."
          );
        }
      } catch (error) {
        logRouteError("WhatsApp link notify error", error);
      }
    });

    return NextResponse.json({ linked: true });
  } catch (error) {
    return errorResponse("WhatsApp link error", error);
  }
}
