import type { Activity } from '@/api/types';
import type { Translate } from '@/i18n/translations';
import { formatCurrency } from '@/lib/currency';

// Q17: the server's `message` is English, so the sentence is rebuilt from `type` + `metadata` in the user's
// language. Settlement and member rows carry only user ids; a name we can't resolve (a guest, someone outside your
// friends list) falls back to the server's text rather than guessing, as do unknown types and rows without metadata.
type Context = {
  t: Translate;
  viewerId: string | undefined;
  // Registered people you know by id: friends from /api/friends.
  names: Map<string, string | null>;
};

export function activityText(activity: Activity, { t, viewerId, names }: Context): string {
  const someone = t('groupDetail.someone');
  const actor =
    activity.userId && activity.userId === viewerId ? t('groupDetail.addExpenseModal.you') : activity.user.name || someone;
  const person = (id: string | undefined) => {
    if (!id) return null;
    if (id === viewerId) return t('groupDetail.addExpenseModal.you');
    return names.has(id) ? names.get(id) || someone : null;
  };

  switch (activity.type) {
    case 'EXPENSE_ADDED':
    case 'EXPENSE_EDITED':
    case 'EXPENSE_DELETED': {
      if (!activity.metadata || typeof activity.metadata.description !== 'string') return activity.message;
      const key =
        activity.type === 'EXPENSE_ADDED'
          ? 'mobile.activity.expenseAdded'
          : activity.type === 'EXPENSE_EDITED'
            ? 'mobile.activity.expenseEdited'
            : 'mobile.activity.expenseDeleted';
      return t(key, { actor, description: activity.metadata.description });
    }
    case 'SETTLEMENT_ADDED':
    case 'SETTLEMENT_DELETED': {
      const meta = activity.metadata;
      const payer = person(meta?.payerId);
      const receiver = person(meta?.receiverId);
      if (!meta || payer === null || receiver === null) return activity.message;
      return t(activity.type === 'SETTLEMENT_ADDED' ? 'mobile.activity.paymentRecorded' : 'mobile.activity.paymentUndone', {
        actor,
        amount: formatCurrency(meta.amount),
        payer,
        receiver,
      });
    }
    case 'MEMBER_ADDED': {
      const meta = activity.metadata;
      if (!meta) return activity.message;
      if (meta.addedUserNames?.length) {
        return t('mobile.activity.membersAdded', { actor, names: meta.addedUserNames.map((name) => name || someone).join(', ') });
      }
      const guests = meta.placeholderNames ?? (meta.placeholderName ? [meta.placeholderName] : []);
      if (guests.length === 1) return t('mobile.activity.guestAdded', { actor, name: guests[0] });
      if (guests.length > 1) return t('mobile.activity.guestsAdded', { actor, count: guests.length, names: guests.join(', ') });
      // Legacy email rows: the server strips the addresses and keeps only the count.
      return t('mobile.activity.peopleAdded', { actor, count: meta.addedCount });
    }
    case 'MEMBER_REMOVED': {
      const member = person(activity.metadata?.memberId);
      return member === null ? activity.message : t('mobile.activity.memberRemoved', { actor, member });
    }
    case 'MEMBER_ROLE_UPDATED': {
      const member = person(activity.metadata?.memberId);
      if (!activity.metadata || member === null) return activity.message;
      return t(activity.metadata.role === 'ADMIN' ? 'mobile.activity.madeAdmin' : 'mobile.activity.madeMember', { actor, member });
    }
    case 'MEMBER_LEFT':
      return t('mobile.activity.memberLeft', { actor });
    case 'GROUP_RENAMED':
      return activity.metadata ? t('mobile.activity.groupRenamed', { actor, name: activity.metadata.newName }) : activity.message;
    case 'GROUP_ARCHIVED':
      return t('mobile.activity.groupArchived', { actor });
    case 'GROUP_UNARCHIVED':
      return t('mobile.activity.groupUnarchived', { actor });
    case 'GROUP_SIMPLIFICATION_UPDATED':
      if (!activity.metadata) return activity.message;
      return t(activity.metadata.simplifyDebts ? 'mobile.activity.simplifyOn' : 'mobile.activity.simplifyOff', { actor });
    default:
      return (activity as { message: string }).message;
  }
}

// The web shows metadata.amount on any row that has one.
export function activityAmount(activity: Activity): number | null {
  const meta = activity.metadata as { amount?: unknown } | null;
  return meta && typeof meta.amount === 'number' ? meta.amount : null;
}
