import { redirect } from "next/navigation";
import prisma from "@/lib/prisma";
import { getAuthSession } from "@/lib/session";
import { logRouteError } from "@/lib/http";
import { isLinkToken, peekTelegramLinkToken } from "@/lib/telegram-bot";
import { ChatLinkConfirm, type ChatLinkStatus } from "@/components/shared/ChatLinkConfirm";

interface Props {
  searchParams: Promise<{ token?: string | string[] }>;
}

// Only shows what would be linked: the token is consumed and the account changed by
// POST /api/telegram/link once the signed-in user confirms, never by opening this URL.
export default async function LinkTelegramPage({ searchParams }: Props) {
  const { token: tokenParam } = await searchParams;
  const token = typeof tokenParam === "string" ? tokenParam : null;
  const session = await getAuthSession();

  if (!session?.user?.id) {
    const callbackUrl = token ? `/link-telegram?token=${encodeURIComponent(token)}` : "/link-telegram";
    redirect(`/login?callbackUrl=${encodeURIComponent(callbackUrl)}`);
  }

  const userId = session.user.id;
  const view = {
    status: "missing" as ChatLinkStatus,
    name: null as string | null,
    handle: null as string | null,
    replacesExisting: false,
  };

  if (isLinkToken(token)) {
    try {
      const request = await peekTelegramLinkToken(token);
      if (!request) {
        view.status = "expired";
      } else {
        const [owner, user] = await Promise.all([
          prisma.user.findUnique({ where: { telegramChatId: request.chatId }, select: { id: true } }),
          prisma.user.findUnique({ where: { id: userId }, select: { telegramChatId: true } }),
        ]);
        view.status = owner && owner.id !== userId ? "taken" : "confirm";
        view.name = request.firstName;
        view.handle = request.username;
        view.replacesExisting = !!user?.telegramChatId && user.telegramChatId !== request.chatId;
      }
    } catch (error) {
      // Redis or the DB is down: fail closed and never offer a confirmation.
      logRouteError("Telegram link page error", error);
      view.status = "unavailable";
    }
  }

  return (
    <ChatLinkConfirm
      channel="telegram"
      status={view.status}
      token={view.status === "confirm" ? token : null}
      name={view.name}
      handle={view.handle}
      phoneLast4={null}
      replacesExisting={view.replacesExisting}
    />
  );
}
