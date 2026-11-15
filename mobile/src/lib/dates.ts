import type { Translate, TranslationKey } from '@/i18n/translations';

const MONTH_KEYS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'] as const;

export function monthName(month: number, t: Translate, length: 'long' | 'short' = 'long') {
  const key = MONTH_KEYS[month - 1];
  return key ? t(`months.${length}.${key}` as TranslationKey) : '';
}

// "21 Oct 2026". A transactionDate is stored as UTC midnight of the chosen day, so read it in UTC
// (API_CONTRACT §1.5); createdAt timestamps are real instants and read in local time.
export function formatDate(iso: string, t: Translate, { utc = false }: { utc?: boolean } = {}) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const day = utc ? date.getUTCDate() : date.getDate();
  const month = (utc ? date.getUTCMonth() : date.getMonth()) + 1;
  const year = utc ? date.getUTCFullYear() : date.getFullYear();
  return `${day} ${monthName(month, t, 'short')} ${year}`;
}

// "21 Oct", for feed rows where the year is implied; same utc rule as formatDate.
export function formatShortDate(iso: string, t: Translate, { utc = false }: { utc?: boolean } = {}) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const day = utc ? date.getUTCDate() : date.getDate();
  const month = (utc ? date.getUTCMonth() : date.getMonth()) + 1;
  return `${day} ${monthName(month, t, 'short')}`;
}

// A ledger row's date column ("13" over "Nov") and the keys that decide when a row repeats the day above
// it or starts a new month; same utc rule as formatDate.
export function ledgerDate(iso: string, t: Translate, { utc = false }: { utc?: boolean } = {}) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  const day = utc ? date.getUTCDate() : date.getDate();
  const month = (utc ? date.getUTCMonth() : date.getMonth()) + 1;
  const year = utc ? date.getUTCFullYear() : date.getFullYear();
  return {
    day: String(day),
    month: monthName(month, t, 'short'),
    dayKey: `${year}-${month}-${day}`,
    monthKey: `${year}-${month}`,
    monthLabel: formatMonthYear(month, year, t),
  };
}

export type LedgerDate = NonNullable<ReturnType<typeof ledgerDate>>;

// "October 2026", for month steppers and headers; month is 1-12.
export function formatMonthYear(month: number, year: number, t: Translate) {
  return `${monthName(month, t)} ${year}`;
}

// The device's local calendar date as "YYYY-MM-DD", which is what the API expects for transactionDate.
export function localDateString(date: Date = new Date()) {
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

// The server accepts 2000-01-01 through one year from today; date pickers should use the same range.
export function transactionDateBounds(now: Date = new Date()) {
  const max = new Date(now);
  max.setDate(max.getDate() + 365);
  return { min: new Date(2000, 0, 1), max };
}
