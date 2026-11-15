import { router } from 'expo-router';
import { useState } from 'react';
import { Alert, StyleSheet, View } from 'react-native';

import { errorMessage } from '@/api/error-message';
import type { PersonalTransactionListItem } from '@/api/types';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Icon } from '@/components/ui/icon';
import { LedgerMonth, LedgerRow } from '@/components/ui/ledger';
import { Text } from '@/components/ui/text';
import { useDeletePersonalTransaction } from '@/hooks/mutations/use-personal-mutations';
import { useLanguage } from '@/i18n/language-context';
import { categoryLabelKey } from '@/lib/categories';
import { formatCurrency } from '@/lib/currency';
import type { LedgerDate } from '@/lib/dates';
import { useTheme } from '@/theme/theme-context';
import { Spacing } from '@/theme/tokens';

type Props = {
  txn: PersonalTransactionListItem;
  date: LedgerDate | null;
  showDate: boolean;
  newMonth?: boolean;
};

// One personal ledger line. Tapping your own row shows Edit and Delete; a row derived from a group expense is
// read-only and opens its group instead (API_CONTRACT §2.2F).
export function TransactionRow({ txn, date, showDate, newMonth = false }: Props) {
  const { t } = useLanguage();
  const { colors } = useTheme();
  const { mutate: remove, isPending } = useDeletePersonalTransaction();
  const [open, setOpen] = useState(false);
  const income = txn.type === 'INCOME';
  const fromGroup = txn.source === 'group';
  const amount = `${income ? '+' : ''}${formatCurrency(txn.amount)}`;
  const subtitle = fromGroup ? txn.groupName : t(categoryLabelKey(txn.category));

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
    <>
      {newMonth && date ? <LedgerMonth label={date.monthLabel} /> : null}
      <LedgerRow
        testID={`txn-${txn.id}`}
        pressTestID={fromGroup ? `txn-view-${txn.id}` : `txn-open-${txn.id}`}
        date={date}
        showDate={showDate}
        title={txn.description}
        titleAccessory={fromGroup ? <Badge label={t('personal.includeGroup.badge')} tone="primary" /> : undefined}
        subtitle={subtitle}
        amount={
          <Text variant="bodyStrong" tone={income ? 'positive' : 'default'} style={styles.amount}>
            {amount}
          </Text>
        }
        note={fromGroup ? t('personal.includeGroup.viewInGroup') : undefined}
        noteTone="primary"
        onPress={
          fromGroup
            ? () => router.push({ pathname: '/group/[groupId]', params: { groupId: txn.groupId } })
            : () => setOpen((value) => !value)
        }
        accessibilityState={fromGroup ? undefined : { expanded: open }}
        accessibilityLabel={`${txn.description}, ${subtitle}, ${amount}`}
        accessibilityHint={fromGroup ? t('personal.includeGroup.viewInGroup') : undefined}>
        {open && !fromGroup ? (
          <View style={styles.actions}>
            <Button
              testID={`txn-edit-${txn.id}`}
              title={t('common.edit')}
              variant="secondary"
              size="sm"
              icon={<Icon sf="pencil" md="edit" size={16} />}
              onPress={() => router.push({ pathname: '/transaction', params: { id: txn.id } })}
            />
            <Button
              testID={`txn-delete-${txn.id}`}
              title={t('common.delete')}
              variant="dangerGhost"
              size="sm"
              loading={isPending}
              icon={<Icon sf="trash" md="delete" size={16} color={colors.danger} />}
              onPress={confirmDelete}
            />
          </View>
        ) : undefined}
      </LedgerRow>
    </>
  );
}

const styles = StyleSheet.create({
  amount: { fontWeight: '700' },
  actions: { flexDirection: 'row', gap: Spacing.two },
});
