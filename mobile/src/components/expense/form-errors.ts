import { ApiError } from '@/api/client';
import { errorMessage } from '@/api/error-message';
import type { Translate } from '@/i18n/translations';
import type { AmountProblem } from '@/lib/money';

export type ExpenseField = 'amount' | 'description' | 'date' | 'payer' | 'splits' | 'category' | 'form';
export type FieldErrors = Partial<Record<ExpenseField, string>>;

export function amountProblemMessage(problem: AmountProblem, t: Translate) {
  const field = t('apiErrors.fields.amount');
  switch (problem) {
    case 'required':
      return t('apiErrors.fieldRequired', { field });
    case 'invalid':
      return t('apiErrors.fieldInvalidNumber', { field });
    case 'notPositive':
      return t('apiErrors.fieldNotPositive', { field });
    case 'tooLarge':
      return t('apiErrors.fieldTooLarge', { field });
  }
}

// Server validation messages name their field (API_CONTRACT §1.9), so a refusal is shown under the input it is
// about rather than in a banner. Anything else (permissions, conflicts, network) is form-level.
function fieldOf(error: unknown): ExpenseField {
  if (!(error instanceof ApiError) || error.status !== 400) return 'form';
  const message = error.message;
  if (message.startsWith('Split amount') || /split|participant/i.test(message)) return 'splits';
  if (message.startsWith('Amount')) return 'amount';
  if (message.startsWith('Description')) return 'description';
  if (message.startsWith('Transaction date')) return 'date';
  if (message.startsWith('Payer')) return 'payer';
  if (message.startsWith('Category')) return 'category';
  return 'form';
}

export function serverFieldErrors(error: unknown, t: Translate): FieldErrors {
  if (error instanceof ApiError && error.code === 'IDEMPOTENCY_KEY_REUSED') return { form: t('common.alreadySubmitted') };
  return { [fieldOf(error)]: errorMessage(error, t) };
}
