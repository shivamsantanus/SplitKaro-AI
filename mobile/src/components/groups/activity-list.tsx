import { useMemo, type ReactElement } from 'react';
import { FlatList, StyleSheet, View, type RefreshControlProps } from 'react-native';

import type { Activity } from '@/api/types';
import { AmountText } from '@/components/ui/amount-text';
import { Card } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { ErrorState } from '@/components/ui/error-state';
import { Icon } from '@/components/ui/icon';
import { Skeleton } from '@/components/ui/skeleton';
import { Text } from '@/components/ui/text';
import { useActivities } from '@/hooks/queries/use-activities';
import { useFriends } from '@/hooks/queries/use-friends';
import { useLanguage } from '@/i18n/language-context';
import { activityAmount, activityText } from '@/lib/activity-text';
import { formatDate } from '@/lib/dates';
import { useTheme } from '@/theme/theme-context';
import { Radius, Spacing } from '@/theme/tokens';

type Props = {
  viewerId: string | undefined;
  header: ReactElement;
  refreshControl: ReactElement<RefreshControlProps>;
};

// The Groups tab's Activity segment: the 30 latest rows from /api/activities, as on the web.
export function ActivityList({ viewerId, header, refreshControl }: Props) {
  const { t } = useLanguage();
  const { colors } = useTheme();
  const activities = useActivities();
  const friends = useFriends();
  const names = useMemo(() => new Map((friends.data ?? []).map((friend) => [friend.id, friend.name])), [friends.data]);

  const empty = activities.isError ? (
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
        <Skeleton key={key} height={64} radius={Radius.lg} />
      ))}
    </View>
  );

  return (
    <FlatList
      data={activities.data ?? []}
      keyExtractor={(item) => item.id}
      renderItem={({ item }) => (
        <ActivityRow activity={item} text={activityText(item, { t, viewerId, names })} />
      )}
      ListHeaderComponent={header}
      ListEmptyComponent={empty}
      ItemSeparatorComponent={Separator}
      contentContainerStyle={styles.content}
      refreshControl={refreshControl}
      testID="activity-list"
    />
  );
}

function Separator() {
  return <View style={styles.separator} />;
}

function ActivityRow({ activity, text }: { activity: Activity; text: string }) {
  const { t } = useLanguage();
  const { colors } = useTheme();
  const amount = activityAmount(activity);
  const expense = activity.type.startsWith('EXPENSE');
  const settlement = activity.type.startsWith('SETTLEMENT');

  return (
    <Card testID={`activity-${activity.id}`}>
      <View style={styles.row}>
        <View style={[styles.icon, { backgroundColor: expense ? colors.primarySoft : settlement ? colors.positiveSoft : colors.surfaceSunken }]}>
          <Icon
            sf={expense ? 'receipt' : settlement ? 'hands.clap' : 'person.2'}
            md={expense ? 'receipt_long' : settlement ? 'handshake' : 'group'}
            size={16}
            color={expense ? colors.primaryText : settlement ? colors.positive : colors.textSecondary}
          />
        </View>
        <View style={styles.flex}>
          <Text>{text}</Text>
          <Text variant="caption" tone="secondary" numberOfLines={1}>
            {`${activity.group?.name ?? t('groups.activity.individualPayment')} • ${formatDate(activity.createdAt, t)}`}
          </Text>
        </View>
        {amount !== null && <AmountText amount={amount} variant="bodyStrong" />}
      </View>
    </Card>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  content: { padding: Spacing.three, paddingBottom: Spacing.six, flexGrow: 1 },
  list: { gap: Spacing.two },
  separator: { height: Spacing.two },
  row: { flexDirection: 'row', alignItems: 'flex-start', gap: Spacing.three },
  icon: { width: 36, height: 36, borderRadius: Radius.md, alignItems: 'center', justifyContent: 'center' },
});
