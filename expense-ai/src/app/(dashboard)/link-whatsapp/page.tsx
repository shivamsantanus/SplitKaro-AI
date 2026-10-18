import { redirect } from "next/navigation";
import prisma from "@/lib/prisma";
import { getAuthSession } from "@/lib/session";
import { logRouteError } from "@/lib/http";
import { isLinkToken, peekWhatsAppLinkToken } from "@/lib/whatsapp-bot";
import { ChatLinkConfirm, type ChatLinkStatus } from "@/components/shared/ChatLinkConfirm";

interface Props {
  searchParams: Promise<{ token?: string | string[] }>;
}

// Only shows what would be linked: the token is consumed and the account changed by
// POST /api/whatsapp/link once the signed-in user confirms, never by opening this URL.
export default async function LinkWhatsAppPage({ searchParams }: Props) {
  const { token: tokenParam } = await searchParams;
  const token = typeof tokenParam === "string" ? tokenParam : null;
  const session = await getAuthSession();

  if (!session?.user?.id) {
    const callbackUrl = token ? `/link-whatsapp?token=${encodeURIComponent(token)}` : "/link-whatsapp";
    redirect(`/login?callbackUrl=${encodeURIComponent(callbackUrl)}`);
  }

  const userId = session.user.id;
  const view = {
    status: "missing" as ChatLinkStatus,
    name: null as string | null,
    phoneLast4: null as string | null,
    replacesExisting: false,
  };

  if (isLinkToken(token)) {
    try {
      const request = await peekWhatsAppLinkToken(token);
      if (!request) {
        view.status = "expired";
      } else {
        const [owner, user] = await Promise.all([
          prisma.user.findUnique({ where: { whatsappPhone: request.phone }, select: { id: true } }),
          prisma.user.findUnique({ where: { id: userId }, select: { whatsappPhone: true } }),
        ]);
        view.status = owner && owner.id !== userId ? "taken" : "confirm";
        view.name = request.name;
        // Enough for the user to recognise their own number without printing all of it.
        view.phoneLast4 = request.phone.replace(/\D/g, "").slice(-4) || null;
        view.replacesExisting = !!user?.whatsappPhone && user.whatsappPhone !== request.phone;
      }
    } catch (error) {
      // Redis or the DB is down: fail closed and never offer a confirmation.
      logRouteError("WhatsApp link page error", error);
      view.status = "unavailable";
    }
  }

  return (
    <ChatLinkConfirm
      channel="whatsapp"
      status={view.status}
      token={view.status === "confirm" ? token : null}
      name={view.name}
      handle={null}
      phoneLast4={view.phoneLast4}
      replacesExisting={view.replacesExisting}
    />
  );
}
