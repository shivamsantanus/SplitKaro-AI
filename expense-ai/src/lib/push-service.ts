import { after } from "next/server";
import prisma from "@/lib/prisma";
import { redisFailOpen } from "@/lib/redis";
import { logRouteError } from "@/lib/http";
import { isLocalDatabase } from "@/lib/local-database";
import { formatCurrency } from "@/lib/currency";
import { displayName } from "@/lib/users";
import en from "@/locales/en.json";
import hi from "@/locales/hi.json";
import or from "@/locales/or.json";

export const PUSH_LOCALES = ["en", "hi", "or"] as const;
export type PushLocale = (typeof PUSH_LOCALES)[number];
type PushKey = keyof typeof en.push;

const PUSH_TEXT: Record<PushLocale, Record<PushKey, string>> = { en: en.push, hi: hi.push, or: or.push };

const EXPO_API_URL = "https://exp.host/--/api/v2";
const SEND_BATCH = 100;
const RECEIPT_BATCH = 1000;
const RECEIPT_DELAY_MS = 15 * 60_000;
// Expo answers within about 15 minutes; a ticket still unanswered after this is dropped, so it can't keep
// newer tickets out of the 1000 checked at a time.
const RECEIPT_GIVE_UP_MS = 2 * 3_600_000;
const EXPO_TIMEOUT_MS = 10_000;
// A notification about an expense is noise once it is days old.
const PUSH_TTL_SECONDS = 3 * 24 * 3600;
const RECEIPT_CHECK_KEY = "push:receipts:checked";
const RECEIPT_CHECK_INTERVAL_S = 60;
// Matches the channel the app creates on Android.
export const ANDROID_CHANNEL_ID = "activity";
export const SOLO_GROUP_ROUTE_ID = "solo-transactions";

// Overrides exist for the e2e suite (a local mock of Expo's API, receipts without the 15-minute wait);
// production always talks to Expo with the real delay.
function testOverride(name: string) {
  if (process.env.NODE_ENV === "production" || !isLocalDatabase()) return undefined;
  return process.env[name] || undefined;
}

function expoApiUrl() {
  return testOverride("EXPO_PUSH_API_URL") ?? EXPO_API_URL;
}

function receiptCheckIntervalS() {
  const override = Number(testOverride("PUSH_RECEIPT_INTERVAL_S"));
  return Number.isInteger(override) && override >= 1 ? override : RECEIPT_CHECK_INTERVAL_S;
}

function receiptDelayMs() {
  const override = Number(testOverride("PUSH_RECEIPT_DELAY_MS"));
  return Number.isFinite(override) && override >= 0 ? override : RECEIPT_DELAY_MS;
}

export function isPushLocale(value: unknown): value is PushLocale {
  return typeof value === "string" && (PUSH_LOCALES as readonly string[]).includes(value);
}

function translate(locale: PushLocale, key: PushKey, vars: Record<string, string>) {
  const template = PUSH_TEXT[locale][key] || PUSH_TEXT.en[key];
  return template.replace(/\{(\w+)\}/g, (_, name: string) => vars[name] ?? "");
}

type Rendered = { title: string; body: string };
type Notice = {
  recipientId: string;
  // The app route the tap opens.
  path: string;
  render: (locale: PushLocale) => Rendered;
};

type ExpoTicket = { status: "ok"; id: string } | { status: "error"; message?: string; details?: { error?: string } };
type ExpoReceipt = { status: "ok" } | { status: "error"; message?: string; details?: { error?: string } };

async function postExpo<T>(path: string, body: unknown): Promise<T | null> {
  const headers: Record<string, string> = { Accept: "application/json", "Content-Type": "application/json" };
  // Only needed once "enhanced push security" is turned on for the Expo project.
  if (process.env.EXPO_ACCESS_TOKEN) headers.Authorization = `Bearer ${process.env.EXPO_ACCESS_TOKEN}`;
  try {
    const res = await fetch(`${expoApiUrl()}${path}`, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(EXPO_TIMEOUT_MS),
    });
    if (!res.ok) {
      console.error("Expo push request failed:", { path, status: res.status });
      return null;
    }
    const json = (await res.json()) as { data?: T };
    return json.data ?? null;
  } catch (error) {
    logRouteError("Expo push request error:", error);
    return null;
  }
}

