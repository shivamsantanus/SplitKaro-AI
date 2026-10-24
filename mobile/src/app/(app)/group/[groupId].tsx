import { FlashList } from '@shopify/flash-list';
import { useQueryClient, type InfiniteData } from '@tanstack/react-query';
import { router, Stack, useLocalSearchParams } from 'expo-router';
import { useCallback, useMemo, useState } from 'react';
import { ActivityIndicator, Alert, Pressable, RefreshControl, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { errorMessage } from '@/api/error-message';
import type { GroupFeedItem, GroupFeedPage, SoloFeedItem } from '@/api/types';
import { ExpenseCard, SettlementPill } from '@/components/groups/feed-items';
import { GroupSummaryHeader } from '@/components/groups/group-summary';
import { Banner } from '@/components/ui/banner';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { ErrorState } from '@/components/ui/error-state';
import { Icon } from '@/components/ui/icon';
import { Skeleton } from '@/components/ui/skeleton';
import { Text } from '@/components/ui/text';
import { SOLO_GROUP_ID, useDeleteExpense, useUndoSettlement } from '@/hooks/mutations/use-ledger-mutations';
import { isGroupGone, useGroupFeed, useGroupSummary } from '@/hooks/queries/use-group-detail';
import { useMe } from '@/hooks/queries/use-me';
import { useOnline } from '@/hooks/use-online';
import { usePullRefresh } from '@/hooks/use-pull-refresh';
import { useLanguage } from '@/i18n/language-context';
import { formatCurrency } from '@/lib/currency';
import { groupDisplayName } from '@/lib/groups';
import { queryKeys } from '@/query/query-keys';
import { useTheme } from '@/theme/theme-context';
import { Radius, Spacing } from '@/theme/tokens';

type FeedItem = GroupFeedItem | SoloFeedItem;
type ExpenseItem = Extract<FeedItem, { kind: 'expense' }>;
type SettlementItem = Extract<FeedItem, { kind: 'settlement' }>;

export default function GroupDetailScreen() {
  const { groupId: rawGroupId } = useLocalSearchParams<{ groupId: string }>();
  const groupId = typeof rawGroupId === 'string' ? rawGroupId : '';
  const { t } = useLanguage();
  const { colors, font } = useTheme();
  const online = useOnline();
  const queryClient = useQueryClient();
  const me = useMe();
  const summary = useGroupSummary(groupId);
  const feed = useGroupFeed(groupId);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const viewerId = me.data?.id;
  const insets = useSafeAreaInsets();
  const { mutate: deleteExpense } = useDeleteExpense(groupId);
  const { mutate: undoSettlement } = useUndoSettlement(groupId);
  const solo = groupId === SOLO_GROUP_ID;

  const items = useMemo(() => {
    // Keyset pages never overlap; the guard only keeps FlatList keys unique if the server ever changes.
    const seen = new Set<string>();
    return (feed.data?.pages ?? []).flatMap((page) => page.items).filter((item) => !seen.has(item.id) && !!seen.add(item.id));
  }, [feed.data]);

  const { refreshing, onRefresh } = usePullRefresh(() => {
    // A pull starts over from the newest page instead of refetching every page already scrolled through.
    queryClient.setQueryData<InfiniteData<GroupFeedPage, string | null>>(queryKeys.groupFeed(groupId), (data) =>
      data ? { pages: data.pages.slice(0, 1), pageParams: data.pageParams.slice(0, 1) } : data
    );
    return Promise.all([summary.refetch(), feed.refetch(), me.refetch()]);
  });

  const toggle = useCallback((id: string) => setExpandedId((current) => (current === id ? null : id)), []);

  const showFailure = useCallback(
    (title: string) => (error: unknown) => Alert.alert(title, errorMessage(error, t)),
    [t]
  );
  const editExpense = useCallback(
    (item: ExpenseItem) => router.push({ pathname: '/expense', params: { groupId, expenseId: item.id } }),
    [groupId]
  );
  const confirmDelete = useCallback(
    (item: ExpenseItem) =>
      Alert.alert(t('mobile.feed.deleteTitle'), t('mobile.feed.deleteMessage', { description: item.description }), [
        { text: t('common.cancel'), style: 'cancel' },
        {
          text: t('common.delete'),
          style: 'destructive',
          onPress: () =>
            deleteExpense(item.id, { onError: showFailure(t('groupDetail.errors.deleteExpenseTitle')) }),
        },
      ]),
    [deleteExpense, showFailure, t]
  );
  const confirmUndo = useCallback(
    (item: SettlementItem) =>
      Alert.alert(
        t('groupDetail.undoPayment.title'),
        t('groupDetail.undoPayment.message', { amount: formatCurrency(item.amount) }),
        [
          { text: t('common.cancel'), style: 'cancel' },
          {
            text: t('groupDetail.undoPayment.confirm'),
            style: 'destructive',
            onPress: () =>
              undoSettlement(item.id, { onError: showFailure(t('groupDetail.errors.undoPaymentTitle')) }),
          },
        ]
      ),
    [undoSettlement, showFailure, t]
  );
  const loadMore = () => {
    if (feed.hasNextPage && !feed.isFetchingNextPage && !feed.isFetchNextPageError) feed.fetchNextPage();
  };

  const headerOptions = {
    title: summary.data ? groupDisplayName(summary.data, t) : '',
    headerStyle: { backgroundColor: colors.primary },
    headerTintColor: colors.onPrimary,
    headerTitleStyle: { ...font, fontWeight: '800' as const, color: colors.onPrimary },
    headerRight: solo
      ? undefined
      : () => (
          <View style={styles.headerActions}>
            <Pressable
              testID="group-members-open"
              accessibilityRole="button"
              accessibilityLabel={t('mobile.members.title')}
              hitSlop={8}
              onPress={() => router.push({ pathname: '/group-members', params: { groupId } })}>
              <Icon sf="person.2" md="group" size={22} color={colors.onPrimary} />
            </Pressable>
            <Pressable
              testID="group-settings-open"
              accessibilityRole="button"
              accessibilityLabel={t('groupDetail.settingsModal.title')}
              hitSlop={8}
              onPress={() => router.push({ pathname: '/group-settings', params: { groupId } })}>
              <Icon sf="gearshape" md="settings" size={22} color={colors.onPrimary} />
            </Pressable>
          </View>
        ),
  };

  // 403/404: deleted, left, removed or never ours (API_CONTRACT §7 #23).
  if (isGroupGone(summary.error) || isGroupGone(feed.error)) {
    return (
      <View style={[styles.flex, { backgroundColor: colors.background }]} testID="group-gone">
        <Stack.Screen options={headerOptions} />
        <EmptyState
          icon={<Icon sf="person.3" md="groups" size={32} color={colors.textMuted} />}
          title={t('mobile.groupDetail.goneTitle')}
          description={t('mobile.groupDetail.goneDescription')}
          action={{ label: t('common.back'), onPress: () => (router.canGoBack() ? router.back() : router.replace('/groups')) }}
        />
      </View>
    );
  }

  const header = (
    <View>
      {!online && (
        <View style={styles.banner}>
          <Banner text={t('mobile.offline.banner')} />
        </View>
      )}
      {summary.data && viewerId ? (
        <GroupSummaryHeader summary={summary.data} viewerId={viewerId} />
      ) : summary.isError || me.isError ? (
        <ErrorState error={summary.error ?? me.error} onRetry={() => Promise.all([summary.refetch(), me.refetch()])} />
      ) : (
        <View style={styles.skeleton} testID="group-loading">
          <Skeleton width={160} height={28} />
          <Skeleton height={88} radius={Radius.card} />
        </View>
      )}
    </View>
  );

  const empty = !viewerId ? undefined : feed.isError ? (
    <ErrorState error={feed.error} onRetry={() => feed.refetch()} />
  ) : feed.isPending ? (
    <View style={styles.skeleton}>
      {[0, 1, 2, 3].map((key) => (
        <Skeleton key={key} height={72} radius={Radius.lg} />
      ))}
    </View>
  ) : (
    <EmptyState
      icon={<Icon sf="fork.knife" md="restaurant" size={32} color={colors.textMuted} />}
      title={t('groupDetail.activity.empty')}
      description={t('groupDetail.activity.emptyDescription')}
    />
  );

  const footer = feed.isFetchingNextPage ? (
    <ActivityIndicator style={styles.footer} color={colors.primary} accessibilityLabel={t('mobile.a11y.loading')} />
  ) : feed.isFetchNextPageError ? (
    <View style={styles.footer} testID="group-feed-more-error">
      <Text variant="caption" tone="danger" align="center">
        {`${t('mobile.groupDetail.loadMoreFailed')} ${errorMessage(feed.error, t)}`}
      </Text>
      <Button title={t('common.retry')} variant="secondary" size="sm" onPress={() => feed.fetchNextPage()} />
    </View>
  ) : undefined;

  return (
    <View style={[styles.flex, { backgroundColor: colors.background }]} testID="group-screen">
      <Stack.Screen options={headerOptions} />
      {/* FlashList recycles row views: on a Redmi 9 a FlatList of 1,500 expenses dropped 20% of frames. */}
      <FlashList
        data={viewerId ? items : []}
        keyExtractor={(item) => item.id}
        renderItem={({ item }: { item: FeedItem }) =>
          item.kind === 'expense' ? (
            <ExpenseCard
              item={item}
              viewerId={viewerId ?? ''}
              expanded={expandedId === item.id}
              onToggle={toggle}
              onEdit={editExpense}
              onDelete={confirmDelete}
            />
          ) : (
            <SettlementPill item={item} onUndo={confirmUndo} />
          )
        }
        getItemType={(item) => item.kind}
        extraData={expandedId}
        ListHeaderComponent={header}
        ListEmptyComponent={empty}
        ListFooterComponent={footer}
        ItemSeparatorComponent={Separator}
        onEndReached={loadMore}
        onEndReachedThreshold={1.5}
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
      {summary.data && viewerId && (
        <View
          style={[
            styles.bar,
            { paddingBottom: Math.max(insets.bottom, Spacing.three), backgroundColor: colors.surface, borderTopColor: colors.border },
          ]}>
          <Button
            testID="group-add-expense"
            title={solo ? t('soloExpenseModal.title') : t('groupDetail.addExpenseModal.title')}
            icon={<Icon sf="plus" md="add" size={18} color={colors.onPrimary} />}
            disabled={!online}
            onPress={() => router.push({ pathname: '/expense', params: { groupId } })}
          />
        </View>
      )}
    </View>
  );
}

function Separator() {
  return <View style={styles.separator} />;
}

const styles = StyleSheet.create({
  headerActions: { flexDirection: 'row', alignItems: 'center', gap: Spacing.four },
  flex: { flex: 1 },
  content: { padding: Spacing.three, paddingBottom: Spacing.six, flexGrow: 1 },
  banner: { marginBottom: Spacing.three },
  skeleton: { gap: Spacing.two, paddingBottom: Spacing.three },
  separator: { height: Spacing.two },
  footer: { paddingVertical: Spacing.four, gap: Spacing.two, alignItems: 'center' },
  bar: { paddingHorizontal: Spacing.three, paddingTop: Spacing.three, borderTopWidth: StyleSheet.hairlineWidth },
});
