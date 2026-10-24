import { router } from 'expo-router';
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import type { AnalyticsOverview, GroupActivityItem, PersonalTransaction } from '@/api/types';
import { CategoryIcon } from '@/components/category-icon';
import { AmountText } from '@/components/ui/amount-text';
import { Banner } from '@/components/ui/banner';
import { Card } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { ErrorState } from '@/components/ui/error-state';
import { Icon } from '@/components/ui/icon';
import { Screen } from '@/components/ui/screen';
import { Segmented } from '@/components/ui/segmented';
import { Skeleton } from '@/components/ui/skeleton';
import { Text } from '@/components/ui/text';
import { useOverview } from '@/hooks/queries/use-analytics';
import { useMe } from '@/hooks/queries/use-me';
import { useOnline } from '@/hooks/use-online';
import { useLanguage } from '@/i18n/language-context';
import { formatCurrency } from '@/lib/currency';
import { formatDate, formatMonthYear } from '@/lib/dates';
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
    <Screen edges={['top']} onRefresh={() => Promise.all([overview.refetch(), me.refetch()])} testID="home-screen">
      <View style={styles.heading}>
        <Text variant="title">{t('dashboard.greeting', { name: firstName })}</Text>
        <Text tone="secondary">
          {t('dashboard.subtitle', { month: formatMonthYear(now.getMonth() + 1, now.getFullYear(), t) })}
        </Text>
      </View>

      {!online && <Banner text={t('mobile.offline.banner')} />}

      {overview.data ? (
        <Overview overview={overview.data} />
      ) : overview.isError ? (
        <ErrorState testID="home-error" error={overview.error} onRetry={() => overview.refetch()} />
      ) : (
        <OverviewSkeleton />
      )}
    </Screen>
  );
}

function Overview({ overview }: { overview: AnalyticsOverview }) {
  const { t } = useLanguage();
  const { colors } = useTheme();
  const { personal, groups } = overview;
  const [view, setView] = useState<ActivityView>('personal');

  return (
    <>
      <View style={styles.statsRow}>
        <Card
          style={styles.stat}
          onPress={() => router.navigate('/personal')}
          accessibilityLabel={t('personal.stats.net')}
          testID="home-net">
          <View style={styles.statHead}>
            <View style={[styles.statIcon, { backgroundColor: colors.primarySoft }]}>
              <Icon sf="wallet.bifold" md="account_balance_wallet" size={16} color={colors.primaryText} />
            </View>
            <Text variant="label" tone="secondary" style={styles.flex} numberOfLines={2}>
              {t('personal.stats.net')}
            </Text>
          </View>
          {/* Zero counts as savings here, as on the web: "+₹0" in emerald. */}
          <Text variant="amount" tone={personal.netMonthly >= 0 ? 'positive' : 'negative'} numberOfLines={1} adjustsFontSizeToFit>
            {`${personal.netMonthly >= 0 ? '+' : '−'}${formatCurrency(Math.abs(personal.netMonthly))}`}
          </Text>
          <Text variant="caption" tone="secondary">
            {`${Math.round(personal.savingsRate * 100)}% · ${t('personal.stats.savingsRate')}`}
          </Text>
          {/* Q14: the overview leaves group shares out (unlike the Personal tab's default), so say so. */}
          <Text variant="caption" tone="muted" testID="home-net-scope">
            {t('mobile.personal.personalOnly')}
          </Text>
        </Card>

        <Card
          style={styles.stat}
          onPress={() => router.navigate('/groups')}
          accessibilityLabel={t('dashboard.groupTotal')}
          testID="home-group-total">
          <View style={styles.statHead}>
            <View style={[styles.statIcon, { backgroundColor: colors.positiveSoft }]}>
              <Icon sf="person.2" md="handshake" size={16} color={colors.positive} />
            </View>
            <Text variant="label" tone="secondary" style={styles.flex} numberOfLines={2}>
              {t('dashboard.groupTotal')}
            </Text>
          </View>
          <AmountText amount={groups.totalPaid} numberOfLines={1} adjustsFontSizeToFit />
          <Text variant="caption" tone="secondary">
            {t('dashboard.groupExpenses', { count: groups.expenseCount })}
          </Text>
        </Card>
      </View>

      <Card testID="home-activity">
        <View style={styles.activityHead}>
          <View style={styles.flex}>
            <Text variant="label" tone="secondary">
              {t('dashboard.recentActivity')}
            </Text>
            <Text variant="caption" tone="secondary">
              {t('dashboard.recentDescription')}
            </Text>
          </View>
          <Text
            variant="label"
            tone="primary"
            accessibilityRole="link"
            onPress={() => router.navigate(view === 'personal' ? '/personal' : '/groups')}
            style={styles.viewAll}>
            {t('dashboard.viewAll')}
          </Text>
        </View>
        <Segmented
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
            personal.recentTransactions.map((txn) => <PersonalRow key={txn.id} txn={txn} />)
          ) : (
            <EmptyState title={t('dashboard.empty.personal')} description={t('dashboard.empty.personalDescription')} />
          )
        ) : groups.recentActivity.length > 0 ? (
          groups.recentActivity.map((item) => <GroupRow key={`${item.type}-${item.id}`} item={item} />)
        ) : (
          <EmptyState title={t('dashboard.empty.groups')} description={t('dashboard.empty.groupsDescription')} />
        )}
      </Card>
    </>
  );
}

