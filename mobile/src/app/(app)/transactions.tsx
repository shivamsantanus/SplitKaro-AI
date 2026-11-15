import { Stack, useLocalSearchParams } from 'expo-router';
import { useMemo, useState } from 'react';
import { FlatList, RefreshControl, StyleSheet, View } from 'react-native';

import type { TransactionType } from '@/api/types';
import { currentMonth, IncludeGroupSwitch, MonthStepper, type MonthValue } from '@/components/personal/month-stepper';
import { TransactionRow } from '@/components/personal/transaction-row';
import { Banner } from '@/components/ui/banner';
import { EmptyState } from '@/components/ui/empty-state';
import { ErrorState } from '@/components/ui/error-state';
import { withLedgerDates } from '@/components/ui/ledger';
import { Segmented } from '@/components/ui/segmented';
import { Skeleton } from '@/components/ui/skeleton';
import { Text } from '@/components/ui/text';
import { usePersonalTransactions } from '@/hooks/queries/use-personal';
import { useOnline } from '@/hooks/use-online';
import { usePullRefresh } from '@/hooks/use-pull-refresh';
import { useLanguage } from '@/i18n/language-context';
import { ledgerDate } from '@/lib/dates';
import { useIncludeGroup } from '@/preferences/include-group';
import { useTheme } from '@/theme/theme-context';
import { Gutter, Radius, Spacing } from '@/theme/tokens';

type Filter = 'ALL' | TransactionType;

// A month number and year from the route, or the current month when they are missing or out of range.
function startPeriod(month: unknown, year: unknown): MonthValue {
  const now = currentMonth();
  const m = Number(month);
  const y = Number(year);
  if (!Number.isInteger(m) || m < 1 || m > 12 || !Number.isInteger(y) || y < 2000) return now;
  if (y > now.year || (y === now.year && m > now.month)) return now;
  return { month: m, year: y };
}

// /transactions?month&year: the web's All Transactions page. The list is one month, unpaged (API_CONTRACT §2.2F).
export default function TransactionsScreen() {
  const params = useLocalSearchParams<{ month?: string; year?: string }>();
  const { t } = useLanguage();
  const { colors } = useTheme();
  const online = useOnline();
  const [period, setPeriod] = useState(() => startPeriod(params.month, params.year));
  const [filter, setFilter] = useState<Filter>('ALL');
  const [includeGroup, setIncludeGroup] = useIncludeGroup();
  const list = usePersonalTransactions(period.month, period.year, filter === 'ALL' ? undefined : filter, includeGroup);
  const { refreshing, onRefresh } = usePullRefresh(() => list.refetch());
  const rows = useMemo(
    () => withLedgerDates(list.data ?? [], (txn) => ledgerDate(txn.transactionDate, t, { utc: true })),
    [list.data, t]
  );

  const header = (
    <View style={styles.header}>
      {!online && <Banner text={t('mobile.offline.banner')} />}
      <MonthStepper value={period} onChange={setPeriod} />
      <Segmented
        look="underline"
        testID="transactions-filter"
        value={filter}
        onChange={setFilter}
        options={[
          { value: 'ALL', label: t('personal.transactions.filter.all') },
          { value: 'INCOME', label: t('personal.transactions.filter.income') },
          { value: 'EXPENSE', label: t('personal.transactions.filter.expense') },
        ]}
      />
      {filter !== 'INCOME' && <IncludeGroupSwitch value={includeGroup} onChange={setIncludeGroup} />}
      {list.data && (
        <Text variant="label" tone="secondary" testID="transactions-count">
          {t('personal.transactions.count', { count: list.data.length })}
        </Text>
      )}
    </View>
  );

  const empty = list.isError ? (
    <ErrorState error={list.error} onRetry={() => list.refetch()} testID="transactions-error" />
  ) : list.data ? (
    <EmptyState
      title={t('personal.transactions.empty.title')}
      description={t('personal.transactions.empty.description')}
      testID="transactions-empty"
    />
  ) : (
    <View style={styles.header} accessibilityLabel={t('common.loading')}>
      {[0, 1, 2, 3].map((key) => (
        <Skeleton key={key} height={64} radius={Radius.lg} />
      ))}
    </View>
  );

  return (
    <>
      <Stack.Screen options={{ title: t('personal.transactions.title') }} />
      <FlatList
        testID="transactions-screen"
        style={{ backgroundColor: colors.background }}
        data={rows}
        keyExtractor={(row) => row.item.id}
        renderItem={({ item: row }) => <TransactionRow txn={row.item} date={row.date} showDate={row.showDate} />}
        ListHeaderComponent={header}
        ListEmptyComponent={empty}
        contentContainerStyle={styles.content}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={onRefresh}
            tintColor={colors.primary}
            colors={[colors.primary]}
            progressBackgroundColor={colors.surface}
          />
        }
      />
    </>
  );
}

const styles = StyleSheet.create({
  content: { paddingHorizontal: Gutter, paddingTop: Spacing.three, paddingBottom: Spacing.six, flexGrow: 1 },
  header: { gap: Spacing.three, marginBottom: Spacing.two },
});
