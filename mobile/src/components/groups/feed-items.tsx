import { memo } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import type { GroupFeedItem, SoloFeedItem } from '@/api/types';
import { CategoryIcon } from '@/components/category-icon';
import { AmountText } from '@/components/ui/amount-text';
import { Button } from '@/components/ui/button';
import { Icon } from '@/components/ui/icon';
import { Text } from '@/components/ui/text';
import { useLanguage } from '@/i18n/language-context';
import { formatCurrency } from '@/lib/currency';
import { formatShortDate } from '@/lib/dates';
import { useTheme } from '@/theme/theme-context';
import { Radius, Spacing } from '@/theme/tokens';

type FeedItem = GroupFeedItem | SoloFeedItem;
type ExpenseItem = Extract<FeedItem, { kind: 'expense' }>;
type SettlementItem = Extract<FeedItem, { kind: 'settlement' }>;

type ExpenseProps = {
  item: ExpenseItem;
  viewerId: string;
  expanded: boolean;
  onToggle: (id: string) => void;
  // Shown only when the server says you may change it (canManage, Q33: the person who added it).
  onEdit: (item: ExpenseItem) => void;
  onDelete: (item: ExpenseItem) => void;
};

// The web's expense card (groups/[groupId]/page.tsx), with Q24's colours: what you owe is rose, not orange.
export const ExpenseCard = memo(function ExpenseCard({ item, viewerId, expanded, onToggle, onEdit, onDelete }: ExpenseProps) {
  const { t } = useLanguage();
  const { colors } = useTheme();
  const userShare = item.splits.find((split) => split.userId === viewerId)?.amount ?? 0;
  const userPaid = item.paidById === viewerId;
  const involved = userPaid || userShare > 0;
  const netLent = item.amount - userShare;
  const lent = netLent > 0.01;
  const tint = !involved ? colors.textMuted : userPaid ? colors.positive : colors.negative;
  const tintSoft = !involved ? colors.surfaceSunken : userPaid ? colors.positiveSoft : colors.negativeSoft;
  const payerLine = userPaid
    ? t('groupDetail.activity.youPaid')
    : t('groupDetail.activity.paidBy', { name: item.payer.name || t('groupDetail.someone') });

  return (
    <View
      testID={`feed-expense-${item.id}`}
      style={[styles.card, { backgroundColor: colors.surface, borderColor: colors.border }]}>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded }}
        accessibilityLabel={`${item.description}, ${payerLine}, ${t('groupDetail.activity.total', { amount: formatCurrency(item.amount) })}`}
        onPress={() => onToggle(item.id)}
        android_ripple={{ color: colors.border }}
        style={styles.main}>
        <View style={[styles.icon, { backgroundColor: tintSoft }]}>
          <CategoryIcon category={item.category} size={18} color={tint} />
        </View>
        <View style={styles.flex}>
          <Text variant="bodyStrong" numberOfLines={1}>
            {item.description}
          </Text>
          <Text variant="caption" tone="secondary" numberOfLines={1}>
            {`${payerLine} • ${t('groupDetail.activity.total', { amount: formatCurrency(item.amount) })}`}
          </Text>
        </View>
        <View style={styles.trailing}>
          {involved ? (
            <>
              {userPaid && !lent ? (
                <Text variant="bodyStrong" tone="positive">
                  {t('groupDetail.insights.settled')}
                </Text>
              ) : (
                <AmountText
                  amount={userPaid ? netLent : -userShare}
                  signed
                  tone={userPaid ? 'positive' : 'negative'}
                  variant="bodyStrong"
                />
              )}
              <Text variant="label" tone={userPaid ? 'positive' : 'negative'}>
                {userPaid
                  ? lent
                    ? t('groupDetail.activity.youLent')
                    : t('groupDetail.activity.settled')
                  : t('groupDetail.activity.youOwe')}
              </Text>
            </>
          ) : (
            <AmountText amount={item.amount} tone="muted" variant="bodyStrong" />
          )}
          <Text variant="caption" tone="muted">
            {formatShortDate(item.transactionDate, t, { utc: true })}
          </Text>
        </View>
      </Pressable>
      {expanded && (
        <View style={[styles.splits, { borderTopColor: colors.border }]}>
          <Text variant="label" tone="secondary">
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
                    {
                      backgroundColor: mine ? (userPaid ? colors.positiveSoft : colors.negativeSoft) : colors.surfaceSunken,
                      borderColor: colors.border,
                    },
                  ]}>
                  <Text variant="caption" tone={mine ? (userPaid ? 'positive' : 'negative') : 'secondary'}>
                    {mine ? t('groupDetail.addExpenseModal.you') : split.user.name || t('groupDetail.someone')}
                  </Text>
                  <AmountText
                    amount={split.amount}
                    variant="caption"
                    tone={mine ? (userPaid ? 'positive' : 'negative') : 'default'}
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
        </View>
      )}
    </View>
  );
});

