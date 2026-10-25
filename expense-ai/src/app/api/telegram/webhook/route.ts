import { NextRequest, NextResponse } from "next/server";
import crypto from "crypto";
import {
  sendMessage,
  editMessageText,
  answerCallbackQuery,
  createTelegramLinkToken,
  escapeHtml,
} from "@/lib/telegram-bot";
import {
  BOT_DATE_NOTE,
  botAmount,
  botShortDate,
  isBotTextTooLong,
  parseExpensesFromText,
  toBotSaveFields,
  truncateText,
  type ParsedExpense,
} from "@/lib/telegram-expense-parser";
import { withRedis, type AppRedisClient } from "@/lib/redis";
import prisma from "@/lib/prisma";
import { personalTransactionService } from "@/lib/personal-transaction-service";
import { invalidatePersonalCaches } from "@/lib/cache-invalidation";
import { consumeAiParseQuota, isRateLimited } from "@/lib/rate-limit";
import { equalSplits, LIMITS } from "@/lib/validation";
import {
  EXPENSE_CATEGORIES,
  getExpenseCategoryLabel,
  inferExpenseCategory,
} from "@/lib/expense-categories";
import { INCOME_CATEGORIES, getIncomeCategoryLabel } from "@/lib/income-categories";
import {
  groupExpenseService,
  notifyGroupExpenseCreated,
  SPLIT_USER_NOT_MEMBER,
} from "@/lib/group-expense-service";
import { RequestError, logRouteError } from "@/lib/http";
import { displayName } from "@/lib/users";

// A group bill is always a shared expense; the parser may have tagged the text
// as income, so coerce direction (and category) back to expense here.
function toGroupExpense(e: ParsedExpense): ParsedExpense {
  const category = EXPENSE_CATEGORIES.some((c) => c.value === e.category)
    ? e.category
    : inferExpenseCategory(e.description);
  return { ...e, type: "EXPENSE", category };
}

function categoryLabelFor(e: Pick<ParsedExpense, "type" | "category">): string {
  return e.type === "INCOME"
    ? getIncomeCategoryLabel(e.category)
    : getExpenseCategoryLabel(e.category);
}

function typeTag(type: ParsedExpense["type"]): string {
  return type === "INCOME" ? "💰 Income" : "💸 Expense";
}

// Every message is sent with parse_mode HTML, where a bare '<' or '&' in user, AI or DB text
// makes Telegram reject the whole message. Inline-button labels are plain text and stay raw.
function esc(value: unknown): string {
  return escapeHtml(String(value));
}

// Derived from bot token — must match what setup/route.ts sends to Telegram
const WEBHOOK_SECRET = crypto
  .createHash("sha256")
  .update(process.env.TELEGRAM_BOT_TOKEN ?? "")
  .digest("hex")
  .slice(0, 32);

// ── Telegram update types ──────────────────────────────────────────────────

interface TelegramUser {
  id: number;
  first_name?: string;
  username?: string;
}

interface TelegramMessage {
  message_id: number;
  from?: TelegramUser;
  chat: { id: number };
  text?: string;
}

interface TelegramCallbackQuery {
  id: string;
  from: TelegramUser;
  message: TelegramMessage;
  data: string;
}

interface TelegramUpdate {
  update_id: number;
  message?: TelegramMessage;
  callback_query?: TelegramCallbackQuery;
}

// ── Redis key helpers ──────────────────────────────────────────────────────

const PENDING_KEY = (chatId: number) => `tg:pending:${chatId}`;
const AWAITING_KEY = (chatId: number) => `tg:awaiting:${chatId}`;
const PENDING_TTL = 300; // 5 min
const AWAITING_TTL = 120; // 2 min

// Group expense flow keys
const GEXPENSE_KEY = (chatId: number) => `tg:gexp:${chatId}`;
const GAWAITING_KEY = (chatId: number) => `tg:gawait:${chatId}`;
const GPENDING_KEY = (chatId: number) => `tg:gpend:${chatId}`;
const GSEL_KEY = (chatId: number) => `tg:gsel:${chatId}`;
const GEXPENSE_TTL = 300; // 5 min

const CHAT_LIMIT_PER_MINUTE = 20;
const UPDATE_DEDUPE_TTL = 86400;
// Long enough for a cold TLS round trip to the cloud Redis, short enough that the webhook
// always answers well inside Telegram's 60 s even after several sequential steps.
const BOT_REDIS_TIMEOUT_MS = 2000;
const TRY_AGAIN = "⚠️ Something went wrong. Please try again in a moment.";
const TOO_LONG = "✂️ That message is too long. Please keep it under 1000 characters.";

function botRedis<T>(op: (redis: AppRedisClient) => Promise<T>): Promise<T> {
  return withRedis(op, { timeoutMs: BOT_REDIS_TIMEOUT_MS });
}

// The bot's conversation state lives in Redis, so these fail closed: a RedisUnavailableError
// reaches the update handler, which replies "try again" instead of acting on missing state.
const kv = {
  get: (key: string) => botRedis((redis) => redis.get(key)),
  setEx: (key: string, ttl: number, value: string) => botRedis((redis) => redis.setEx(key, ttl, value)),
  del: (...keys: string[]) => botRedis((redis) => redis.del(keys)),
};

type ClaimedDraft = { raw: string; ttl: number };

// GET + DEL in one MULTI, so of two taps (or a redelivered update) exactly one gets the draft.
async function claimDraft(key: string): Promise<ClaimedDraft | null> {
  const [ttl, raw] = await botRedis((redis) => redis.multi().ttl(key).get(key).del(key).exec());
  return typeof raw === "string" ? { raw, ttl: Number(ttl) } : null;
}

// Puts a claimed draft back with its remaining TTL after a failed save, so the user can retry.
// NX: a newer draft written meanwhile wins. Best effort: the reply already says what failed.
async function restoreDraft(key: string, draft: ClaimedDraft, defaultTtl: number): Promise<void> {
  const ttl = draft.ttl > 0 ? draft.ttl : defaultTtl;
  try {
    await botRedis((redis) =>
      redis.set(key, draft.raw, { expiration: { type: "EX", value: ttl }, condition: "NX" })
    );
  } catch (error) {
    logRouteError("Telegram draft restore error", error);
  }
}