function PersonalRow({ txn }: { txn: PersonalTransaction }) {
  const { t } = useLanguage();
  const { colors } = useTheme();
  const income = txn.type === 'INCOME';
  return (
    <View style={[styles.row, { backgroundColor: colors.surfaceMuted, borderColor: colors.border }]}>
      <View style={[styles.rowIcon, { backgroundColor: colors.surface }]}>
        <CategoryIcon category={txn.category} type={txn.type} size={16} color={income ? colors.positive : colors.primaryText} />
      </View>
      <View style={styles.flex}>
        <Text variant="bodyStrong" numberOfLines={1}>
          {txn.description}
        </Text>
        <Text variant="caption" tone="secondary">
          {formatDate(txn.transactionDate, t, { utc: true })}
        </Text>
      </View>
      <AmountText amount={txn.amount} variant="bodyStrong" tone={income ? 'positive' : 'default'} />
    </View>
  );
}

function GroupRow({ item }: { item: GroupActivityItem }) {
  const { t } = useLanguage();
  const { colors } = useTheme();
  const expense = item.type === 'EXPENSE';
  const someone = t('groupDetail.someone');
  const title = expense
    ? item.description
    : t('mobile.feed.paid', { payer: item.payer.name || someone, receiver: item.receiver.name || someone });
  const groupName = item.group?.name || t('mobile.dashboard.groupFallback');

  return (
    <View style={[styles.row, { backgroundColor: colors.surfaceMuted, borderColor: colors.border }]}>
      <View style={[styles.rowIcon, { backgroundColor: expense ? colors.surface : colors.positiveSoft }]}>
        {expense ? (
          <CategoryIcon category={item.category} size={16} color={colors.primaryText} />
        ) : (
          <Icon sf="hands.clap" md="handshake" size={16} color={colors.positive} />
        )}
      </View>
      <View style={styles.flex}>
        <Text variant="bodyStrong" numberOfLines={1}>
          {title}
        </Text>
        <Text variant="caption" tone="secondary" numberOfLines={1}>
          {`${groupName} • ${formatDate(item.createdAt, t)}`}
        </Text>
      </View>
      <AmountText amount={item.amount} variant="bodyStrong" />
    </View>
  );
}

function OverviewSkeleton() {
  const { t } = useLanguage();
  return (
    <View accessibilityLabel={t('dashboard.loading')} style={styles.skeleton} testID="home-loading">
      <View style={styles.statsRow}>
        <View style={styles.stat}>
          <Skeleton height={112} radius={Radius.card} />
        </View>
        <View style={styles.stat}>
          <Skeleton height={112} radius={Radius.card} />
        </View>
      </View>
      <Skeleton height={280} radius={Radius.card} />
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  heading: { gap: Spacing.half },
  statsRow: { flexDirection: 'row', gap: Spacing.three },
  stat: { flex: 1 },
  statHead: { flexDirection: 'row', alignItems: 'center', gap: Spacing.two },
  statIcon: { width: 36, height: 36, borderRadius: Radius.md, alignItems: 'center', justifyContent: 'center' },
  activityHead: { flexDirection: 'row', alignItems: 'flex-start', gap: Spacing.two },
  viewAll: { paddingVertical: Spacing.one },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.three,
    padding: Spacing.three,
    borderRadius: Radius.lg,
    borderWidth: StyleSheet.hairlineWidth,
  },
  rowIcon: { width: 40, height: 40, borderRadius: Radius.lg, alignItems: 'center', justifyContent: 'center' },
  skeleton: { gap: Spacing.three },
});
