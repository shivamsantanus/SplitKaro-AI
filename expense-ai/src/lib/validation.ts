import type { TransactionType } from "@/generated/prisma";
import { normalizeExpenseCategory, type ExpenseCategory } from "@/lib/expense-categories";
import { BODY_MAX_BYTES, RequestError } from "@/lib/http";
import { normalizeIncomeCategory, type IncomeCategory } from "@/lib/income-categories";

export const SPLIT_USER_NOT_MEMBER = "All split users must be members of this group";

const DAY_MS = 86_400_000;

export const LIMITS = {
  MONEY_MAX: 100_000_000,
  SPLITS_MAX: 500,
  SPLIT_TOLERANCE: 0.1,
  DESCRIPTION_MAX: 200,
  NAME_MAX: 100,
  BATCH_MAX: 100,
  BODY_MAX_BYTES,
  DATE_MIN_MS: Date.UTC(2000, 0, 1),
  DATE_MAX_AHEAD_MS: 366 * DAY_MS,
} as const;

export type SplitInput = { userId: string; amount: number };

const MONEY_PATTERN = /^\s*\d+(\.\d+)?\s*$/;
const DATE_PATTERN =
  /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?(Z|([+-])(\d{2}):(\d{2}))?)?$/;
// Controls other than whitespace (which is collapsed instead), invisible formatting and bidi
// characters, and lone surrogates. ZWJ/ZWNJ are kept because Indic scripts and emoji need them.
const STRIPPED_CHARS =
  /[\u0000-\u0008\u000E-\u001F\u007F-\u009F\u200B\u200E\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF\uD800-\uDFFF]/gu;

const DATE_INVALID = "Transaction date is invalid";
const DATE_RANGE = "Transaction date must be between 2000-01-01 and one year from today";
const SPLITS_MISMATCH = "Split amounts must equal the total expense amount";

function fail(message: string): never {
  throw new RequestError(message, 400);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function roundMoney(n: number): number {
  const rounded = Math.round((n + Number.EPSILON) * 100) / 100;
  return rounded === 0 ? 0 : rounded;
}

function toPaise(n: number): number {
  return Math.round(roundMoney(n) * 100);
}

// Booleans, arrays, hex, exponents and trailing junk are rejected rather than coerced.
function readNumber(value: unknown, field: string): number {
  if (value === undefined || value === null || (typeof value === "string" && value.trim() === "")) {
    fail(`${field} is required`);
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) fail(`${field} must be a valid number`);
    return value;
  }
  if (typeof value === "string" && MONEY_PATTERN.test(value)) return Number(value);
  fail(`${field} must be a valid number`);
}

export function parseMoney(value: unknown, options: { field?: string; allowZero?: boolean } = {}): number {
  const field = options.field ?? "Amount";
  const raw = readNumber(value, field);
  if (options.allowZero && raw < 0) fail(`${field} cannot be negative`);
  const amount = roundMoney(raw);
  // Rounds to paise first, so 0.004 is rejected as zero rather than stored.
  if (!options.allowZero && amount <= 0) fail(`${field} must be greater than 0`);
  if (amount > LIMITS.MONEY_MAX) fail(`${field} is too large`);
  return amount;
}

