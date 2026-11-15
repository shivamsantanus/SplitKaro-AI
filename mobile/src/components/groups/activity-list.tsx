import { useMemo, type ReactElement } from 'react';
import { FlatList, StyleSheet, View, type RefreshControlProps } from 'react-native';

import type { Activity } from '@/api/types';
import { AmountText } from '@/components/ui/amount-text';
import { EmptyState } from '@/components/ui/empty-state';
import { ErrorState } from '@/components/ui/error-state';
import { Icon } from '@/components/ui/icon';
import { LedgerMonth, LedgerRow, withLedgerDates } from '@/components/ui/ledger';
import { Skeleton } from '@/components/ui/skeleton';
import { useActivities } from '@/hooks/queries/use-activities';
import { useFriends } from '@/hooks/queries/use-friends';
import { useLanguage } from '@/i18n/language-context';
import { activityAmount, activityText } from '@/lib/activity-text';
import { ledgerDate } from '@/lib/dates';
import { useTheme } from '@/theme/theme-context';
import { Gutter, Radius, Spacing } from '@/theme/tokens';

type Props = {
  viewerId: string | undefined;
  header: ReactElement;
  refreshControl: ReactElement<RefreshControlProps>;
};

// The Groups tab's Activity segment: the 30 latest rows from /api/activities, as on the web, as a ledger.
export function ActivityList({ viewerId, header, refreshControl }: Props) {
  const { t } = useLanguage();
  const { colors } = useTheme();
  const activities = useActivities();
  const friends = useFriends();
  const names = useMemo(() => new Map((friends.data ?? []).map((friend) => [friend.id, friend.name])), [friends.data]);
  const rows = useMemo(
    () => withLedgerDates(activities.data ?? [], (activity) => ledgerDate(activity.createdAt, t)),
    [activities.data, t]
  );

  const empty = (
    <View style={styles.gutter}>
      {activities.isError ? (
        <ErrorState error={activities.error} onRetry={() => activities.refetch()} testID="activity-error" />
      ) : activities.data ? (
        <EmptyState
          icon={<Icon sf="waveform.path.ecg" md="monitoring" size={32} color={colors.textMuted} />}
          title={t('groups.activity.empty')}
          description={t('groups.activity.emptyDescription')}
        />
      ) : (
        <View style={styles.list} accessibilityLabel={t('mobile.a11y.loading')} testID="activity-loading">
          {[0, 1, 2, 3].map((key) => (
            <Skeleton key={key} height={56} radius={Radius.md} />
          ))}
        </View>
      )}
    </View>
  );

  return (
    <FlatList
      data={rows}
      keyExtractor={(row) => row.item.id}
      renderItem={({ item: row }) => (
        <View style={styles.gutter}>
          {row.newMonth && row.date ? <LedgerMonth label={row.date.monthLabel} /> : null}
          <ActivityRow activity={row.item} text={activityText(row.item, { t, viewerId, names })} date={row.date} showDate={row.showDate} />
        </View>
      )}
      ListHeaderComponent={header}
      ListEmptyComponent={empty}
      contentContainerStyle={styles.content}
      refreshControl={refreshControl}
      testID="activity-list"
    />
  );
}

function ActivityRow({
  activity,
  text,
  date,
  showDate,
}: {
  activity: Activity;
  text: string;
  date: ReturnType<typeof ledgerDate>;
  showDate: boolean;
}) {
  const { t } = useLanguage();
  const amount = activityAmount(activity);
  const settlement = activity.type.startsWith('SETTLEMENT');
  const where = activity.group?.name ?? t('groups.activity.individualPayment');

  return (
    <LedgerRow
      testID={`activity-${activity.id}`}
      date={date}
      showDate={showDate}
      payment={settlement}
      title={text}
      titleLines={3}
      subtitle={where}
      accessibilityLabel={`${text}, ${where}`}
      amount={amount !== null ? <AmountText amount={amount} variant="bodyStrong" tone={settlement ? 'positive' : 'default'} style={styles.amount} /> : null}
    />
  );
}

const styles = StyleSheet.create({
  content: { paddingBottom: Spacing.six, flexGrow: 1 },
  gutter: { paddingHorizontal: Gutter },
  list: { gap: Spacing.two },
  amount: { fontWeight: '700' },
});