// A prompt left armed after its draft was saved (e.g. Save tapped on an older card mid-edit)
// would take over the user's next message. Best effort: the save already happened.
async function clearPrompt(key: string): Promise<void> {
  try {
    await kv.del(key);
  } catch (error) {
    logRouteError("Telegram prompt clear error", error);
  }
}

function parseJson(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function parseGroupDraft(raw: string): GroupExpensePending | null {
  const value = parseJson(raw);
  if (value === null || typeof value !== "object") return null;
  const draft = value as Record<string, unknown>;
  if (typeof draft.groupId !== "string" || draft.expense === null || typeof draft.expense !== "object") return null;
  const selected = Array.isArray(draft.selectedMemberIds)
    ? draft.selectedMemberIds.filter((id): id is string => typeof id === "string")
    : undefined;
  return {
    expense: draft.expense as ParsedExpense,
    groupId: draft.groupId,
    groupName: typeof draft.groupName === "string" ? draft.groupName : "",
    memberCount: typeof draft.memberCount === "number" ? draft.memberCount : 0,
    selectedMemberIds: selected,
  };
}

// Before any AI call: the length cap costs nothing, then the per-user budget shared with web and
// mobile. Returns the reply to send instead of parsing, or null to go ahead.
async function aiParseRefusal(userId: string, text: string): Promise<string | null> {
  if (isBotTextTooLong(text)) return TOO_LONG;
  const rejection = await consumeAiParseQuota(userId);
  return rejection ? `⏳ ${esc(rejection.message)}` : null;
}

interface GroupMember {
  id: string;
  name: string;
}

interface GroupExpensePending {
  expense: ParsedExpense;
  groupId: string;
  groupName: string;
  memberCount: number;
  selectedMemberIds?: string[]; // undefined = all members equal split
}

interface MemberSelectionState {
  members: GroupMember[];
  selected: string[];
}

interface AwaitingState {
  index: number;
  field: "a" | "n"; // amount or note
  messageId: number;
}

// ── UI builders ───────────────────────────────────────────────────────────

function buildConfirmCard(expenses: ParsedExpense[]): {
  text: string;
  replyMarkup: object;
} {
  let text: string;

  if (expenses.length === 1) {
    const e = expenses[0];
    text = [
      `📝 <b>New ${e.type === "INCOME" ? "Income" : "Expense"}</b>`,
      "",
      `Type     : ${typeTag(e.type)}`,
      `Amount   : ₹${esc(e.amount)}`,
      `Category : ${esc(categoryLabelFor(e))}`,
      `Note     : ${esc(e.description)}`,
      `Date     : ${esc(e.transactionDate)}`,
    ].join("\n");
  } else {
    const lines = expenses
      .map(
        (e, i) =>
          `${i + 1}. ${e.type === "INCOME" ? "💰" : "💸"} ₹${esc(e.amount)} · ${esc(categoryLabelFor(e))} · ${esc(e.description)}`
      )
      .join("\n");
    text = `📝 <b>${expenses.length} Entries Found</b>\n\n${lines}`;
  }
  if (expenses.some((e) => e.dateReplaced)) text += `\n\n${BOT_DATE_NOTE}`;

  return {
    text,
    replyMarkup: {
      inline_keyboard: [
        [
          { text: "✅ Save All", callback_data: "save" },
          { text: "✏️ Edit", callback_data: "edit" },
          { text: "❌ Cancel", callback_data: "cancel" },
        ],
      ],
    },
  };
}

// ── DB helpers ────────────────────────────────────────────────────────────

async function getUserByChat(chatId: number) {
  return prisma.user.findUnique({
    where: { telegramChatId: String(chatId) },
    select: { id: true, name: true },
  });
}

// ── Command handlers ──────────────────────────────────────────────────────

async function handleStart(chatId: number, from: TelegramUser | undefined): Promise<void> {
  const user = await getUserByChat(chatId);

  if (user) {
    await sendMessage(
      chatId,
      `👋 Welcome back, <b>${escapeHtml(user.name ?? from?.first_name ?? "there")}</b>!\n\nYour account is linked and ready. Just send me an expense to get started.\n\n<b>Personal expense:</b>\n<code>lunch 200</code>\n<code>coffee 80, metro 30, groceries 500</code>\n\n<b>Group expense:</b>\n<code>/group dinner 500</code>\n\nType /help to see everything I can do.`
    );
    return;
  }

  // The name and username let the web confirmation page show which chat is being linked.
  const token = await createTelegramLinkToken({
    chatId: String(chatId),
    firstName: from?.first_name ?? null,
    username: from?.username ?? null,
  });

  const appUrl =
    process.env.NEXT_PUBLIC_APP_URL ?? "https://splitkaro.tristech.in";

  await sendMessage(
    chatId,
    `👋 Welcome to <b>SplitKaro</b>!\n\nAdd personal expenses and split group bills — without opening the app.\n\nTo get started, link your SplitKaro account by tapping the button below.\n\n⏱ The link expires in <b>15 minutes</b>.`,
    {
      inline_keyboard: [
        [{ text: "🔗 Link My Account", url: `${appUrl}/link-telegram?token=${token}` }],
      ],
    }
  );
}

async function handleHelp(chatId: number): Promise<void> {
  await sendMessage(
    chatId,
    [
      "📖 <b>SplitKaro Bot — What I can do</b>",
      "",
      "━━━━━━━━━━━━━━━━━━",
      "💸 <b>Personal Expenses</b>",
      "Just send your expense naturally — no commands needed:",
      "• <code>lunch 200</code>",
      "• <code>paid 500 for groceries</code>",
      "• <code>coffee 80, metro 30, groceries 500</code>",
      "",
      "I'll parse it with AI, show a confirmation card, and save it to your account when you confirm.",
      "",
      "━━━━━━━━━━━━━━━━━━",
      "👥 <b>Group Expenses</b>",
      "• <code>/group dinner 500</code> — add an expense to a group",
      "• Select which group from your list",
      "• Choose who to split with (or keep all members)",
      "• Confirm and save — done!",
      "",
      "━━━━━━━━━━━━━━━━━━",
      "📋 <b>Commands</b>",
      "/start — link your SplitKaro account",
      "/recent — view your last 5 personal expenses",
      "/group [expense] — add a group expense",
      "/cancel — cancel whatever is in progress",
      "/unlink — disconnect this Telegram account",
      "/help — show this message",
      "",
      "━━━━━━━━━━━━━━━━━━",
      "💡 <b>Tips</b>",
      "• Add multiple expenses in one message",
      "• Edit amount, category, or note before saving",
      "• Changes reflect instantly in your SplitKaro app",
    ].join("\n")
  );
}

async function handleRecent(chatId: number, userId: string): Promise<void> {
  const transactions = await prisma.personalTransaction.findMany({
    where: { ownerId: userId },
    orderBy: { transactionDate: "desc" },
    take: 5,
    select: {
      description: true,
      amount: true,
      category: true,
      type: true,
      transactionDate: true,
    },
  });

  if (transactions.length === 0) {
    await sendMessage(
      chatId,
      "Nothing yet. Send me an expense or income to get started!"
    );
    return;
  }

  const lines = transactions.map((t, i) => {
    const date = botShortDate(new Date(t.transactionDate));
    const sign = t.type === "INCOME" ? "+" : "−";
    return `${i + 1}. ${sign}₹${esc(t.amount)} · ${esc(categoryLabelFor(t))} · ${esc(t.description)} <i>(${esc(date)})</i>`;
  });

  await sendMessage(chatId, `📋 <b>Recent Transactions</b>\n\n${lines.join("\n")}`);
}

async function clearAllDrafts(chatId: number): Promise<void> {
  await Promise.all([
    kv.del(PENDING_KEY(chatId)),
    kv.del(AWAITING_KEY(chatId)),
    kv.del(GEXPENSE_KEY(chatId)),
    kv.del(GPENDING_KEY(chatId)),
    kv.del(GAWAITING_KEY(chatId)),
    kv.del(GSEL_KEY(chatId)),
  ]);
}

async function handleUnlink(chatId: number, userId: string): Promise<void> {
  await prisma.user.update({
    where: { id: userId },
    data: { telegramChatId: null },
  });

  await clearAllDrafts(chatId);

  await sendMessage(
    chatId,
    "✅ Your Telegram has been unlinked from SplitKaro.\n\nUse /start to link again."
  );
}

// ── Expense flow ──────────────────────────────────────────────────────────

async function handleTextExpense(chatId: number, userId: string, text: string): Promise<void> {
  const refusal = await aiParseRefusal(userId, text);
  if (refusal) {
    await sendMessage(chatId, refusal);
    return;
  }

  let expenses: ParsedExpense[];
  try {
    expenses = await parseExpensesFromText(text);
  } catch {
    await sendMessage(chatId, "⚠️ AI parsing failed. Please try again in a moment.");
    return;
  }

  if (expenses.length === 0) {
    await sendMessage(
      chatId,
      "❓ I couldn't detect any expenses in your message.\n\nTry something like:\n• <code>lunch 200</code>\n• <code>paid 500 for groceries</code>"
    );
    return;
  }

  await kv.setEx(PENDING_KEY(chatId), PENDING_TTL, JSON.stringify(expenses));

  const { text: cardText, replyMarkup } = buildConfirmCard(expenses);
  await sendMessage(chatId, cardText, replyMarkup);
}

// ── Callback handlers ─────────────────────────────────────────────────────

async function handleSave(
  chatId: number,
  messageId: number,
  cbqId: string,
  userId: string
): Promise<void> {
  const draft = await claimDraft(PENDING_KEY(chatId));
  await clearPrompt(AWAITING_KEY(chatId));

  if (!draft) {
    await answerCallbackQuery(cbqId, "Already saved or expired. Resend your expenses.");
    return;
  }

  const parsed = parseJson(draft.raw);
  if (!Array.isArray(parsed) || parsed.length === 0) {
    await answerCallbackQuery(cbqId, "Session expired. Resend your expenses.");
    return;
  }

  const saves = parsed.map(toBotSaveFields);
  const entries = saves.map((s) => s.fields);
  try {
    // Validates every entry first, then writes all of them in one transaction (or none).
    await personalTransactionService.createMany(userId, entries);
  } catch (error) {
    await restoreDraft(PENDING_KEY(chatId), draft, PENDING_TTL);
    if (error instanceof RequestError) {
      await answerCallbackQuery(cbqId);
      await sendMessage(chatId, `⚠️ ${escapeHtml(error.message)}\n\nTap Edit to fix it, or Save to try again.`);
      return;
    }
    throw error;
  }

  await invalidatePersonalCaches(userId);

  const first = entries[0];
  const firstType: ParsedExpense["type"] = first.type === "INCOME" ? "INCOME" : "EXPENSE";
  const savedText =
    entries.length === 1
      ? `✅ Saved ${typeTag(firstType)}: ₹${esc(first.amount)} · ${esc(categoryLabelFor({ type: firstType, category: String(first.category ?? "") }))} · ${esc(first.description)}`
      : `✅ Saved ${entries.length} entries`;
  const dateNote = saves.some((s) => s.dateReplaced) ? `\n\n${BOT_DATE_NOTE}` : "";

  await editMessageText(chatId, messageId, savedText + dateNote);
  await answerCallbackQuery(cbqId);
}

async function handleCancel(
  chatId: number,
  messageId: number,
  cbqId: string
): Promise<void> {
  await Promise.all([
    kv.del(PENDING_KEY(chatId)),
    kv.del(AWAITING_KEY(chatId)),
  ]);
  await editMessageText(chatId, messageId, "❌ Cancelled.");
  await answerCallbackQuery(cbqId);
}

async function handleEdit(
  chatId: number,
  messageId: number,
  cbqId: string
): Promise<void> {
  const raw = await kv.get(PENDING_KEY(chatId));

  if (!raw) {
    await answerCallbackQuery(cbqId, "Session expired. Resend your expenses.");
    return;
  }

  const expenses = JSON.parse(raw) as ParsedExpense[];

  if (expenses.length === 1) {
    const e = expenses[0];
    await editMessageText(
      chatId,
      messageId,
      `✏️ <b>Edit Entry</b>\n\n${typeTag(e.type)} · ₹${esc(e.amount)} · ${esc(categoryLabelFor(e))} · ${esc(e.description)}\n\nWhat would you like to change?`,
      {
        inline_keyboard: [
          [
            { text: "💰 Amount", callback_data: "ef:0:a" },
            { text: "🏷️ Category", callback_data: "ef:0:c" },
          ],
          [
            { text: "📝 Note", callback_data: "ef:0:n" },
            {
              text: e.type === "INCOME" ? "🔁 Make Expense" : "🔁 Make Income",
              callback_data: "ett:0",
            },
          ],
          [{ text: "← Back", callback_data: "back" }],
        ],
      }
    );
  } else {
    const buttons = expenses.map((e, i) => [
      {
        text: `${i + 1}. ₹${e.amount} · ${e.description}`,
        callback_data: `ei:${i}`,
      },
    ]);
    buttons.push([{ text: "← Back", callback_data: "back" }]);

    await editMessageText(chatId, messageId, "✏️ Which expense to edit?", {
      inline_keyboard: buttons,
    });
  }

  await answerCallbackQuery(cbqId);
}

async function handleBack(
  chatId: number,
  messageId: number,
  cbqId: string
): Promise<void> {
  const raw = await kv.get(PENDING_KEY(chatId));
  await kv.del(AWAITING_KEY(chatId));

  if (!raw) {
    await answerCallbackQuery(cbqId, "Session expired. Resend your expenses.");
    return;
  }

  const expenses = JSON.parse(raw) as ParsedExpense[];
  const { text, replyMarkup } = buildConfirmCard(expenses);
  await editMessageText(chatId, messageId, text, replyMarkup);
  await answerCallbackQuery(cbqId);
}

async function handleEditExpenseSelect(
  chatId: number,
  messageId: number,
  cbqId: string,
  index: number
): Promise<void> {
  const raw = await kv.get(PENDING_KEY(chatId));

  if (!raw) {
    await answerCallbackQuery(cbqId, "Session expired. Resend your expenses.");
    return;
  }

  const expenses = JSON.parse(raw) as ParsedExpense[];
  const e = expenses[index];

  if (!e) {
    await answerCallbackQuery(cbqId, "Invalid selection.");
    return;
  }

  await editMessageText(
    chatId,
    messageId,
    `✏️ <b>Edit Entry ${index + 1}</b>\n\n${typeTag(e.type)} · ₹${esc(e.amount)} · ${esc(categoryLabelFor(e))} · ${esc(e.description)}\n\nWhat would you like to change?`,
    {
      inline_keyboard: [
        [
          { text: "💰 Amount", callback_data: `ef:${index}:a` },
          { text: "🏷️ Category", callback_data: `ef:${index}:c` },
        ],
        [
          { text: "📝 Note", callback_data: `ef:${index}:n` },
          {
            text: e.type === "INCOME" ? "🔁 Make Expense" : "🔁 Make Income",
            callback_data: `ett:${index}`,
          },
        ],
        [{ text: "← Back", callback_data: "edit" }],
      ],
    }
  );

  await answerCallbackQuery(cbqId);
}

async function handleEditField(
  chatId: number,
  messageId: number,
  cbqId: string,
  index: number,
  field: string
): Promise<void> {
  const raw = await kv.get(PENDING_KEY(chatId));

  if (!raw) {
    await answerCallbackQuery(cbqId, "Session expired. Resend your expenses.");
    return;
  }

  if (field === "c") {
    // Show category picker for the item's direction (income vs expense)
    const pendingExpenses = JSON.parse(raw) as ParsedExpense[];
    const categories =
      pendingExpenses[index]?.type === "INCOME" ? INCOME_CATEGORIES : EXPENSE_CATEGORIES;
    const catRows: { text: string; callback_data: string }[][] = [];
    for (let i = 0; i < categories.length; i += 2) {
      catRows.push(
        categories.slice(i, i + 2).map((cat) => ({
          text: cat.label,
          callback_data: `ec:${index}:${cat.value}`,
        }))
      );
    }
    catRows.push([{ text: "← Back", callback_data: `ei:${index}` }]);

    await editMessageText(chatId, messageId, "🏷️ Select a category:", {
      inline_keyboard: catRows,
    });
  } else {
    // Awaiting text input for amount ("a") or note ("n")
    const expenses = JSON.parse(raw) as ParsedExpense[];
    const e = expenses[index];
    const fieldLabel = field === "a" ? "amount (e.g. 250)" : "note/description";

    await kv.setEx(
      AWAITING_KEY(chatId),
      AWAITING_TTL,
      JSON.stringify({ index, field: field as "a" | "n", messageId } satisfies AwaitingState)
    );

    await editMessageText(
      chatId,
      messageId,
      `✏️ Send the new ${fieldLabel} for:\n<i>${esc(e.description)} · ₹${esc(e.amount)}</i>\n\nOr /cancel to go back.`
    );
  }

  await answerCallbackQuery(cbqId);
}

async function handleEditCategory(
  chatId: number,
  messageId: number,
  cbqId: string,
  index: number,
  category: string
): Promise<void> {
  const raw = await kv.get(PENDING_KEY(chatId));

  if (!raw) {
    await answerCallbackQuery(cbqId, "Session expired. Resend your expenses.");
    return;
  }

  const expenses = JSON.parse(raw) as ParsedExpense[];

  if (!expenses[index]) {
    await answerCallbackQuery(cbqId, "Invalid selection.");
    return;
  }

  expenses[index].category = category;
  await kv.setEx(PENDING_KEY(chatId), PENDING_TTL, JSON.stringify(expenses));

  const { text, replyMarkup } = buildConfirmCard(expenses);
  await editMessageText(chatId, messageId, text, replyMarkup);
  await answerCallbackQuery(cbqId, "Category updated!");
}

async function handleToggleType(
  chatId: number,
  messageId: number,
  cbqId: string,
  index: number
): Promise<void> {
  const raw = await kv.get(PENDING_KEY(chatId));

  if (!raw) {
    await answerCallbackQuery(cbqId, "Session expired. Resend your entries.");
    return;
  }

  const expenses = JSON.parse(raw) as ParsedExpense[];

  if (!expenses[index]) {
    await answerCallbackQuery(cbqId, "Invalid selection.");
    return;
  }

  const next: ParsedExpense["type"] = expenses[index].type === "INCOME" ? "EXPENSE" : "INCOME";
  const validCategories = next === "INCOME" ? INCOME_CATEGORIES : EXPENSE_CATEGORIES;
  // Reset the category if it doesn't belong to the new direction.
  const category = validCategories.some((c) => c.value === expenses[index].category)
    ? expenses[index].category
    : next === "INCOME"
    ? "OTHER_INCOME"
    : "OTHER";

  expenses[index] = { ...expenses[index], type: next, category };
  await kv.setEx(PENDING_KEY(chatId), PENDING_TTL, JSON.stringify(expenses));

  const { text, replyMarkup } = buildConfirmCard(expenses);
  await editMessageText(chatId, messageId, text, replyMarkup);
  await answerCallbackQuery(cbqId, `Marked as ${next === "INCOME" ? "income" : "expense"}.`);
}

async function handleAwaitingInput(
  chatId: number,
  text: string,
  state: AwaitingState
): Promise<void> {
  const raw = await kv.get(PENDING_KEY(chatId));

  if (!raw) {
    await sendMessage(chatId, "Session expired. Please resend your expenses.");
    await kv.del(AWAITING_KEY(chatId));
    return;
  }

  const expenses = JSON.parse(raw) as ParsedExpense[];
  const { index, field, messageId } = state;

  if (!expenses[index]) {
    await kv.del(AWAITING_KEY(chatId));
    await sendMessage(chatId, "Session expired. Please resend your expenses.");
    return;
  }

  if (field === "a") {
    const amount = botAmount(parseFloat(text.replace(/[^\d.]/g, "")));
    if (!Number.isFinite(amount) || amount <= 0 || amount > LIMITS.MONEY_MAX) {
      await sendMessage(
        chatId,
        "❌ Invalid amount. Send a valid number (e.g. 250):"
      );
      return;
    }
    expenses[index].amount = amount;
  } else {
    if (!text.trim()) {
      await sendMessage(chatId, "❌ Note can't be empty. Send a description:");
      return;
    }
    expenses[index].description = truncateText(text.trim(), LIMITS.DESCRIPTION_MAX);
  }

  await kv.setEx(PENDING_KEY(chatId), PENDING_TTL, JSON.stringify(expenses));
  await kv.del(AWAITING_KEY(chatId));

  const { text: cardText, replyMarkup } = buildConfirmCard(expenses);

  // Try editing the original message; fall back to a new message if it's gone
  if (!(await editMessageText(chatId, messageId, cardText, replyMarkup))) {
    await sendMessage(chatId, cardText, replyMarkup);
  }
}

// ── Group expense helpers & handlers ─────────────────────────────────────

function buildGroupConfirmCard(pending: GroupExpensePending): {
  text: string;
  replyMarkup: object;
} {
  const splitCount = pending.selectedMemberIds?.length ?? pending.memberCount;
  const perPerson = (pending.expense.amount / splitCount).toFixed(2);

  const text = [
    "📝 <b>Group Expense</b>",
    "",
    `Amount   : ₹${esc(pending.expense.amount)}`,
    `Note     : ${esc(pending.expense.description)}`,
    `Category : ${esc(getExpenseCategoryLabel(pending.expense.category))}`,
    `Group    : ${esc(pending.groupName)}`,
    `Paid by  : You`,
    `Split    : Equal (${splitCount} members) → ₹${esc(perPerson)} each`,
    ...(pending.expense.dateReplaced ? ["", BOT_DATE_NOTE] : []),
  ].join("\n");

  return {
    text,
    replyMarkup: {
      inline_keyboard: [
        [
          { text: "✅ Save", callback_data: "gsave" },
          { text: "👥 Change Split", callback_data: "gchsplit" },
          { text: "❌ Cancel", callback_data: "gcancel" },
        ],
      ],
    },
  };
}

function buildMemberButtons(
  members: GroupMember[],
  selected: string[]
): Array<Array<{ text: string; callback_data: string }>> {
  const selectedSet = new Set(selected);
  const rows: Array<Array<{ text: string; callback_data: string }>> = [];

  for (let i = 0; i < members.length; i += 2) {
    rows.push(
      members.slice(i, i + 2).map((m) => ({
        text: `${selectedSet.has(m.id) ? "✅" : "❌"} ${m.name}`,
        callback_data: `gm:${m.id}`,
      }))
    );
  }

  rows.push([
    { text: `✅ Done (${selected.length} selected)`, callback_data: "gmdone" },
  ]);

  return rows;
}

async function getUserGroups(userId: string) {
  return prisma.group.findMany({
    where: { members: { some: { userId } }, isArchived: false },
    select: { id: true, name: true },
    orderBy: { updatedAt: "desc" },
    take: 10,
  });
}

async function showGroupSelection(
  chatId: number,
  groups: Array<{ id: string; name: string }>
): Promise<void> {
  const buttons = groups.map((g) => [
    { text: g.name, callback_data: `gs:${g.id}` },
  ]);
  await sendMessage(chatId, "👥 Which group?", { inline_keyboard: buttons });
}

async function handleGroupCommand(
  chatId: number,
  userId: string,
  expenseText: string
): Promise<void> {
  const groups = await getUserGroups(userId);

  if (groups.length === 0) {
    await sendMessage(
      chatId,
      "You're not part of any group yet. Create or join a group in the SplitKaro app first."
    );
    return;
  }

  if (!expenseText.trim()) {
    await kv.setEx(GAWAITING_KEY(chatId), AWAITING_TTL, "1");
    await sendMessage(
      chatId,
      "What's the expense?\n\nSend it like: <code>dinner 500</code>"
    );
    return;
  }
  // Inline text answers the flow itself, so an earlier bare /group prompt must not capture the next message.
  await kv.del(GAWAITING_KEY(chatId));

  const refusal = await aiParseRefusal(userId, expenseText);
  if (refusal) {
    await sendMessage(chatId, refusal);
    return;
  }

  let expenses: ParsedExpense[];
  try {
    expenses = await parseExpensesFromText(expenseText);
  } catch {
    await sendMessage(chatId, "⚠️ AI parsing failed. Please try again in a moment.");
    return;
  }
  if (expenses.length === 0) {
    await sendMessage(
      chatId,
      "❓ Couldn't detect an expense. Try: <code>/group dinner 500</code>"
    );
    return;
  }

  // Group expenses are single — take the first parsed item (always an expense)
  const expense = toGroupExpense(expenses[0]);
  await kv.setEx(GEXPENSE_KEY(chatId), GEXPENSE_TTL, JSON.stringify(expense));
  await showGroupSelection(chatId, groups);
}

async function handleGroupSelect(
  chatId: number,
  messageId: number,
  cbqId: string,
  userId: string,
  groupId: string
): Promise<void> {
  const raw = await kv.get(GEXPENSE_KEY(chatId));

  if (!raw) {
    await answerCallbackQuery(cbqId, "Session expired. Use /group again.");
    return;
  }

  const expense = JSON.parse(raw) as ParsedExpense;

  const group = await prisma.group.findFirst({
    where: { id: groupId, members: { some: { userId } } },
    select: { id: true, name: true, _count: { select: { members: true } } },
  });

  if (!group) {
    await answerCallbackQuery(cbqId, "Group not found.");
    return;
  }

  const pending: GroupExpensePending = {
    expense,
    groupId: group.id,
    groupName: group.name,
    memberCount: group._count.members,
  };

  await kv.setEx(GPENDING_KEY(chatId), GEXPENSE_TTL, JSON.stringify(pending));
  await kv.del(GEXPENSE_KEY(chatId));

  const { text, replyMarkup } = buildGroupConfirmCard(pending);
  await editMessageText(chatId, messageId, text, replyMarkup);

  await answerCallbackQuery(cbqId);
}

async function handleGroupSave(
  chatId: number,
  messageId: number,
  cbqId: string,
  userId: string
): Promise<void> {
  const draft = await claimDraft(GPENDING_KEY(chatId));
  await clearPrompt(GSEL_KEY(chatId));

  if (!draft) {
    await answerCallbackQuery(cbqId, "Already saved or expired. Use /group again.");
    return;
  }

  const pending = parseGroupDraft(draft.raw);
  if (!pending) {
    await answerCallbackQuery(cbqId, "Session expired. Use /group again.");
    return;
  }

  const { fields, dateReplaced } = toBotSaveFields(pending.expense);
  let saved: { id: string; groupId: string | null };
  try {
    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { name: true },
    });
    if (!user) throw new RequestError("User not found", 404);

    // A subset gets exact paise splits here; "all members" is left to the service, which reads
    // the member list under its lock.
    const splits =
      pending.selectedMemberIds && pending.selectedMemberIds.length > 0 &&
      typeof fields.amount === "number" && fields.amount > 0
        ? equalSplits(fields.amount, pending.selectedMemberIds, { preferUserId: userId })
        : undefined;

    saved = await groupExpenseService.create({
      groupId: pending.groupId,
      requesterId: userId,
      actorName: user.name,
      amount: fields.amount,
      description: fields.description,
      category: fields.category,
      transactionDate: fields.transactionDate,
      paidById: userId,
      splits,
    });
  } catch (error) {
    await restoreDraft(GPENDING_KEY(chatId), draft, GEXPENSE_TTL);
    // e.g. the user or a selected member left the group after the draft was made.
    if (error instanceof RequestError) {
      await answerCallbackQuery(
        cbqId,
        error.message === SPLIT_USER_NOT_MEMBER
          ? "Someone in this split has left the group. Tap Change Split to update it."
          : error.message
      );
      return;
    }
    throw error;
  }

  await notifyGroupExpenseCreated(saved, userId);

  await editMessageText(
    chatId,
    messageId,
    `✅ Saved to <b>${esc(pending.groupName)}</b>: ₹${esc(fields.amount)} · ${esc(fields.description)}${dateReplaced ? `\n\n${BOT_DATE_NOTE}` : ""}`
  );
  await answerCallbackQuery(cbqId);
}

