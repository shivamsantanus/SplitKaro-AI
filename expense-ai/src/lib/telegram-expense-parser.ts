import { callAI } from "@/lib/ai-client";
import { EXPENSE_CATEGORIES, normalizeExpenseCategory } from "@/lib/expense-categories";
import { INCOME_CATEGORIES, normalizeIncomeCategory } from "@/lib/income-categories";
import { LIMITS, parseTransactionDate, roundMoney } from "@/lib/validation";

export type ParsedTransactionType = "INCOME" | "EXPENSE";

export interface ParsedExpense {
  description: string;
  amount: number;
  category: string;
  type: ParsedTransactionType;
  transactionDate: string;
  dateReplaced?: boolean;
}

export const BOT_DATE_NOTE =
  "📅 The date in your message wasn't valid (it must be between 2000-01-01 and one year from today), so today's date is used.";

// The bots have no per-user time zone and the app is India-only, so "today" is the IST calendar
// date; UTC would file anything sent between 00:00 and 05:30 IST under the previous day.
const IST_DATE = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Kolkata",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

const IST_SHORT_DATE = new Intl.DateTimeFormat("en-IN", {
  timeZone: "Asia/Kolkata",
  day: "numeric",
  month: "short",
});

// Rows saved without a date hold an exact instant, so a server-zone (UTC) label shows the
// previous day for 00:00-05:30 IST; date-only rows sit at UTC midnight and read the same in IST.
export function botShortDate(at: Date): string {
  return IST_SHORT_DATE.format(at);
}

function istDate(at: Date = new Date()): string {
  const parts = IST_DATE.formatToParts(at);
  const part = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return `${part("year")}-${part("month")}-${part("day")}`;
}

function previousDay(isoDate: string): string {
  const [y, m, d] = isoDate.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d - 1)).toISOString().slice(0, 10);
}

// The service only takes a strict, in-range date and the bots have no date editor, so a date
// that would fail the save becomes today (flagged for a note) instead of an unsaveable draft.
// A leading YYYY-MM-DD or YYYY/MM/DD is kept even when a time or offset after it is malformed.
export function botDate(value: unknown, today: string = istDate()): { date: string; replaced: boolean } {
  if (value === undefined || value === null || value === "") return { date: today, replaced: false };
  const match = typeof value === "string" ? /^(\d{4})[-/](\d{2})[-/](\d{2})/.exec(value.trim()) : null;
  if (match) {
    const date = `${match[1]}-${match[2]}-${match[3]}`;
    try {
      if (parseTransactionDate(date)) return { date, replaced: false };
    } catch {
      // Calendar-invalid or out of range: falls through to today.
    }
  }
  return { date: today, replaced: true };
}

// Same cap as the web/mobile group parse route, checked before any quota or AI call.
export const BOT_TEXT_MAX = 1000;

export function isBotTextTooLong(text: string): boolean {
  return Array.from(text).length > BOT_TEXT_MAX;
}

// Code points, so an emoji or Indic text is never cut through the middle of a character. NFC
// first, as the service counts after NFC: composition exclusions (क़, ଡ଼, ...) decompose into two
// code points, so a cut made before NFC could still exceed the limit.
export function truncateText(text: string, max: number): string {
  const chars = Array.from(text.normalize("NFC"));
  return chars.length > max ? chars.slice(0, max).join("") : chars.join("");
}

export function botAmount(value: number): number {
  return roundMoney(value);
}

// Drafts round-trip through Redis and chat edits, so whatever is about to be saved is
// re-shaped here: amounts rounded to paise, descriptions cut to the stored limit, and a date
// the service would reject replaced by today (drafts stored before the parser checked dates).
// Anything else invalid (negatives, types) is left for the service to reject with a message.
export function toBotSaveFields(entry: unknown) {
  const fields = entry !== null && typeof entry === "object" && !Array.isArray(entry)
    ? (entry as Record<string, unknown>)
    : {};
  const { date, replaced } = botDate(fields.transactionDate);
  return {
    fields: {
      amount: typeof fields.amount === "number" && Number.isFinite(fields.amount) ? botAmount(fields.amount) : fields.amount,
      description: typeof fields.description === "string"
        ? truncateText(fields.description.trim(), LIMITS.DESCRIPTION_MAX)
        : fields.description,
      category: fields.category,
      type: fields.type,
      transactionDate: date,
    },
    dateReplaced: replaced,
  };
}

function stripMarkdown(text: string): string {
  return text.replace(/```(?:json)?\s*/g, "").replace(/```/g, "").trim();
}

export async function parseExpensesFromText(text: string): Promise<ParsedExpense[]> {
  const today = istDate();
  const yesterday = previousDay(today);
  const expenseCategories = EXPENSE_CATEGORIES.map((c) => c.value).join(", ");
  const incomeCategories = INCOME_CATEGORIES.map((c) => c.value).join(", ");

  const prompt = `Today's date is ${today}.

Extract every personal finance entry — both money SPENT and money RECEIVED — from the text below. Return ONLY a raw JSON array — no markdown, no code blocks, no explanation.

Each item must have exactly these fields:
- "type": "INCOME" for money received (salary, freelance pay, business income, card cashback, reward points redeemed, interest/dividends, refunds, gifts) or "EXPENSE" for money spent. If it is unclear, use "EXPENSE".
- "description": short string describing the entry
- "amount": positive number in rupees, always positive regardless of type (convert words like "two hundred" → 200, "fifty" → 50)
- "category": if "type" is "EXPENSE", one of: ${expenseCategories}. If "type" is "INCOME", one of: ${incomeCategories}.
- "transactionDate": YYYY-MM-DD. Resolve relative dates: "today" → ${today}, "yesterday" → ${yesterday}. If no date mentioned, use ${today}.

Text: ${JSON.stringify(text)}

Return only the JSON array, e.g.: [{"type":"EXPENSE","description":"coffee","amount":80,"category":"FOOD","transactionDate":"${today}"},{"type":"INCOME","description":"salary","amount":50000,"category":"SALARY","transactionDate":"${today}"}]`;

  const raw = await callAI(prompt);
  const cleaned = stripMarkdown(raw);

  let parsed: unknown;
  try {
    parsed = JSON.parse(cleaned);
  } catch {
    return [];
  }

  if (!Array.isArray(parsed)) return [];

  return parsed
    .filter(
      (item): item is Record<string, unknown> =>
        item !== null &&
        typeof item === "object" &&
        typeof item.description === "string" &&
        typeof item.amount === "number" &&
        Number.isFinite(item.amount) &&
        botAmount(item.amount) > 0
    )
    .map((item) => {
      const type: ParsedTransactionType = item.type === "INCOME" ? "INCOME" : "EXPENSE";
      const rawCategory = typeof item.category === "string" ? item.category : undefined;
      const category =
        type === "INCOME"
          ? normalizeIncomeCategory(rawCategory)
          : normalizeExpenseCategory(rawCategory);

      const { date, replaced } = botDate(item.transactionDate, today);

      return {
        description: truncateText(String(item.description).trim(), LIMITS.DESCRIPTION_MAX),
        amount: botAmount(Number(item.amount)),
        category,
        type,
        transactionDate: date,
        ...(replaced ? { dateReplaced: true } : {}),
      };
    });
}
