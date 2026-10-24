import type { SplitInput } from '@/api/types';

// The server's limits (API_CONTRACT §1.9): checked here too so the form can say what's wrong before sending.
export const AMOUNT_MAX = 100_000_000;
export const DESCRIPTION_MAX = 200;
export const NAME_MAX = 100;

export type AmountProblem = 'required' | 'invalid' | 'notPositive' | 'tooLarge';

// Typed text to whole paise. Accepts "1,234.50" and "₹ 500"; more than two decimals is invalid rather than rounded,
// so what is saved is exactly what was typed.
export function parseAmountInput(text: string): { paise: number } | { problem: AmountProblem } {
  const cleaned = text.replace(/[₹,\s]/g, '');
  if (!cleaned) return { problem: 'required' };
  if (!/^\d+(\.\d{0,2})?$|^\.\d{1,2}$/.test(cleaned)) return { problem: 'invalid' };
  const [whole, fraction = ''] = cleaned.split('.');
  const paise = Number(whole || '0') * 100 + Number(fraction.padEnd(2, '0'));
  if (paise <= 0) return { problem: 'notPositive' };
  if (paise > AMOUNT_MAX * 100) return { problem: 'tooLarge' };
  return { paise };
}

export const fromPaise = (paise: number) => paise / 100;

// For an edit form's starting text: "1234.5" rather than "1,234.50", so it parses back unchanged.
export function amountInputText(amount: number) {
  const paise = Math.round(amount * 100);
  const fraction = paise % 100;
  return fraction === 0 ? String(paise / 100) : `${Math.floor(paise / 100)}.${String(fraction).padStart(2, '0')}`;
}

// Whole-paise equal shares that sum exactly to the total; the leftover paise go to the payer when they are
// in the split (the server's rule), otherwise to the first people listed.
export function equalSplits(totalPaise: number, userIds: string[], payerId: string): SplitInput[] {
  if (userIds.length === 0) return [];
  const base = Math.floor(totalPaise / userIds.length);
  let leftover = totalPaise - base * userIds.length;
  const order = userIds.includes(payerId) ? [payerId, ...userIds.filter((id) => id !== payerId)] : userIds;
  const shares = new Map(order.map((id) => [id, base]));
  for (const id of order) {
    if (leftover === 0) break;
    shares.set(id, (shares.get(id) ?? 0) + 1);
    leftover -= 1;
  }
  return userIds.map((userId) => ({ userId, amount: fromPaise(shares.get(userId) ?? 0) }));
}

// True when the stored splits are what an equal split of the amount over the same people would give,
// so an edit form can reopen in "equal" mode instead of "custom".
export function isEqualSplit(amount: number, splits: { userId: string; amount: number }[]) {
  if (splits.length === 0) return false;
  const paise = splits.map((split) => Math.round(split.amount * 100));
  return Math.max(...paise) - Math.min(...paise) <= 1 && paise.reduce((sum, value) => sum + value, 0) === Math.round(amount * 100);
}
