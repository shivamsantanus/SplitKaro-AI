import { router } from 'expo-router';
import { Alert, Pressable, StyleSheet, View } from 'react-native';

import { errorMessage } from '@/api/error-message';
import type { PersonalTransactionListItem } from '@/api/types';
import { CategoryIcon } from '@/components/category-icon';
import { AmountText } from '@/components/ui/amount-text';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Icon } from '@/components/ui/icon';
import { Text } from '@/components/ui/text';
import { useDeletePersonalTransaction } from '@/hooks/mutations/use-personal-mutations';
import { useLanguage } from '@/i18n/language-context';
import { formatDate } from '@/lib/dates';
import { useTheme } from '@/theme/theme-context';
import { Radius, Spacing } from '@/theme/tokens';

// One personal row. Your own rows can be edited and deleted; a row derived from a group expense is read-only and
// links to its group instead (API_CONTRACT §2.2F).
export function TransactionRow({ txn }: { txn: PersonalTransactionListItem }) {
  const { t } = useLanguage();
  const { colors } = useTheme();
  const { mutate: remove, isPending } = useDeletePersonalTransaction();
  const income = txn.type === 'INCOME';

  const confirmDelete = () =>
    Alert.alert(t('personal.deleteModal.title'), t('personal.deleteModal.description', { description: txn.description }), [
      { text: t('common.cancel'), style: 'cancel' },
      {
        text: t('common.delete'),
        style: 'destructive',
        onPress: () =>
          remove(txn.id, { onError: (error) => Alert.alert(t('personal.deleteModal.title'), errorMessage(error, t)) }),
      },
    ]);

  return (
    <View style={[styles.row, { backgroundColor: colors.surfaceMuted, borderColor: colors.border }]} testID={`txn-${txn.id}`}>
      <View style={[styles.icon, { backgroundColor: colors.surface }]}>
        <CategoryIcon category={txn.category} type={txn.type} size={16} color={income ? colors.positive : colors.primaryText} />
      </View>
      <View style={styles.flex}>
        <View style={styles.titleRow}>
          <Text variant="bodyStrong" numberOfLines={1} style={styles.shrink}>
            {txn.description}
          </Text>
          {txn.source === 'group' && <Badge label={t('personal.includeGroup.badge')} tone="primary" />}
        </View>
        <Text variant="caption" tone="secondary" numberOfLines={1}>
          {txn.source === 'group'
            ? `${txn.groupName} • ${formatDate(txn.transactionDate, t, { utc: true })}`
            : formatDate(txn.transactionDate, t, { utc: true })}
        </Text>
      </View>
      <View style={styles.trailing}>
        <AmountText amount={txn.amount} variant="bodyStrong" tone={income ? 'positive' : 'default'} />
        {txn.source === 'group' ? (
          <Button
            testID={`txn-view-${txn.id}`}
            title={t('personal.includeGroup.viewInGroup')}
            size="sm"
            variant="ghost"
            onPress={() => router.push({ pathname: '/group/[groupId]', params: { groupId: txn.groupId } })}
          />
        ) : (
          <View style={styles.actions}>
            <Pressable
              testID={`txn-edit-${txn.id}`}
              accessibilityRole="button"
              accessibilityLabel={t('personal.editEntry', { description: txn.description })}
              hitSlop={6}
              onPress={() => router.push({ pathname: '/transaction', params: { id: txn.id } })}>
              <Icon sf="pencil" md="edit" size={18} color={colors.textSecondary} />
            </Pressable>
            <Pressable
              testID={`txn-delete-${txn.id}`}
              accessibilityRole="button"
              accessibilityLabel={t('personal.deleteEntry', { description: txn.description })}
              accessibilityState={{ busy: isPending }}
              disabled={isPending}
              hitSlop={6}
              onPress={confirmDelete}>
              <Icon sf="trash" md="delete" size={18} color={colors.danger} />
            </Pressable>
          </View>
        )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  shrink: { flexShrink: 1 },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.three,
    padding: Spacing.three,
    borderRadius: Radius.lg,
    borderWidth: StyleSheet.hairlineWidth,
  },
  icon: { width: 40, height: 40, borderRadius: Radius.lg, alignItems: 'center', justifyContent: 'center' },
  titleRow: { flexDirection: 'row', alignItems: 'center', gap: Spacing.one },
  trailing: { alignItems: 'flex-end', gap: Spacing.one },
  actions: { flexDirection: 'row', gap: Spacing.three },
});