async function deliver(notices: Notice[], actorId: string) {
  const recipientIds = [...new Set(notices.map((notice) => notice.recipientId))].filter((id) => id !== actorId);
  if (recipientIds.length === 0) return;

  // Only installs whose session is still alive: an expired, unpruned session no longer counts as signed in.
  const devices = await prisma.deviceToken.findMany({
    where: { userId: { in: recipientIds }, mobileSession: { expiresAt: { gt: new Date() } } },
    select: { id: true, token: true, locale: true, userId: true },
  });
  if (devices.length === 0) return;

  const noticeFor = new Map(notices.map((notice) => [notice.recipientId, notice]));
  const messages = devices.flatMap((device) => {
    const notice = noticeFor.get(device.userId);
    if (!notice) return [];
    const { title, body } = notice.render(isPushLocale(device.locale) ? device.locale : "en");
    return [
      {
        device,
        message: {
          to: device.token,
          title,
          body,
          data: { path: notice.path },
          channelId: ANDROID_CHANNEL_ID,
          sound: "default",
          priority: "high",
          ttl: PUSH_TTL_SECONDS,
        },
      },
    ];
  });

  const unregistered: string[] = [];
  const tickets: { id: string; deviceTokenId: string }[] = [];
  for (let start = 0; start < messages.length; start += SEND_BATCH) {
    const batch = messages.slice(start, start + SEND_BATCH);
    const result = await postExpo<ExpoTicket[]>("/push/send", batch.map((entry) => entry.message));
    if (!Array.isArray(result)) continue;
    result.forEach((ticket, index) => {
      const entry = batch[index];
      if (!entry || !ticket) return;
      if (ticket.status === "ok" && typeof ticket.id === "string") {
        tickets.push({ id: ticket.id, deviceTokenId: entry.device.id });
      } else if (ticket.status === "error" && ticket.details?.error === "DeviceNotRegistered") {
        unregistered.push(entry.device.id);
      } else if (ticket.status === "error") {
        console.error("Expo push ticket error:", { error: ticket.details?.error ?? "unknown" });
      }
    });
  }

  if (unregistered.length > 0) await prisma.deviceToken.deleteMany({ where: { id: { in: unregistered } } });
  if (tickets.length > 0) {
    await prisma.pushTicket.createMany({ data: tickets, skipDuplicates: true });
    await processDueReceipts();
  }
}

// Receipts arrive about 15 minutes after a send and are kept for a day. There is no scheduler, so a send
// also checks the receipts that are due, at most once a minute across all instances (the key just expires).
// A ticket that misses one check is picked up by a later send. With Redis down, nobody checks.
async function processDueReceipts() {
  const due = await redisFailOpen(
    async (redis) =>
      (await redis.set(RECEIPT_CHECK_KEY, "1", {
        condition: "NX",
        expiration: { type: "EX", value: receiptCheckIntervalS() },
      })) === "OK",
    false
  );
  if (due) await checkReceipts();
}

async function checkReceipts() {
  const now = Date.now();
  await prisma.pushTicket.deleteMany({ where: { createdAt: { lt: new Date(now - RECEIPT_GIVE_UP_MS) } } });
  const due = await prisma.pushTicket.findMany({
    where: { createdAt: { lte: new Date(now - receiptDelayMs()) } },
    orderBy: { createdAt: "asc" },
    take: RECEIPT_BATCH,
    select: { id: true, deviceTokenId: true },
  });
  if (due.length === 0) return;

  const receipts = await postExpo<Record<string, ExpoReceipt>>("/push/getReceipts", { ids: due.map((ticket) => ticket.id) });
  if (!receipts || typeof receipts !== "object") return;

  const unregistered = new Set<string>();
  const answered: string[] = [];
  for (const ticket of due) {
    const receipt = receipts[ticket.id];
    // Not ready yet: keep it until a later send, or until it ages out.
    if (!receipt) continue;
    answered.push(ticket.id);
    if (receipt.status === "error" && receipt.details?.error === "DeviceNotRegistered") {
      unregistered.add(ticket.deviceTokenId);
    } else if (receipt.status === "error") {
      console.error("Expo push receipt error:", { error: receipt.details?.error ?? "unknown" });
    }
  }

  if (unregistered.size > 0) await prisma.deviceToken.deleteMany({ where: { id: { in: [...unregistered] } } });
  if (answered.length > 0) await prisma.pushTicket.deleteMany({ where: { id: { in: answered } } });
}

// Pushes never block or fail the request: the work runs after the response, and every error is logged and dropped.
function schedule(work: () => Promise<void>) {
  const run = () =>
    work().catch((error) => logRouteError("Push notification error:", error));
  try {
    after(run);
  } catch {
    // Outside a request scope there is nothing to register with; a long-lived process still runs it.
    void run();
  }
}

async function loadNames(ids: string[]) {
  const users = await prisma.user.findMany({ where: { id: { in: [...new Set(ids)] } }, select: { id: true, name: true } });
  const names = new Map(users.map((user) => [user.id, displayName(user)]));
  return (id: string) => names.get(id) ?? displayName({ name: null });
}

async function loadGroupName(groupId: string | null) {
  if (!groupId) return null;
  const group = await prisma.group.findUnique({ where: { id: groupId }, select: { name: true } });
  return group?.name ?? null;
}

function groupTitle(groupName: string | null) {
  return (locale: PushLocale) => groupName ?? translate(locale, "individualPayments", {});
}

function groupPath(groupId: string | null) {
  return `/group/${groupId ?? SOLO_GROUP_ROUTE_ID}`;
}

