import crypto from "crypto";
import prisma from "@/lib/prisma";
import { ensureRedis } from "@/lib/redis";
import { RequestError, logRouteError } from "@/lib/http";

const BASE = `https://api.telegram.org/bot${process.env.TELEGRAM_BOT_TOKEN}`;

const LINK_TTL_SECONDS = 900;
const LINK_TOKEN_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;
const MAX_IDENTITY_LENGTH = 64;
const linkKey = (token: string) => `tg:link:${token}`;

const TELEGRAM_LINK_EXPIRED =
  "This link has expired or was already used. Send /start to the bot to get a new one.";
const TELEGRAM_LINK_TAKEN =
  "This Telegram account is already linked to another SplitKaro account.";
const TELEGRAM_LINK_UNAVAILABLE =
  "Linking is unavailable right now. Please try again in a few minutes.";

export interface TelegramLinkRequest {
  chatId: string;
  firstName: string | null;
  username: string | null;
}

export function escapeHtml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

export function isLinkToken(token: unknown): token is string {
  return typeof token === "string" && LINK_TOKEN_PATTERN.test(token);
}

function optionalText(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim().slice(0, MAX_IDENTITY_LENGTH) : null;
}

// Tokens minted before the confirmation step hold only { chatId }; they stay valid and
// the confirmation page just shows no name. Anything else unexpected fails closed.
function parseLinkRequest(raw: string | null): TelegramLinkRequest | null {
  if (!raw) return null;
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!value || typeof value !== "object") return null;
  const fields = value as Record<string, unknown>;
  if (typeof fields.chatId !== "string" || !fields.chatId) return null;
  return {
    chatId: fields.chatId,
    firstName: optionalText(fields.firstName),
    username: optionalText(fields.username),
  };
}

export async function createTelegramLinkToken(request: TelegramLinkRequest): Promise<string> {
  const redis = await ensureRedis();
  const token = crypto.randomBytes(16).toString("hex");
  await redis.setEx(linkKey(token), LINK_TTL_SECONDS, JSON.stringify(request));
  return token;
}

export async function peekTelegramLinkToken(token: string): Promise<TelegramLinkRequest | null> {
  const redis = await ensureRedis();
  return parseLinkRequest(await redis.get(linkKey(token)));
}

// GET and DEL in one MULTI, so a double click or two accounts racing on one token
// can never both receive the chat id.
async function consumeTelegramLinkToken(token: string): Promise<TelegramLinkRequest | null> {
  let raw: unknown;
  try {
    const redis = await ensureRedis();
    [raw] = await redis.multi().get(linkKey(token)).del(linkKey(token)).exec();
  } catch (error) {
    logRouteError("Telegram link token error", error);
    throw new RequestError(TELEGRAM_LINK_UNAVAILABLE, 503);
  }
  return parseLinkRequest(typeof raw === "string" ? raw : null);
}

export async function linkTelegramChat(userId: string, token: string) {
  const request = await consumeTelegramLinkToken(token);
  if (!request) throw new RequestError(TELEGRAM_LINK_EXPIRED, 410);

  const [user, owner] = await Promise.all([
    prisma.user.findUnique({ where: { id: userId }, select: { name: true, telegramChatId: true } }),
    prisma.user.findUnique({ where: { telegramChatId: request.chatId }, select: { id: true } }),
  ]);
  if (!user) throw new RequestError("Unauthorized", 401);
  if (owner && owner.id !== userId) throw new RequestError(TELEGRAM_LINK_TAKEN, 409);

  try {
    await prisma.user.update({ where: { id: userId }, data: { telegramChatId: request.chatId } });
  } catch (error) {
    // Another account linked this chat between the owner check and the write.
    if ((error as { code?: unknown } | null)?.code === "P2002") {
      throw new RequestError(TELEGRAM_LINK_TAKEN, 409);
    }
    throw error;
  }

  return {
    name: user.name,
    chatId: request.chatId,
    previousChatId: user.telegramChatId !== request.chatId ? user.telegramChatId : null,
  };
}

async function call(method: string, body: object): Promise<void> {
  await fetch(`${BASE}/${method}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

export async function sendMessage(
  chatId: number | string,
  text: string,
  replyMarkup?: object
): Promise<void> {
  await call("sendMessage", {
    chat_id: chatId,
    text,
    parse_mode: "HTML",
    ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
  });
}

export async function editMessageText(
  chatId: number | string,
  messageId: number,
  text: string,
  replyMarkup?: object
): Promise<void> {
  await call("editMessageText", {
    chat_id: chatId,
    message_id: messageId,
    text,
    parse_mode: "HTML",
    ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
  });
}

export async function answerCallbackQuery(
  callbackQueryId: string,
  text?: string
): Promise<void> {
  await call("answerCallbackQuery", {
    callback_query_id: callbackQueryId,
    ...(text ? { text } : {}),
  });
}
