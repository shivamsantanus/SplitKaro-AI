import { router, useLocalSearchParams } from 'expo-router';
import { useQueryClient } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import { FlatList, RefreshControl, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import type { GroupSummary } from '@/api/types';
import { CategoryIcon } from '@/components/category-icon';
import { ActivityList } from '@/components/groups/activity-list';
import { PeopleList } from '@/components/groups/people-list';
import { AmountText } from '@/components/ui/amount-text';
import { Badge } from '@/components/ui/badge';
import { Banner } from '@/components/ui/banner';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Chip } from '@/components/ui/chip';
import { EmptyState } from '@/components/ui/empty-state';
import { ErrorState } from '@/components/ui/error-state';
import { Icon } from '@/components/ui/icon';
import { Segmented } from '@/components/ui/segmented';
import { Skeleton } from '@/components/ui/skeleton';
import { Text } from '@/components/ui/text';
import { useGroupAnalytics } from '@/hooks/queries/use-analytics';
import { useGroups } from '@/hooks/queries/use-groups';
import { useMe } from '@/hooks/queries/use-me';
import { useOnline } from '@/hooks/use-online';
import { usePullRefresh } from '@/hooks/use-pull-refresh';
import { useLanguage } from '@/i18n/language-context';
import { categoryLabelKey } from '@/lib/categories';
import { formatAmount, formatCurrency, isSettled, roundCurrencyAmount } from '@/lib/currency';
import { groupDisplayName } from '@/lib/groups';
import { queryKeys } from '@/query/query-keys';
import { useTheme } from '@/theme/theme-context';
import { Radius, Spacing } from '@/theme/tokens';

type Segment = 'groups' | 'activity' | 'people';

export default function GroupsScreen() {
  const { t } = useLanguage();
  const { colors } = useTheme();
  const online = useOnline();
  const me = useMe();
  // The Me tab can open People directly (balances blocking account deletion); `at` is new on every such tap,
  // so a second tap still switches back to People after the user moved to another segment.
  const { segment: requested, at } = useLocalSearchParams<{ segment?: string; at?: string }>();
  const [segment, setSegment] = useState<Segment>(requested === 'people' ? 'people' : 'groups');
  const [handledAt, setHandledAt] = useState(at);
  if (at !== handledAt) {
    setHandledAt(at);
    if (requested === 'people') setSegment('people');
  }
  const [showArchived, setShowArchived] = useState(false);
  const groups = useGroups(showArchived);
  const queryClient = useQueryClient();
  const { refreshing, onRefresh } = usePullRefresh(() =>
    Promise.all([
      groups.refetch(),
      segment === 'activity' && queryClient.refetchQueries({ queryKey: queryKeys.activities }),
      segment !== 'groups' && queryClient.refetchQueries({ queryKey: queryKeys.friends }),
    ])
  );

  // The server's order is undefined (API_CONTRACT §7 #25): real groups by name, Individual Payments last.
  const sorted = useMemo(
    () =>
      [...(groups.data ?? [])].sort((a, b) => {
        if (a.isSolo !== b.isSolo) return a.isSolo ? 1 : -1;
        return a.name.localeCompare(b.name);
      }),
    [groups.data]
  );

  const subtitle = {
    groups: t('groups.description'),
    activity: t('groups.recentActivity'),
    people: t('groups.owedDescription'),
  }[segment];

  const header = (
    <View style={styles.header}>
      <View style={styles.heading}>
        <Text variant="title">{t('groups.title')}</Text>
        <Text tone="secondary">{subtitle}</Text>
      </View>
      <Segmented
        testID="groups-segment"
        value={segment}
        onChange={setSegment}
        options={[
          { value: 'groups', label: t('nav.groups') },
          { value: 'activity', label: t('mobile.groups.activity') },
          { value: 'people', label: t('mobile.groups.people') },
        ]}
      />
      {!online && <Banner text={t('mobile.offline.banner')} />}
      {groups.data && <BalanceCard groups={groups.data} />}
      {segment === 'groups' && (
        <>
          <View style={styles.actions}>
            <View style={styles.flex}>
              <Button
                testID="groups-create"
                title={t('groups.createGroup')}
                size="sm"
                icon={<Icon sf="plus" md="add" size={16} color={colors.onPrimary} />}
                onPress={() => router.push('/new-group')}
              />
            </View>
            <View style={styles.flex}>
              <Button
                testID="groups-new-solo"
                title={t('soloExpenseModal.title')}
                size="sm"
                variant="secondary"
                onPress={() => router.push({ pathname: '/expense', params: { groupId: 'solo-transactions' } })}
              />
            </View>
          </View>
          <View style={styles.listHead}>
            <Text variant="label" tone="secondary">
              {t('groups.yourGroups')}
            </Text>
            <Chip
              testID="groups-archived-toggle"
              label={showArchived ? t('groups.archived') : t('groups.showArchived')}
              selected={showArchived}
              onPress={() => setShowArchived((value) => !value)}
            />
          </View>
        </>
      )}
      {segment === 'activity' && (
        <Text variant="label" tone="secondary">
          {t('groups.activity.title')}
        </Text>
      )}
      {segment === 'people' && (
        <Text variant="label" tone="secondary">
          {t('groups.people.title')}
        </Text>
      )}
    </View>
  );

  const refreshControl = (
    <RefreshControl
      refreshing={refreshing}
      onRefresh={onRefresh}
      tintColor={colors.primary}
      colors={[colors.primary]}
      progressBackgroundColor={colors.surface}
    />
  );

  const empty = groups.isError ? (
    <ErrorState testID="groups-error" error={groups.error} onRetry={() => groups.refetch()} />
  ) : groups.data ? (
    <EmptyState
      icon={<Icon sf="person.3" md="groups" size={32} color={colors.textMuted} />}
      title={t('groups.empty.title')}
      description={t('groups.empty.description')}
    />
  ) : (
    <View style={styles.list} accessibilityLabel={t('groups.loading')} testID="groups-loading">
      {[0, 1, 2].map((key) => (
        <Skeleton key={key} height={96} radius={Radius.lg} />
      ))}
    </View>
  );

  return (
    <SafeAreaView edges={['top']} style={[styles.flex, { backgroundColor: colors.background }]} testID="groups-screen">
      {segment === 'activity' ? (
        <ActivityList viewerId={me.data?.id} header={header} refreshControl={refreshControl} />
      ) : segment === 'people' ? (
        <PeopleList
          groups={groups.data}
          viewerId={me.data?.id ?? ''}
          viewerName={t('groupDetail.addExpenseModal.you')}
          header={header}
          refreshControl={refreshControl}
        />
      ) : (
        <FlatList
          data={sorted}
          keyExtractor={(group) => group.id}
          renderItem={({ item }) => <GroupCard group={item} />}
          ListHeaderComponent={header}
          ListEmptyComponent={empty}
          ListFooterComponent={groups.data && groups.data.length > 0 ? <SpendingOverview /> : undefined}
          ItemSeparatorComponent={Separator}
          contentContainerStyle={styles.content}
          refreshControl={refreshControl}
        />
      )}
    </SafeAreaView>
  );
}