async function handleChangeSplit(
  chatId: number,
  messageId: number,
  cbqId: string,
  userId: string
): Promise<void> {
  const raw = await kv.get(GPENDING_KEY(chatId));

  if (!raw) {
    await answerCallbackQuery(cbqId, "Session expired. Use /group again.");
    return;
  }

  const pending = JSON.parse(raw) as GroupExpensePending;

  // The draft can outlive the user's membership; never list a group they have left.
  const membership = await prisma.groupMember.findUnique({
    where: { groupId_userId: { groupId: pending.groupId, userId } },
    select: { id: true },
  });

  if (!membership) {
    await Promise.all([kv.del(GPENDING_KEY(chatId)), kv.del(GSEL_KEY(chatId))]);
    await answerCallbackQuery(cbqId, "Group not found.");
    return;
  }

  const memberships = await prisma.groupMember.findMany({
    where: { groupId: pending.groupId },
    select: { user: { select: { id: true, name: true } } },
  });

  const members: GroupMember[] = memberships.map((m) => ({
    id: m.user.id,
    name: displayName(m.user),
  }));

  // A selected member who has since left has no button to untoggle, so the stored selection keeps
  // only current members (all of them when none are left); otherwise every Save fails again.
  const memberIds = new Set(members.map((m) => m.id));
  const kept = (pending.selectedMemberIds ?? []).filter((id) => memberIds.has(id));
  const selected = kept.length > 0 ? kept : members.map((m) => m.id);

  const selState: MemberSelectionState = { members, selected };
  await kv.setEx(GSEL_KEY(chatId), GEXPENSE_TTL, JSON.stringify(selState));

  await editMessageText(
    chatId,
    messageId,
    "👥 <b>Select who to split with:</b>\n\nTap a name to toggle:",
    { inline_keyboard: buildMemberButtons(members, selected) }
  );

  await answerCallbackQuery(cbqId);
}

