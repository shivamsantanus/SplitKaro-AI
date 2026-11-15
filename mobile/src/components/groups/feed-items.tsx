import { memo } from 'react';
import { StyleSheet, View } from 'react-native';

import type { GroupFeedItem, SoloFeedItem } from '@/api/types';
import { AmountText } from '@/components/ui/amount-text';
import { Button } from '@/components/ui/button';
import { Icon } from '@/components/ui/icon';
import { LedgerMonth, LedgerRow } from '@/components/ui/ledger';
import { Text } from '@/components/ui/text';
import { useLanguage } from '@/i18n/language-context';
import { formatCurrency } from '@/lib/currency';
import type { LedgerDate } from '@/lib/dates';
import { useTheme } from '@/theme/theme-context';
import { Radius, Spacing } from '@/theme/tokens';

type FeedItem = GroupFeedItem | SoloFeedItem;
type ExpenseItem = Extract<FeedItem, { kind: 'expense' }>;
type SettlementItem = Extract<FeedItem, { kind: 'settlement' }>;

type LedgerPlace = { date: LedgerDate | null; showDate: boolean; newMonth: boolean };

type ExpenseProps = LedgerPlace & {
  item: ExpenseItem;
  viewerId: string;
  expanded: boolean;
  onToggle: (id: string) => void;
  // Shown only when the server says you may change it (canManage, Q33: the person who added it).
  onEdit: (item: ExpenseItem) => void;
  onDelete: (item: ExpenseItem) => void;
};

// One expense as a ledger line; tapping it opens the split details. Q24's colours: what you owe is rose, not orange.
export const ExpenseRow = memo(function ExpenseRow({
  item,
  viewerId,
  expanded,
  onToggle,
  onEdit,
  onDelete,
  date,
  showDate,
  newMonth,
}: ExpenseProps) {
  const { t } = useLanguage();
  const { colors } = useTheme();
  const userShare = item.splits.find((split) => split.userId === viewerId)?.amount ?? 0;
  const userPaid = item.paidById === viewerId;
  const involved = userPaid || userShare > 0;
  const netLent = item.amount - userShare;
  const lent = netLent > 0.01;
  const payerLine = userPaid
    ? t('groupDetail.activity.youPaid')
    : t('groupDetail.activity.paidBy', { name: item.payer.name || t('groupDetail.someone') });
  const total = t('groupDetail.activity.total', { amount: formatCurrency(item.amount) });

  const amount = !involved ? (
    <AmountText amount={item.amount} tone="muted" variant="bodyStrong" style={styles.amount} />
  ) : userPaid && !lent ? (
    <Text variant="bodyStrong" tone="positive" style={styles.amount}>
      {t('groupDetail.insights.settled')}
    </Text>
  ) : (
    <AmountText
      amount={userPaid ? netLent : -userShare}
      signed
      tone={userPaid ? 'positive' : 'negative'}
      variant="bodyStrong"
      style={styles.amount}
    />
  );
  const note = involved && !(userPaid && !lent) ? (userPaid ? t('groupDetail.activity.youLent') : t('groupDetail.activity.youOwe')) : undefined;

  return (
    <>
      {newMonth && date ? <LedgerMonth label={date.monthLabel} /> : null}
      <LedgerRow
        testID={`feed-expense-${item.id}`}
        date={date}
        showDate={showDate}
        title={item.description}
        subtitle={`${payerLine} · ${total}`}
        amount={amount}
        note={note}
        onPress={() => onToggle(item.id)}
        accessibilityState={{ expanded }}
        accessibilityLabel={`${item.description}, ${payerLine}, ${total}${note ? `, ${note}` : ''}`}>
        {expanded ? (
          <>
            <Text variant="label" tone="muted">
              {t('groupDetail.activity.splitDetails')}
            </Text>
            <View style={styles.chips}>
              {item.splits.map((split) => {
                const mine = split.userId === viewerId;
                return (
                  <View
                    key={split.id}
                    style={[
                      styles.chip,
                      { backgroundColor: mine ? (userPaid ? colors.positiveSoft : colors.negativeSoft) : colors.surfaceSunken },
                    ]}>
                    <Text variant="caption" tone={mine ? (userPaid ? 'positive' : 'negative') : 'secondary'}>
                      {mine ? t('groupDetail.addExpenseModal.you') : split.user.name || t('groupDetail.someone')}
                    </Text>
                    <AmountText
                      amount={split.amount}
                      variant="caption"
                      tone={mine ? (userPaid ? 'positive' : 'negative') : 'default'}
                      style={styles.bold}
                    />
                  </View>
                );
              })}
            </View>
            {item.canManage && (
              <View style={styles.actions}>
                <Button
                  testID={`feed-expense-edit-${item.id}`}
                  title={t('common.edit')}
                  variant="secondary"
                  size="sm"
                  icon={<Icon sf="pencil" md="edit" size={16} />}
                  onPress={() => onEdit(item)}
                />
                <Button
                  testID={`feed-expense-delete-${item.id}`}
                  title={t('common.delete')}
                  variant="dangerGhost"
                  size="sm"
                  icon={<Icon sf="trash" md="delete" size={16} color={colors.danger} />}
                  onPress={() => onDelete(item)}
                />
              </View>
            )}
          </>
        ) : undefined}
      </LedgerRow>
    </>
  );
});

type SettlementProps = LedgerPlace & {
  item: SettlementItem;
  // Called only when canUndo (Q31: the recorder, the payer, the receiver, or an admin for a guest's payment).
  onUndo: (item: SettlementItem) => void;
};

// A payment between two people: a ledger line on a light green band. Tapping it offers Undo when allowed.
export const SettlementRow = memo(function SettlementRow({ item, onUndo, date, showDate, newMonth }: SettlementProps) {
  const { t } = useLanguage();
  const { colors } = useTheme();
  const someone = t('groupDetail.someone');
  const text = t('mobile.feed.paid', { payer: item.payer.name || someone, receiver: item.receiver.name || someone });

  return (
    <>
      {newMonth && date ? <LedgerMonth label={date.monthLabel} /> : null}
      <LedgerRow
        testID={`feed-settlement-${item.id}`}
        pressTestID={`feed-settlement-undo-${item.id}`}
        payment
        date={date}
        showDate={showDate}
        title={text}
        titleAccessory={item.canUndo ? <Icon sf="arrow.uturn.backward" md="undo" size={14} color={colors.positive} /> : undefined}
        amount={<AmountText amount={item.amount} tone="positive" variant="bodyStrong" style={styles.amount} />}
        onPress={item.canUndo ? () => onUndo(item) : undefined}
        accessibilityLabel={`${text}, ${formatCurrency(item.amount)}`}
        accessibilityHint={item.canUndo ? t('groupDetail.undoPayment.button') : undefined}
      />
    </>
  );
});

const styles = StyleSheet.create({
  amount: { fontWeight: '700' },
  bold: { fontWeight: '700' },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.two },
  actions: { flexDirection: 'row', gap: Spacing.two },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.one,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: Radius.md,
  },
});