export type ExpenseSnapshot = {
  groupId: string | null;
  description: string;
  amount: number;
  // The payer and everyone in the split; for an edit, before and after.
  involvedIds: string[];
};

async function deliverExpense(action: "added" | "edited" | "deleted", actorId: string, expense: ExpenseSnapshot) {
  const key: PushKey = action === "added" ? "expenseAdded" : action === "edited" ? "expenseEdited" : "expenseDeleted";
  const [nameOf, groupName] = await Promise.all([loadNames([actorId]), loadGroupName(expense.groupId)]);
  const title = groupTitle(groupName);
  const vars = { actor: nameOf(actorId), description: expense.description, amount: formatCurrency(expense.amount) };
  await deliver(
    [...new Set(expense.involvedIds)].map((recipientId) => ({
      recipientId,
      path: groupPath(expense.groupId),
      render: (locale) => ({ title: title(locale), body: translate(locale, key, vars) }),
    })),
    actorId
  );
}

export function pushExpenseChange(action: "added" | "edited" | "deleted", actorId: string, expense: ExpenseSnapshot) {
  schedule(() => deliverExpense(action, actorId, expense));
}

// Reads the saved row, so callers that only hold its id (the bots, the create routes) can push too.
export function pushExpenseSaved(action: "added" | "edited", actorId: string, expenseId: string, previousInvolvedIds: string[] = []) {
  schedule(async () => {
    const expense = await prisma.expense.findUnique({
      where: { id: expenseId },
      select: { groupId: true, description: true, amount: true, paidById: true, splits: { select: { userId: true } } },
    });
    if (!expense) return;
    await deliverExpense(action, actorId, {
      groupId: expense.groupId,
      description: expense.description,
      amount: expense.amount,
      involvedIds: [expense.paidById, ...expense.splits.map((split) => split.userId), ...previousInvolvedIds],
    });
  });
}

export type SettlementSnapshot = { groupId: string | null; payerId: string; receiverId: string; amount: number };

export function pushSettlementChange(action: "added" | "undone", actorId: string, settlement: SettlementSnapshot) {
  schedule(async () => {
    const { payerId, receiverId } = settlement;
    const [nameOf, groupName] = await Promise.all([
      loadNames([actorId, payerId, receiverId]),
      loadGroupName(settlement.groupId),
    ]);
    const title = groupTitle(groupName);
    const amount = formatCurrency(settlement.amount);
    const path = groupPath(settlement.groupId);
    const actor = nameOf(actorId);

    const toReceiver = (locale: PushLocale) =>
      action === "added"
        ? translate(locale, "paymentToYou", { payer: nameOf(payerId), amount })
        : translate(locale, "paymentUndoneToYou", { actor, amount });
    const toPayer = (locale: PushLocale) => {
      if (action === "undone") return translate(locale, "paymentUndoneFromYou", { actor, amount });
      return actorId === receiverId
        ? translate(locale, "paymentConfirmed", { actor, amount })
        : translate(locale, "paymentRecordedForYou", { actor, receiver: nameOf(receiverId), amount });
    };

    await deliver(
      [
        { recipientId: receiverId, path, render: (locale) => ({ title: title(locale), body: toReceiver(locale) }) },
        { recipientId: payerId, path, render: (locale) => ({ title: title(locale), body: toPayer(locale) }) },
      ],
      actorId
    );
  });
}

export function pushMembersAdded(actorId: string, groupId: string, userIds: string[]) {
  schedule(async () => {
    const [nameOf, groupName] = await Promise.all([loadNames([actorId]), loadGroupName(groupId)]);
    if (!groupName) return;
    const vars = { actor: nameOf(actorId), group: groupName };
    await deliver(
      userIds.map((recipientId) => ({
        recipientId,
        path: groupPath(groupId),
        render: (locale) => ({ title: groupName, body: translate(locale, "addedToGroup", vars) }),
      })),
      actorId
    );
  });
}

export function pushMemberRemoved(actorId: string, groupId: string, userId: string) {
  schedule(async () => {
    const [nameOf, groupName] = await Promise.all([loadNames([actorId]), loadGroupName(groupId)]);
    if (!groupName) return;
    const vars = { actor: nameOf(actorId), group: groupName };
    await deliver(
      [{ recipientId: userId, path: "/groups", render: (locale) => ({ title: groupName, body: translate(locale, "removedFromGroup", vars) }) }],
      actorId
    );
  });
}

// The group row is gone by now, so its name comes from the caller.
export function pushGroupDeleted(actorId: string, groupName: string, userIds: string[]) {
  schedule(async () => {
    const nameOf = await loadNames([actorId]);
    const vars = { actor: nameOf(actorId), group: groupName };
    await deliver(
      userIds.map((recipientId) => ({
        recipientId,
        path: "/groups",
        render: (locale) => ({ title: groupName, body: translate(locale, "groupDeleted", vars) }),
      })),
      actorId
    );
  });
}