async function handleToggleMember(
  chatId: number,
  messageId: number,
  cbqId: string,
  memberId: string
): Promise<void> {
  const raw = await kv.get(GSEL_KEY(chatId));

  if (!raw) {
    await answerCallbackQuery(cbqId, "Session expired. Use /group again.");
    return;
  }

  const selState = JSON.parse(raw) as MemberSelectionState;
  const selectedSet = new Set(selState.selected);

  if (selectedSet.has(memberId)) {
    // Prevent removing the last selected member
    if (selectedSet.size <= 1) {
      await answerCallbackQuery(cbqId, "At least one member must be selected.");
      return;
    }
    selectedSet.delete(memberId);
  } else {
    selectedSet.add(memberId);
  }

  selState.selected = [...selectedSet];
  await kv.setEx(GSEL_KEY(chatId), GEXPENSE_TTL, JSON.stringify(selState));

  await editMessageText(
    chatId,
    messageId,
    "👥 <b>Select who to split with:</b>\n\nTap a name to toggle:",
    { inline_keyboard: buildMemberButtons(selState.members, selState.selected) }
  );

  await answerCallbackQuery(cbqId);
}

async function handleMembersDone(
  chatId: number,
  messageId: number,
  cbqId: string
): Promise<void> {
  const [selRaw, pendingRaw] = await Promise.all([
    kv.get(GSEL_KEY(chatId)),
    kv.get(GPENDING_KEY(chatId)),
  ]);

  if (!selRaw || !pendingRaw) {
    await answerCallbackQuery(cbqId, "Session expired. Use /group again.");
    return;
  }

  const selState = JSON.parse(selRaw) as MemberSelectionState;
  const pending = JSON.parse(pendingRaw) as GroupExpensePending;

  pending.selectedMemberIds = selState.selected;

  await kv.setEx(GPENDING_KEY(chatId), GEXPENSE_TTL, JSON.stringify(pending));
  await kv.del(GSEL_KEY(chatId));

  const { text, replyMarkup } = buildGroupConfirmCard(pending);
  await editMessageText(chatId, messageId, text, replyMarkup);
  await answerCallbackQuery(cbqId);
}

