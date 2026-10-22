import type { ExpenseCategory, IncomeCategory } from '@/api/types';
import type { TranslationKey } from '@/i18n/translations';

// Port of expense-ai/src/lib/{expense,income}-categories.ts, with i18n keys instead of English labels.
export const EXPENSE_CATEGORIES = [
  { value: 'FOOD', labelKey: 'categories.food' },
  { value: 'TRANSPORT', labelKey: 'categories.transport' },
  { value: 'GROCERIES', labelKey: 'categories.groceries' },
  { value: 'ENTERTAINMENT', labelKey: 'categories.entertainment' },
  { value: 'TRAVEL', labelKey: 'categories.travel' },
  { value: 'RENT', labelKey: 'categories.rent' },
  { value: 'SHOPPING', labelKey: 'categories.shopping' },
  { value: 'BILLS', labelKey: 'categories.bills' },
  { value: 'HEALTH', labelKey: 'categories.health' },
  { value: 'OTHER', labelKey: 'categories.other' },
] as const satisfies readonly { value: ExpenseCategory; labelKey: TranslationKey }[];

export const INCOME_CATEGORIES = [
  { value: 'SALARY', labelKey: 'categories.salary' },
  { value: 'FREELANCE', labelKey: 'categories.freelance' },
  { value: 'BUSINESS', labelKey: 'categories.business' },
  { value: 'CASHBACK', labelKey: 'categories.cashback' },
  { value: 'REWARDS', labelKey: 'categories.rewards' },
  { value: 'INTEREST', labelKey: 'categories.interest' },
  { value: 'REFUND', labelKey: 'categories.refund' },
  { value: 'GIFT', labelKey: 'categories.gift' },
  { value: 'OTHER_INCOME', labelKey: 'categories.otherIncome' },
] as const satisfies readonly { value: IncomeCategory; labelKey: TranslationKey }[];

const EXPENSE_KEYWORDS: { category: ExpenseCategory; patterns: RegExp[] }[] = [
  { category: 'FOOD', patterns: [/\bdinner\b/i, /\blunch\b/i, /\bbreakfast\b/i, /\bmeal\b/i, /\brestaurant\b/i, /\bcafe\b/i, /\bfood\b/i, /\bsnacks?\b/i] },
  { category: 'TRANSPORT', patterns: [/\btaxi\b/i, /\bcab\b/i, /\buber\b/i, /\bola\b/i, /\bmetro\b/i, /\bbus\b/i, /\bpetrol\b/i, /\bfuel\b/i, /\btransport\b/i] },
  { category: 'GROCERIES', patterns: [/\bgrocery\b/i, /\bgroceries\b/i, /\bsupermarket\b/i, /\bvegetables?\b/i, /\bmilk\b/i] },
  { category: 'ENTERTAINMENT', patterns: [/\bmovie\b/i, /\bmovies\b/i, /\bparty\b/i, /\bclub\b/i, /\bgame\b/i, /\bconcert\b/i] },
  { category: 'TRAVEL', patterns: [/\btrip\b/i, /\btravel\b/i, /\bflight\b/i, /\bhotel\b/i, /\bbooking\b/i] },
  { category: 'RENT', patterns: [/\brent\b/i, /\baccommodation\b/i, /\bstay\b/i] },
  { category: 'SHOPPING', patterns: [/\bshopping\b/i, /\bcloth(?:es|ing)?\b/i, /\bamazon\b/i, /\bmall\b/i] },
  { category: 'BILLS', patterns: [/\bbill\b/i, /\belectricity\b/i, /\bwater\b/i, /\binternet\b/i, /\bwifi\b/i, /\bsubscription\b/i] },
  { category: 'HEALTH', patterns: [/\bmedicine\b/i, /\bmedical\b/i, /\bdoctor\b/i, /\bhospital\b/i, /\bhealth\b/i] },
];

const INCOME_KEYWORDS: { category: IncomeCategory; patterns: RegExp[] }[] = [
  { category: 'SALARY', patterns: [/\bsalary\b/i, /\bpayroll\b/i, /\bstipend\b/i, /\bwages?\b/i, /\bpaycheck\b/i] },
  { category: 'FREELANCE', patterns: [/\bfreelance\b/i, /\bcontract\b/i, /\bgig\b/i, /\bconsulting\b/i, /\bclient\b/i] },
  { category: 'BUSINESS', patterns: [/\bbusiness\b/i, /\bsales\b/i, /\brevenue\b/i, /\bprofit\b/i] },
  { category: 'CASHBACK', patterns: [/\bcashback\b/i, /\bcash back\b/i] },
  { category: 'REWARDS', patterns: [/\breward\b/i, /\brewards\b/i, /\bpoints?\b/i, /\bredeem(?:ed)?\b/i] },
  { category: 'INTEREST', patterns: [/\binterest\b/i, /\bdividend\b/i, /\bfd\b/i, /\bmaturity\b/i] },
  { category: 'REFUND', patterns: [/\brefund\b/i, /\breimburse(?:ment|d)?\b/i, /\breturn\b/i] },
  { category: 'GIFT', patterns: [/\bgift\b/i, /\bpresent\b/i, /\bbonus\b/i] },
];

// Unknown values become OTHER / OTHER_INCOME, as on the server (never an error).
export function normalizeExpenseCategory(category?: string | null): ExpenseCategory {
  const upper = category?.toUpperCase();
  return EXPENSE_CATEGORIES.find((item) => item.value === upper)?.value ?? 'OTHER';
}

export function normalizeIncomeCategory(category?: string | null): IncomeCategory {
  const upper = category?.toUpperCase();
  return INCOME_CATEGORIES.find((item) => item.value === upper)?.value ?? 'OTHER_INCOME';
}

export function inferExpenseCategory(description: string): ExpenseCategory {
  return EXPENSE_KEYWORDS.find((entry) => entry.patterns.some((pattern) => pattern.test(description)))?.category ?? 'OTHER';
}

export function inferIncomeCategory(description: string): IncomeCategory {
  return INCOME_KEYWORDS.find((entry) => entry.patterns.some((pattern) => pattern.test(description)))?.category ?? 'OTHER_INCOME';
}

// Server rows carry the category as a plain string; anything unknown reads as "Other".
export function categoryLabelKey(category: string | null | undefined): TranslationKey {
  const upper = category?.toUpperCase();
  return (
    EXPENSE_CATEGORIES.find((item) => item.value === upper)?.labelKey ??
    INCOME_CATEGORIES.find((item) => item.value === upper)?.labelKey ??
    'categories.other'
  );
}