function Separator() {
  return <View style={styles.separator} />;
}

// Sums whatever list is showing, archived included when that toggle is on, as the web does.
function BalanceCard({ groups }: { groups: GroupSummary[] }) {
  const { t } = useLanguage();
  const total = groups.reduce((sum, group) => sum + (group.yourBalance || 0), 0);
  const toCollect = groups.reduce((sum, group) => sum + (group.yourBalance > 0 ? group.yourBalance : 0), 0);
  const toPay = groups.reduce((sum, group) => sum + (group.yourBalance < 0 ? Math.abs(group.yourBalance) : 0), 0);
  const rounded = roundCurrencyAmount(total);
  const settled = isSettled(rounded);

  return (
    <Card testID="groups-balance">
      <View style={styles.balanceRow}>
        <View style={styles.flex}>
          <Text variant="heading" tone={settled ? 'default' : rounded > 0 ? 'positive' : 'negative'}>
            {rounded >= 0
              ? t('groups.youAreOwed', { amount: formatAmount(rounded) })
              : t('groups.youOwe', { amount: formatAmount(Math.abs(rounded)) })}
          </Text>
          <Text variant="caption" tone="secondary">
            {`${toCollect > 0 ? t('groups.toCollect', { amount: formatCurrency(toCollect) }) : t('groups.nothingToCollect')} • ${
              toPay > 0 ? t('groups.toPay', { amount: formatCurrency(toPay) }) : t('groups.nothingToPay')
            }`}
          </Text>
        </View>
        <Badge
          tone={settled ? 'neutral' : rounded > 0 ? 'positive' : 'negative'}
          label={settled ? t('groups.status.settled') : rounded > 0 ? t('groups.status.owed') : t('groups.status.youOwe')}
        />
      </View>
    </Card>
  );
}

