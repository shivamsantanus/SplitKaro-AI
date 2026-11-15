import { router } from 'expo-router';
import { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import type { AnalyticsOverview, GroupActivityItem, PersonalTransaction } from '@/api/types';
import { AmountText } from '@/components/ui/amount-text';
import { Avatar } from '@/components/ui/avatar';
import { Banner } from '@/components/ui/banner';
import { EmptyState } from '@/components/ui/empty-state';
import { ErrorState } from '@/components/ui/error-state';
import { InkChip, InkHeader, InkSheet, InkTile } from '@/components/ui/ink';
import { LedgerRow, withLedgerDates } from '@/components/ui/ledger';
import { LinkButton } from '@/components/ui/link-button';
import { Screen } from '@/components/ui/screen';
import { Segmented } from '@/components/ui/segmented';
import { Skeleton } from '@/components/ui/skeleton';
import { Text } from '@/components/ui/text';
import { useOverview } from '@/hooks/queries/use-analytics';
import { useMe } from '@/hooks/queries/use-me';
import { useOnline } from '@/hooks/use-online';
import { useLanguage } from '@/i18n/language-context';
import { categoryLabelKey } from '@/lib/categories';
import { formatCurrency } from '@/lib/currency';
import { formatMonthYear, ledgerDate } from '@/lib/dates';
import { useTheme } from '@/theme/theme-context';
import { Radius, Spacing } from '@/theme/tokens';

type ActivityView = 'personal' | 'groups';

export default function HomeScreen() {
  const { t } = useLanguage();
  const online = useOnline();
  const me = useMe();
  const overview = useOverview();
  const now = new Date();
  const firstName = me.data?.name?.trim().split(/\s+/)[0] || t('mobile.dashboard.fallbackName');

  return (
    <Screen ink edges={['top']} padded={false} onRefresh={() => Promise.all([overview.refetch(), me.refetch()])} testID="home-screen">
      <InkHeader>
        <View style={styles.greeting}>
          <View style={styles.flex}>
            <Text tone="onInkSecondary">{t('dashboard.greeting', { name: firstName })}</Text>
            <Text variant="title" tone="onInk">
              {formatMonthYear(now.getMonth() + 1, now.getFullYear(), t)}
            </Text>
          </View>
          <Avatar name={me.data?.name} size={44} />
        </View>
        {overview.data ? <OverviewHeader overview={overview.data} /> : overview.isError ? null : <HeaderSkeleton />}
      </InkHeader>

      <InkSheet>
        {!online && <Banner text={t('mobile.offline.banner')} />}
        {overview.data ? (
          <RecentActivity overview={overview.data} />
        ) : overview.isError ? (
          <ErrorState testID="home-error" error={overview.error} onRetry={() => overview.refetch()} />
        ) : (
          <View accessibilityLabel={t('dashboard.loading')} style={styles.skeleton} testID="home-loading">
            {[0, 1, 2, 3].map((key) => (
              <Skeleton key={key} height={48} radius={Radius.md} />
            ))}
          </View>
        )}
      </InkSheet>
    </Screen>
  );
}

function OverviewHeader({ overview }: { overview: AnalyticsOverview }) {
  const { t } = useLanguage();
  const { personal, groups } = overview;
  const saved = personal.netMonthly >= 0;
  // Zero counts as savings here, as on the web: "+₹0" in emerald.
  const net = `${saved ? '+' : '−'}${formatCurrency(Math.abs(personal.netMonthly))}`;

  return (
    <>
      <Pressable
        testID="home-net"
        accessibilityRole="button"
        accessibilityLabel={`${t('personal.stats.net')}, ${net.replace('−', '-')}`}
        onPress={() => router.navigate('/personal')}>
        <Text variant="label" tone="onInkSecondary">
          {t('personal.stats.net')}
        </Text>
        <Text variant="hero" tone={saved ? 'inkPositive' : 'inkNegative'} numberOfLines={1} adjustsFontSizeToFit>
          {net}
        </Text>
      </Pressable>
      <InkChip text={`${Math.round(personal.savingsRate * 100)}% · ${t('personal.stats.savingsRate')}`} />
      {/* Q14: the overview leaves group shares out (unlike the Personal tab's default), so say so. */}
      <Text variant="caption" tone="onInkSecondary" testID="home-net-scope">
        {t('mobile.personal.personalOnly')}
      </Text>
      <InkTile
        testID="home-group-total"
        label={t('dashboard.groupTotal')}
        value={formatCurrency(groups.totalPaid)}
        note={t('dashboard.groupExpenses', { count: groups.expenseCount })}
        onPress={() => router.navigate('/groups')}
      />
    </>
  );
}

function HeaderSkeleton() {
  const { colors } = useTheme();
  return (
    <View style={styles.skeleton}>
      <Skeleton width={120} height={14} color={colors.inkTile} />
      <Skeleton width={220} height={48} radius={Radius.md} color={colors.inkTile} />
      <Skeleton height={72} radius={Radius.lg} color={colors.inkTile} />
    </View>
  );
}

function RecentActivity({ overview }: { overview: AnalyticsOverview }) {
  const { t } = useLanguage();
  const [view, setView] = useState<ActivityView>('personal');
  const { personal, groups } = overview;

  return (
    <View testID="home-activity" style={styles.section}>
      <View style={styles.sectionHead}>
        <Text variant="heading" style={styles.flex}>
          {t('dashboard.recentActivity')}
        </Text>
        <LinkButton title={t('dashboard.viewAll')} onPress={() => router.navigate(view === 'personal' ? '/personal' : '/groups')} />
      </View>
      <Segmented
        look="underline"
        testID="home-activity-view"
        value={view}
        onChange={setView}
        options={[
          { value: 'personal', label: t('nav.personal') },
          { value: 'groups', label: t('nav.groups') },
        ]}
      />
      {view === 'personal' ? (
        personal.recentTransactions.length > 0 ? (
          <View>
            {withLedgerDates(personal.recentTransactions, (txn) => ledgerDate(txn.transactionDate, t, { utc: true })).map((row) => (
              <PersonalRow key={row.item.id} txn={row.item} date={row.date} showDate={row.showDate} />
            ))}
          </View>
        ) : (
          <EmptyState title={t('dashboard.empty.personal')} description={t('dashboard.empty.personalDescription')} />
        )
      ) : groups.recentActivity.length > 0 ? (
        <View>
          {withLedgerDates(groups.recentActivity, (item) => ledgerDate(item.createdAt, t)).map((row) => (
            <GroupRow key={`${row.item.type}-${row.item.id}`} item={row.item} date={row.date} showDate={row.showDate} />
          ))}
        </View>
      ) : (
        <EmptyState title={t('dashboard.empty.groups')} description={t('dashboard.empty.groupsDescription')} />
      )}
    </View>
  );
}

type RowDate = Pick<ReturnType<typeof withLedgerDates>[number], 'date' | 'showDate'>;

function PersonalRow({ txn, date, showDate }: { txn: PersonalTransaction } & RowDate) {
  const { t } = useLanguage();
  const income = txn.type === 'INCOME';
  const amount = `${income ? '+' : ''}${formatCurrency(txn.amount)}`;
  return (
    <LedgerRow
      date={date}
      showDate={showDate}
      title={txn.description}
      subtitle={t(categoryLabelKey(txn.category))}
      accessibilityLabel={`${txn.description}, ${date ? `${date.day} ${date.month}` : ''}, ${amount}`}
      amount={
        <Text variant="bodyStrong" tone={income ? 'positive' : 'default'} style={styles.amount}>
          {amount}
        </Text>
      }
    />
  );
}

function GroupRow({ item, date, showDate }: { item: GroupActivityItem } & RowDate) {
  const { t } = useLanguage();
  const expense = item.type === 'EXPENSE';
  const someone = t('groupDetail.someone');
  const title = expense
    ? item.description
    : t('mobile.feed.paid', { payer: item.payer.name || someone, receiver: item.receiver.name || someone });
  const groupName = item.group?.name || t('mobile.dashboard.groupFallback');

  return (
    <LedgerRow
      date={date}
      showDate={showDate}
      payment={!expense}
      title={title}
      subtitle={groupName}
      accessibilityLabel={`${title}, ${groupName}, ${formatCurrency(item.amount)}`}
      amount={<AmountText amount={item.amount} variant="bodyStrong" tone={expense ? 'default' : 'positive'} />}
    />
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  greeting: { flexDirection: 'row', alignItems: 'center', gap: Spacing.three },
  section: { gap: Spacing.two },
  sectionHead: { flexDirection: 'row', alignItems: 'center', gap: Spacing.two },
  amount: { fontWeight: '700' },
  skeleton: { gap: Spacing.three },
});