// Returns null when splits are absent or empty: the caller applies its equal-split fallback.
// preferUserId (the payer) absorbs rounding leftovers where possible, so they are not a debt.
export function parseSplits(
  raw: unknown,
  options: { amount: number; allowedUserIds?: ReadonlySet<string>; max?: number; preferUserId?: string }
): SplitInput[] | null {
  if (raw === undefined || raw === null) return null;
  if (!Array.isArray(raw)) fail("Splits must be a list");
  if (raw.length === 0) return null;
  const max = options.max ?? LIMITS.SPLITS_MAX;
  if (raw.length > max) fail(`A payment can have at most ${max} participants`);

  const seen = new Set<string>();
  const entries: Array<{ userId: string; raw: number }> = [];
  for (const entry of raw) {
    if (!isRecord(entry) || typeof entry.userId !== "string" || entry.userId.trim() === "") {
      fail("Every split must name a participant");
    }
    const userId = entry.userId;
    if (seen.has(userId)) fail("A participant can only appear once");
    seen.add(userId);
    const value = readNumber(entry.amount, "Split amount");
    if (value < 0) fail("Split amount cannot be negative");
    if (value > LIMITS.MONEY_MAX) fail("Split amount is too large");
    entries.push({ userId, raw: value });
  }

  if (options.allowedUserIds) {
    const allowed = options.allowedUserIds;
    if (entries.some((entry) => !allowed.has(entry.userId))) {
      fail(SPLIT_USER_NOT_MEMBER);
    }
  }

  // Tolerance is checked on the raw values: the web sends unrounded amount/n shares, whose
  // per-split rounding drift could exceed it on large groups.
  const rawSum = entries.reduce((sum, entry) => sum + entry.raw, 0);
  if (Math.abs(rawSum - options.amount) > LIMITS.SPLIT_TOLERANCE + 1e-9) fail(SPLITS_MISMATCH);

  // Checked on the raw values before reconciling, which would otherwise turn an all-zero set into one share.
  if (entries.every((entry) => entry.raw === 0)) fail("At least one split must be greater than 0");

  const paise = entries.map((entry) => toPaise(entry.raw));
  // Positive shares that all round to 0 paise (0.03 among 7) are spread a paisa at a time instead.
  if (paise.every((p) => p === 0)) {
    return equalSplits(
      options.amount,
      entries.filter((entry) => entry.raw > 0).map((entry) => entry.userId),
      { preferUserId: options.preferUserId }
    );
  }

  let largest = 0;
  for (let i = 1; i < paise.length; i += 1) {
    if (
      paise[i] > paise[largest] ||
      (paise[i] === paise[largest] && entries[i].userId === options.preferUserId)
    ) {
      largest = i;
    }
  }
  paise[largest] += toPaise(options.amount) - paise.reduce((sum, p) => sum + p, 0);
  // The residual can only be absorbed by the largest split if that keeps it non-negative.
  if (paise[largest] < 0) fail(SPLITS_MISMATCH);

  return entries.map((entry, i) => ({ userId: entry.userId, amount: paise[i] / 100 }));
}

// Whole paise; the remainder goes one paisa each to preferUserId (when a participant) and then
// to the first users, so the sum is exact.
export function equalSplits(
  amount: number,
  userIds: readonly string[],
  options: { preferUserId?: string } = {}
): SplitInput[] {
  const unique = Array.from(new Set(userIds));
  if (unique.length === 0) fail("An expense needs at least one participant");
  const total = toPaise(amount);
  const base = Math.floor(total / unique.length);
  const remainder = total - base * unique.length;
  const prefer = options.preferUserId !== undefined && unique.includes(options.preferUserId) ? options.preferUserId : null;
  const order = prefer === null ? unique : [prefer, ...unique.filter((userId) => userId !== prefer)];
  const extra = new Set(order.slice(0, remainder));
  return unique.map((userId) => ({ userId, amount: (base + (extra.has(userId) ? 1 : 0)) / 100 }));
}

export function cleanText(value: unknown, options: { field: string; max: number; required: true }): string;
export function cleanText(
  value: unknown,
  options: { field: string; max: number; required?: boolean }
): string | undefined;
export function cleanText(
  value: unknown,
  options: { field: string; max: number; required?: boolean }
): string | undefined {
  const { field, max, required = false } = options;
  if (value === undefined || value === null) {
    if (required) fail(`${field} is required`);
    return undefined;
  }
  if (typeof value !== "string") fail(`${field} must be text`);

  const cleaned = value.normalize("NFC").replace(STRIPPED_CHARS, "").replace(/\s+/g, " ").trim();
  if (cleaned === "") {
    if (required) fail(`${field} is required`);
    return undefined;
  }
  // Code points, so emoji and Indic text are not penalised for UTF-16 surrogate pairs.
  if (Array.from(cleaned).length > max) fail(`${field} must be ${max} characters or fewer`);
  return cleaned;
}