async function handleGroupCancel(
  chatId: number,
  messageId: number,
  cbqId: string
): Promise<void> {
  await Promise.all([
    kv.del(GEXPENSE_KEY(chatId)),
    kv.del(GPENDING_KEY(chatId)),
    kv.del(GAWAITING_KEY(chatId)),
    kv.del(GSEL_KEY(chatId)),
  ]);
  await editMessageText(chatId, messageId, "❌ Cancelled.");
  await answerCallbackQuery(cbqId);
}

// ── Message router ────────────────────────────────────────────────────────

async function processMessage(message: TelegramMessage): Promise<void> {
  const chatId = message.chat.id;
  const text = message.text ?? "";

  if (text.startsWith("/")) {
    // Strip bot username suffix (e.g. /start@SplitKaroBot → /start)
    const command = text.split(" ")[0].toLowerCase().replace(/@\w+$/, "");

    if (command === "/start") {
      await handleStart(chatId, message.from);
      return;
    }

    if (command === "/help") {
      await handleHelp(chatId);
      return;
    }

    if (command === "/cancel") {
      await clearAllDrafts(chatId);
      await sendMessage(chatId, "Cancelled.");
      return;
    }

    // Auth-required commands
    const user = await getUserByChat(chatId);
    if (!user) {
      await sendMessage(
        chatId,
        "⚠️ Your Telegram is not linked to SplitKaro.\n\nUse /start to link your account."
      );
      return;
    }

    if (command === "/recent") await handleRecent(chatId, user.id);
    else if (command === "/unlink") await handleUnlink(chatId, user.id);
    else if (command === "/group") {
      const expenseText = text.slice(text.indexOf(" ") + 1).trim();
      // If "/group" with no args, indexOf returns -1, slice(0) gives full string — guard it
      const cleanText = expenseText === text.trim() ? "" : expenseText;
      await handleGroupCommand(chatId, user.id, cleanText);
    } else await handleHelp(chatId);

    return;
  }

  // Non-command text — requires auth
  const user = await getUserByChat(chatId);
  if (!user) {
    await sendMessage(
      chatId,
      "⚠️ Your Telegram is not linked to SplitKaro.\n\nUse /start to link your account."
    );
    return;
  }


  // Check if awaiting a typed value for a personal expense edit
  const awaitingRaw = await kv.get(AWAITING_KEY(chatId));
  if (awaitingRaw) {
    const state = JSON.parse(awaitingRaw) as AwaitingState;
    await handleAwaitingInput(chatId, text, state);
    return;
  }

  // Check if awaiting expense text for the /group flow
  const gawaitingRaw = await kv.get(GAWAITING_KEY(chatId));
  if (gawaitingRaw) {
    // The prompt stays armed when refused, so the user can simply resend.
    const refusal = await aiParseRefusal(user.id, text);
    if (refusal) {
      await sendMessage(chatId, refusal);
      return;
    }
    await kv.del(GAWAITING_KEY(chatId));
    const groups = await getUserGroups(user.id);
    let expenses: ParsedExpense[];
    try {
      expenses = await parseExpensesFromText(text);
    } catch {
      await sendMessage(chatId, "⚠️ AI parsing failed. Please try again in a moment.");
      return;
    }
    if (expenses.length === 0) {
      await sendMessage(
        chatId,
        "❓ Couldn't detect an expense. Try: <code>dinner 500</code>"
      );
      return;
    }
    await kv.setEx(GEXPENSE_KEY(chatId), GEXPENSE_TTL, JSON.stringify(toGroupExpense(expenses[0])));
    await showGroupSelection(chatId, groups);
    return;
  }

  await handleTextExpense(chatId, user.id, text);
}

