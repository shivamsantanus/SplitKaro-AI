import crypto from "crypto";
import prisma from "@/lib/prisma";
import { withRedis, type AppRedisClient } from "@/lib/redis";
import { RequestError, logRouteError } from "@/lib/http";
import { isDeletedAccountEmail } from "@/lib/users";

const BASE = `https://graph.facebook.com/v20.0/${process.env.WHATSAPP_PHONE_NUMBER_ID}`;

// Webhooks answer synchronously, so a slow Graph API must not hold the request. Never throws:
// a failed reply must not undo or repeat the work it reports.
const OUTBOUND_TIMEOUT_MS = 5000;

async function call(body: object): Promise<void> {
  let res: Response;
  try {
    res = await fetch(`${BASE}/messages`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${process.env.WHATSAPP_ACCESS_TOKEN}`,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(OUTBOUND_TIMEOUT_MS),
    });
  } catch (error) {
    logRouteError("WhatsApp API error", error);
    return;
  }

  if (!res.ok) {
    // Meta's error text can quote the recipient number, so only the numeric code is logged.
    const err: unknown = await res.json().catch(() => null);
    const code = (err as { error?: { code?: unknown } } | null)?.error?.code;
    console.error("[WhatsApp API Error]", res.status, typeof code === "number" ? code : "");
  }
}

const LINK_TTL_SECONDS = 900;
// Fits a cold TLS round trip to the cloud Redis.
const LINK_REDIS_TIMEOUT_MS = 2000;
const LINK_TOKEN_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;
const MAX_IDENTITY_LENGTH = 64;
const linkKey = (token: string) => `wa:link:${token}`;

const WHATSAPP_LINK_EXPIRED =
  "This link has expired or was already used. Send /start to the bot to get a new one.";
const WHATSAPP_LINK_TAKEN =
  "This WhatsApp number is already linked to another SplitKaro account.";
const WHATSAPP_LINK_UNAVAILABLE =
  "Linking is unavailable right now. Please try again in a few minutes.";

export interface WhatsAppLinkRequest {
  phone: string;
  name: string | null;
}

export function isLinkToken(token: unknown): token is string {
  return typeof token === "string" && LINK_TOKEN_PATTERN.test(token);
}

// Tokens minted before the confirmation step hold only { phone }; they stay valid and
// the confirmation page just shows no name. Anything else unexpected fails closed.
function parseLinkRequest(raw: string | null): WhatsAppLinkRequest | null {
  if (!raw) return null;
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!value || typeof value !== "object") return null;
  const fields = value as Record<string, unknown>;
  if (typeof fields.phone !== "string" || !fields.phone) return null;
  const name = typeof fields.name === "string" ? fields.name.trim().slice(0, MAX_IDENTITY_LENGTH) : "";
  return { phone: fields.phone, name: name || null };
}

// Fails closed (503) within the bound: without the token store there is nothing to link.
async function withLinkRedis<T>(op: (redis: AppRedisClient) => Promise<T>): Promise<T> {
  try {
    return await withRedis(op, { timeoutMs: LINK_REDIS_TIMEOUT_MS });
  } catch (error) {
    logRouteError("WhatsApp link token error", error);
    throw new RequestError(WHATSAPP_LINK_UNAVAILABLE, 503);
  }
}

export async function createWhatsAppLinkToken(request: WhatsAppLinkRequest): Promise<string> {
  const token = crypto.randomBytes(16).toString("hex");
  await withLinkRedis((redis) => redis.setEx(linkKey(token), LINK_TTL_SECONDS, JSON.stringify(request)));
  return token;
}

export async function peekWhatsAppLinkToken(token: string): Promise<WhatsAppLinkRequest | null> {
  return parseLinkRequest(await withLinkRedis((redis) => redis.get(linkKey(token))));
}

// GET and DEL in one MULTI, so a double click or two accounts racing on one token
// can never both receive the phone number.
async function consumeWhatsAppLinkToken(token: string): Promise<WhatsAppLinkRequest | null> {
  // A timed-out MULTI may still have deleted the token; the user then re-sends /start.
  const [raw] = await withLinkRedis((redis) => redis.multi().get(linkKey(token)).del(linkKey(token)).exec());
  return parseLinkRequest(typeof raw === "string" ? raw : null);
}

export async function linkWhatsAppPhone(userId: string, token: string) {
  const request = await consumeWhatsAppLinkToken(token);
  if (!request) throw new RequestError(WHATSAPP_LINK_EXPIRED, 410);

  const [user, owner] = await Promise.all([
    prisma.user.findUnique({ where: { id: userId }, select: { name: true, email: true, whatsappPhone: true } }),
    prisma.user.findUnique({ where: { whatsappPhone: request.phone }, select: { id: true } }),
  ]);
  // An old web cookie of a deleted account still carries its id; its anonymised row can't link a bot.
  if (!user || isDeletedAccountEmail(user.email)) throw new RequestError("Unauthorized", 401);
  if (owner && owner.id !== userId) throw new RequestError(WHATSAPP_LINK_TAKEN, 409);

  try {
    // Matching the email read above makes a deletion committed in between a miss, not a re-link.
    const { count } = await prisma.user.updateMany({ where: { id: userId, email: user.email }, data: { whatsappPhone: request.phone } });
    if (count === 0) throw new RequestError("Unauthorized", 401);
  } catch (error) {
    // Another account linked this number between the owner check and the write.
    if ((error as { code?: unknown } | null)?.code === "P2002") {
      throw new RequestError(WHATSAPP_LINK_TAKEN, 409);
    }
    throw error;
  }

  return {
    name: user.name,
    phone: request.phone,
    previousPhone: user.whatsappPhone !== request.phone ? user.whatsappPhone : null,
  };
}

export async function sendMessage(to: string, text: string): Promise<void> {
  await call({
    messaging_product: "whatsapp",
    to,
    type: "text",
    text: { body: text },
  });
}

export interface ButtonOption {
  id: string;
  title: string;
}

export async function sendButtons(
  to: string,
  bodyText: string,
  buttons: ButtonOption[]
): Promise<void> {
  await call({
    messaging_product: "whatsapp",
    to,
    type: "interactive",
    interactive: {
      type: "button",
      body: { text: bodyText },
      action: {
        buttons: buttons.slice(0, 3).map((b) => ({
          type: "reply",
          reply: { id: b.id, title: b.title.slice(0, 20) },
        })),
      },
    },
  });
}

export interface ListRow {
  id: string;
  title: string;
  description?: string;
}

export async function sendList(
  to: string,
  bodyText: string,
  buttonLabel: string,
  rows: ListRow[]
): Promise<void> {
  await call({
    messaging_product: "whatsapp",
    to,
    type: "interactive",
    interactive: {
      type: "list",
      body: { text: bodyText },
      action: {
        button: buttonLabel.slice(0, 20),
        sections: [
          {
            title: "Options",
            rows: rows.slice(0, 10).map((r) => ({
              id: r.id,
              title: r.title.slice(0, 24),
              ...(r.description ? { description: r.description.slice(0, 72) } : {}),
            })),
          },
        ],
      },
    },
  });
}

export async function markAsRead(messageId: string): Promise<void> {
  await call({
    messaging_product: "whatsapp",
    status: "read",
    message_id: messageId,
  });
}