function parseDateString(value: string): number {
  const match = DATE_PATTERN.exec(value);
  if (!match) return NaN;
  const [, y, mo, d, hh, mi, ss, frac, zone, sign, offH, offM] = match;
  const year = Number(y);
  const month = Number(mo) - 1;
  const day = Number(d);

  // setUTCFullYear avoids Date.UTC's 0-99 => 1900s mapping, so the round-trip is exact.
  const calendar = new Date(0);
  calendar.setUTCFullYear(year, month, day);
  if (calendar.getUTCFullYear() !== year || calendar.getUTCMonth() !== month || calendar.getUTCDate() !== day) {
    return NaN;
  }
  if (hh === undefined) return calendar.getTime();

  const hours = Number(hh);
  const minutes = Number(mi);
  const seconds = ss === undefined ? 0 : Number(ss);
  const millis = frac === undefined ? 0 : Number(frac.padEnd(3, "0"));
  if (hours > 23 || minutes > 59 || seconds > 59) return NaN;

  if (zone === undefined) {
    const local = new Date(0);
    local.setFullYear(year, month, day);
    local.setHours(hours, minutes, seconds, millis);
    return local.getTime();
  }

  calendar.setUTCHours(hours, minutes, seconds, millis);
  if (zone === "Z") return calendar.getTime();
  const offsetHours = Number(offH);
  const offsetMinutes = Number(offM);
  if (offsetHours > 23 || offsetMinutes > 59) return NaN;
  const offsetMs = (offsetHours * 60 + offsetMinutes) * 60_000;
  return calendar.getTime() - (sign === "-" ? -offsetMs : offsetMs);
}

// Absent, null or '' => undefined: the caller decides between "now" (create) and "keep" (update).
export function parseTransactionDate(value: unknown, now: Date = new Date()): Date | undefined {
  if (value === undefined || value === null || value === "") return undefined;

  let ms: number;
  if (value instanceof Date) ms = value.getTime();
  else if (typeof value === "number") ms = value;
  else if (typeof value === "string") ms = parseDateString(value);
  else ms = NaN;

  if (!Number.isFinite(ms)) fail(DATE_INVALID);
  // The upper bound stays inside the month/year filters (current year + 1), and its slack
  // absorbs date-only strings from IST clients that read as up to 5.5 h ahead of UTC.
  if (ms < LIMITS.DATE_MIN_MS || ms > now.getTime() + LIMITS.DATE_MAX_AHEAD_MS) fail(DATE_RANGE);
  return new Date(ms);
}

// Unknown category strings are normalised to OTHER / OTHER_INCOME; absent => undefined.
export function parseCategory(value: unknown, kind: "EXPENSE"): ExpenseCategory | undefined;
export function parseCategory(value: unknown, kind: "INCOME"): IncomeCategory | undefined;
export function parseCategory(
  value: unknown,
  kind: TransactionType
): ExpenseCategory | IncomeCategory | undefined;
export function parseCategory(
  value: unknown,
  kind: TransactionType
): ExpenseCategory | IncomeCategory | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") fail("Category is invalid");
  const trimmed = value.trim();
  if (trimmed === "") return undefined;
  return kind === "INCOME" ? normalizeIncomeCategory(trimmed) : normalizeExpenseCategory(trimmed);
}

export function parseTransactionType(value: unknown): TransactionType | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value === "string") {
    const upper = value.trim().toUpperCase();
    if (upper === "INCOME" || upper === "EXPENSE") return upper;
  }
  fail("Transaction type is invalid");
}

export function parseOptionalBoolean(value: unknown, field: string): boolean | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "boolean") fail(`${field} must be true or false`);
  return value;
}

export function readBoundedArray(value: unknown, options: { field: string; min?: number; max: number }): unknown[] {
  const { field, min = 0, max } = options;
  if (!Array.isArray(value)) fail(`${field} must be a list`);
  if (value.length < min) {
    fail(min === 1 ? `${field} must not be empty` : `${field} must have at least ${min} items`);
  }
  if (value.length > max) fail(`${field} can have at most ${max} items`);
  return value;
}
