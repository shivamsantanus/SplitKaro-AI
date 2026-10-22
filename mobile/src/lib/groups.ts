import type { Translate } from '@/i18n/translations';

// The server names the virtual group "Individual Payments" in English; show it translated.
export function groupDisplayName(group: { name: string; isSolo?: boolean }, t: Translate) {
  return group.isSolo ? t('mobile.groups.individualPayments') : group.name;
}