async function processCallbackQuery(cq: TelegramCallbackQuery): Promise<void> {
  const chatId = cq.message.chat.id;
  const messageId = cq.message.message_id;
  const cbqId = cq.id;
  const data = cq.data;

  const user = await getUserByChat(chatId);
  if (!user) {
    await answerCallbackQuery(cbqId, "Account not linked. Use /start.");
    return;
  }

  if (data === "save") {
    await handleSave(chatId, messageId, cbqId, user.id);
  } else if (data === "cancel") {
    await handleCancel(chatId, messageId, cbqId);
  } else if (data === "edit") {
    await handleEdit(chatId, messageId, cbqId);
  } else if (data === "back") {
    await handleBack(chatId, messageId, cbqId);
  } else if (data.startsWith("ei:")) {
    await handleEditExpenseSelect(
      chatId,
      messageId,
      cbqId,
      parseInt(data.slice(3), 10)
    );
  } else if (data.startsWith("ef:")) {
    const [, idx, field] = data.split(":");
    await handleEditField(chatId, messageId, cbqId, parseInt(idx, 10), field);
  } else if (data.startsWith("ec:")) {
    const [, idx, category] = data.split(":");
    await handleEditCategory(
      chatId,
      messageId,
      cbqId,
      parseInt(idx, 10),
      category
    );
  } else if (data.startsWith("ett:")) {
    await handleToggleType(chatId, messageId, cbqId, parseInt(data.slice(4), 10));
  } else if (data.startsWith("gs:")) {
    await handleGroupSelect(chatId, messageId, cbqId, user.id, data.slice(3));
  } else if (data === "gsave") {
    await handleGroupSave(chatId, messageId, cbqId, user.id);
  } else if (data === "gcancel") {
    await handleGroupCancel(chatId, messageId, cbqId);
  } else if (data === "gchsplit") {
    await handleChangeSplit(chatId, messageId, cbqId, user.id);
  } else if (data.startsWith("gm:")) {
    await handleToggleMember(chatId, messageId, cbqId, data.slice(3));
  } else if (data === "gmdone") {
    await handleMembersDone(chatId, messageId, cbqId);
  }
}