function GroupCard({ group }: { group: GroupSummary }) {
  const { t } = useLanguage();
  const { colors } = useTheme();
  const balance = roundCurrencyAmount(group.yourBalance || 0);
  const settled = isSettled(balance);
  const name = groupDisplayName(group, t);
  const status = settled ? t('groups.settledUp') : balance > 0 ? t('groups.youAreOwedShort') : t('groups.youOweShort');

  return (
    <Card
      testID={`group-card-${group.id}`}
      onPress={() => router.push({ pathname: '/group/[groupId]', params: { groupId: group.id } })}
      accessibilityLabel={`${name}, ${status}`}>
      <View style={styles.cardTop}>
        <View style={styles.flex}>
          <Text variant="bodyStrong" numberOfLines={1}>
            {name}
          </Text>
          <Text variant="caption" tone="secondary">
            {t('groups.totalSpent', { amount: formatAmount(group.totalSpent) })}
          </Text>
        </View>
        {settled ? (
          <Badge tone="neutral" label={t('groups.status.settled')} />
        ) : (
          <AmountText amount={balance} tone="balance" signed variant="bodyStrong" />
        )}
      </View>
      <View style={styles.cardBottom}>
        <View style={styles.avatars}>
          {group.members.slice(0, 4).map((initial, index) => (
            <View key={index} style={[styles.initial, { backgroundColor: colors.surfaceSunken, borderColor: colors.surface }]}>
              <Text variant="label" style={styles.initialText}>
                {initial}
              </Text>
            </View>
          ))}
          {group.members.length > 4 && (
            <View style={[styles.initial, { backgroundColor: colors.borderStrong, borderColor: colors.surface }]}>
              <Text variant="label" tone="secondary" style={styles.initialText}>
                {`+${group.members.length - 4}`}
              </Text>
            </View>
          )}
        </View>
        <Text variant="label" tone={settled ? 'secondary' : balance > 0 ? 'positive' : 'negative'}>
          {status}
        </Text>
      </View>
    </Card>
  );
}

// Loaded only once opened, like the web's collapsible "Spending Overview".
function SpendingOverview() {
  const { t } = useLanguage();
  const { colors } = useTheme();
  const [open, setOpen] = useState(false);
  const analytics = useGroupAnalytics(open);
  const totalPaid = analytics.data?.totals.totalPaid ?? 0;

  return (
    <View style={styles.spending}>
      <Card
        onPress={() => setOpen((value) => !value)}
        accessibilityLabel={t('groups.spendingOverview')}
        testID="groups-spending-toggle">
        <View style={styles.toggleRow}>
          <Icon sf="chart.line.uptrend.xyaxis" md="trending_up" size={18} color={colors.primaryText} />
          <Text variant="bodyStrong" style={styles.flex}>
            {t('groups.spendingOverview')}
          </Text>
          <Icon sf={open ? 'chevron.up' : 'chevron.down'} md={open ? 'expand_less' : 'expand_more'} size={18} />
        </View>
      </Card>
      {open &&
        (analytics.isError ? (
          <ErrorState error={analytics.error} onRetry={() => analytics.refetch()} />
        ) : !analytics.data ? (
          <Skeleton height={160} radius={Radius.card} />
        ) : analytics.data.categoryBreakdown.length === 0 ? (
          <EmptyState title={t('groups.noSpendingData')} />
        ) : (
          <Card testID="groups-spending">
            <View style={styles.toggleRow}>
              <Text variant="label" tone="secondary" style={styles.flex}>
                {t('groups.byCategory')}
              </Text>
              <Text variant="label" tone="secondary">
                {t('groups.totalAmount', { amount: formatAmount(totalPaid) })}
              </Text>
            </View>
            {analytics.data.categoryBreakdown.map((item, index) => {
              const pct = totalPaid > 0 ? (item.amount / totalPaid) * 100 : 0;
              return (
                <View key={`${item.category}-${index}`} style={styles.bar}>
                  <View style={styles.toggleRow}>
                    <CategoryIcon category={item.category} size={14} color={colors.primaryText} />
                    <Text variant="caption" style={styles.flex} numberOfLines={1}>
                      {t(categoryLabelKey(item.category))}
                    </Text>
                    <AmountText amount={item.amount} variant="caption" />
                  </View>
                  <View style={[styles.track, { backgroundColor: colors.surfaceSunken }]}>
                    <View style={[styles.fill, { backgroundColor: colors.primary, width: `${Math.min(pct, 100)}%` }]} />
                  </View>
                </View>
              );
            })}
          </Card>
        ))}
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  content: { padding: Spacing.three, paddingBottom: Spacing.six, flexGrow: 1 },
  header: { gap: Spacing.three, marginBottom: Spacing.three },
  heading: { gap: Spacing.half },
  actions: { flexDirection: 'row', gap: Spacing.two },
  listHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  list: { gap: Spacing.two },
  separator: { height: Spacing.two },
  balanceRow: { flexDirection: 'row', alignItems: 'center', gap: Spacing.three },
  cardTop: { flexDirection: 'row', alignItems: 'flex-start', gap: Spacing.three },
  cardBottom: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  avatars: { flexDirection: 'row' },
  initial: {
    width: 28,
    height: 28,
    borderRadius: Radius.pill,
    borderWidth: 2,
    marginRight: -6,
    alignItems: 'center',
    justifyContent: 'center',
  },
  initialText: { letterSpacing: 0 },
  spending: { marginTop: Spacing.three, gap: Spacing.two },
  toggleRow: { flexDirection: 'row', alignItems: 'center', gap: Spacing.two },
  bar: { gap: Spacing.one },
  track: { height: 6, borderRadius: Radius.pill, overflow: 'hidden' },
  fill: { height: '100%', borderRadius: Radius.pill },
});