type SettlementProps = {
  item: SettlementItem;
  // Called only when canUndo (Q31: the recorder, the payer, the receiver, or an admin for a guest's payment).
  onUndo: (item: SettlementItem) => void;
};

export const SettlementPill = memo(function SettlementPill({ item, onUndo }: SettlementProps) {
  const { t } = useLanguage();
  const { colors } = useTheme();
  const someone = t('groupDetail.someone');
  const text = t('mobile.feed.paid', { payer: item.payer.name || someone, receiver: item.receiver.name || someone });

  return (
    <View testID={`feed-settlement-${item.id}`} style={styles.pillRow}>
      <Pressable
        testID={`feed-settlement-undo-${item.id}`}
        disabled={!item.canUndo}
        accessibilityRole={item.canUndo ? 'button' : undefined}
        accessibilityLabel={`${text}, ${formatCurrency(item.amount)}`}
        accessibilityHint={item.canUndo ? t('groupDetail.undoPayment.button') : undefined}
        onPress={() => onUndo(item)}
        android_ripple={item.canUndo ? { color: colors.border } : undefined}
        style={[styles.pill, { backgroundColor: colors.surface, borderColor: colors.border }]}>
        <View style={[styles.check, { backgroundColor: colors.positiveStrong }]}>
          <Icon sf="checkmark" md="check" size={12} color={colors.onPrimary} />
        </View>
        <Text variant="caption" style={styles.pillText} numberOfLines={2}>
          {text}
        </Text>
        <AmountText amount={item.amount} tone="positive" variant="caption" />
        <Text variant="caption" tone="muted">
          {formatShortDate(item.createdAt, t)}
        </Text>
        {item.canUndo && <Icon sf="arrow.uturn.backward" md="undo" size={14} color={colors.textMuted} />}
      </Pressable>
    </View>
  );
});

const styles = StyleSheet.create({
  flex: { flex: 1 },
  card: { borderRadius: Radius.lg, borderWidth: StyleSheet.hairlineWidth, overflow: 'hidden' },
  main: { flexDirection: 'row', alignItems: 'center', gap: Spacing.three, padding: Spacing.three },
  icon: { width: 40, height: 40, borderRadius: Radius.md, alignItems: 'center', justifyContent: 'center' },
  trailing: { alignItems: 'flex-end', gap: Spacing.half },
  splits: { borderTopWidth: StyleSheet.hairlineWidth, padding: Spacing.three, gap: Spacing.two },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.two },
  actions: { flexDirection: 'row', justifyContent: 'flex-end', gap: Spacing.two },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.one,
    paddingHorizontal: Spacing.two,
    paddingVertical: Spacing.one,
    borderRadius: Radius.md,
    borderWidth: StyleSheet.hairlineWidth,
  },
  pillRow: { alignItems: 'center' },
  pill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
    maxWidth: '100%',
    paddingHorizontal: Spacing.three,
    paddingVertical: Spacing.two,
    borderRadius: Radius.md,
    borderWidth: StyleSheet.hairlineWidth,
  },
  check: { width: 18, height: 18, borderRadius: Radius.pill, alignItems: 'center', justifyContent: 'center' },
  pillText: { flexShrink: 1, fontWeight: '700' },
});