function chatIdOf(update: TelegramUpdate): number | null {
  const chatId = update.callback_query?.message?.chat?.id ?? update.message?.chat?.id;
  return typeof chatId === "number" && Number.isSafeInteger(chatId) ? chatId : null;
}

// Telegram redelivers an update when a webhook is slow or fails, so each update_id is acted on
// once. Fails open: a Redis error processes the update (the draft claim still prevents doubles).
async function isFirstDelivery(updateId: unknown): Promise<boolean> {
  if (typeof updateId !== "number" || !Number.isSafeInteger(updateId)) return true;
  try {
    const marked = await botRedis((redis) =>
      redis.set(`bot:tg:update:${updateId}`, "1", {
        expiration: { type: "EX", value: UPDATE_DEDUPE_TTL },
        condition: "NX",
      })
    );
    return marked === "OK";
  } catch {
    return true;
  }
}

async function replyTryAgain(update: TelegramUpdate, chatId: number): Promise<void> {
  if (update.callback_query?.id) {
    await answerCallbackQuery(update.callback_query.id, TRY_AGAIN);
  } else {
    await sendMessage(chatId, TRY_AGAIN);
  }
}

async function processUpdate(update: TelegramUpdate): Promise<void> {
  const chatId = chatIdOf(update);
  if (chatId === null) return;

  // Before any DB, AI or outbound work, so an unlinked chat flooding /start can't mint
  // unlimited link tokens or replies. Over the limit the update is dropped without a reply.
  if (await isRateLimited(`bot:tg:${chatId}`, CHAT_LIMIT_PER_MINUTE, 60)) return;
  if (!(await isFirstDelivery(update.update_id))) return;

  try {
    if (update.callback_query) {
      await processCallbackQuery(update.callback_query);
    } else if (update.message?.text) {
      await processMessage(update.message);
    }
  } catch (error) {
    // The update is marked delivered and Telegram never retries a 200, so the user is told instead.
    logRouteError("Telegram webhook error", error);
    if (error instanceof RequestError) {
      await sendMessage(chatId, `⚠️ ${escapeHtml(error.message)}`);
    } else {
      await replyTryAgain(update, chatId);
    }
  }
}

// ── Route handler ─────────────────────────────────────────────────────────

export async function POST(req: NextRequest): Promise<NextResponse> {
  const secret = req.headers.get("x-telegram-bot-api-secret-token");
  if (secret !== WEBHOOK_SECRET) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  let update: unknown;
  try {
    update = await req.json();
  } catch {
    return NextResponse.json({ error: "Bad request" }, { status: 400 });
  }

  // Processed synchronously (every Redis and outbound step is bounded, so this stays well inside
  // Telegram's 60 s). Always 200, so Telegram never redelivers.
  if (update !== null && typeof update === "object" && !Array.isArray(update)) {
    try {
      await processUpdate(update as TelegramUpdate);
    } catch (error) {
      logRouteError("Telegram webhook error", error);
    }
  }

  return NextResponse.json({ ok: true });
}
