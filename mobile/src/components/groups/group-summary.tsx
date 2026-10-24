import { useMutation, useQueryClient } from '@tanstack/react-query';
import { router } from 'expo-router';
import { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Switch, View } from 'react-native';

import { apiRequest } from '@/api/client';
import { errorMessage } from '@/api/error-message';
import type { GroupSummaryResponse, UpdateGroupResponse } from '@/api/types';
import { CategoryIcon } from '@/components/category-icon';
import { AmountText } from '@/components/ui/amount-text';
import { Avatar } from '@/components/ui/avatar';
import { Badge } from '@/components/ui/badge';
import { Banner } from '@/components/ui/banner';
import { Card } from '@/components/ui/card';
import { Icon } from '@/components/ui/icon';
import { Text } from '@/components/ui/text';
import { useOnline } from '@/hooks/use-online';
import { useLanguage } from '@/i18n/language-context';
import { categoryLabelKey } from '@/lib/categories';
import { formatAmount, formatCurrency, roundCurrencyAmount } from '@/lib/currency';
import { invalidateAfter } from '@/query/invalidate';
import { useTheme } from '@/theme/theme-context';
import { Radius, Spacing } from '@/theme/tokens';

// The server rounds balances to paise, so anything from half a paisa up is a real row (API_CONTRACT §1.11).
const BALANCE_EPSILON = 0.005;

type Props = { summary: GroupSummaryResponse; viewerId: string };

// Everything above the feed on the web's group page: members, balances, simplify, Who Owes Whom, Insights.
export function GroupSummaryHeader({ summary, viewerId }: Props) {
  const { t } = useLanguage();
  const currentMemberIds = new Set(summary.members.map((member) => member.userId));
  // Rows involving someone who left carry isFormerMember; only the side no longer in members gets the marker.
  const named = (name: string | null | undefined, userId: string, isFormerMember?: boolean) =>
    `${name || t('groupDetail.someone')}${isFormerMember === true && !currentMemberIds.has(userId) ? ` ${t('groupDetail.formerMember')}` : ''}`;
  const visibleDebts = summary.debts.filter((debt) => Math.abs(debt.amount) >= BALANCE_EPSILON);

  return (
    <View style={styles.container}>
      <MembersRow summary={summary} />
      {!summary.isSolo && summary.isArchived && <Banner text={t('mobile.groupDetail.archived')} />}

      {visibleDebts.length > 0 && (
        <View style={styles.section} testID="group-balances">
          <Text variant="label" tone="secondary">
            {t('groupDetail.balances')}
          </Text>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.strip}>
            {visibleDebts.map((debt) => {
              const former =
                (debt as { isFormerMember?: boolean }).isFormerMember === true && !currentMemberIds.has(debt.userId);
              const theyPay = debt.amount > 0;
              return (
                <BalanceChip
                  key={debt.userId}
                  testID={`group-balance-${debt.userId}`}
                  label={named(debt.name, debt.userId, former)}
                  amount={debt.amount}
                  onPress={() =>
                    openSettle({
                      groupId: summary.id,
                      payerId: theyPay ? debt.userId : viewerId,
                      receiverId: theyPay ? viewerId : debt.userId,
                      payerName: theyPay ? debt.name : '',
                      receiverName: theyPay ? '' : debt.name,
                      amount: Math.abs(debt.amount),
                      // Someone who left can only be settled up to the balance shown (the server caps it too).
                      cap: former ? Math.abs(debt.amount) : undefined,
                      formerName: former ? debt.name : undefined,
                    })
                  }
                />
              );
            })}
          </ScrollView>
        </View>
      )}

      {!summary.isSolo && <SimplifyToggle summary={summary} viewerId={viewerId} />}
      {!summary.isSolo && <WhoOwesWhom summary={summary} viewerId={viewerId} named={named} />}
      <Insights summary={summary} visibleDebts={visibleDebts} />
    </View>
  );
}

function MembersRow({ summary }: { summary: GroupSummaryResponse }) {
  const { t } = useLanguage();
  return (
    <View style={styles.members}>
      <View style={styles.avatars}>
        {summary.members.slice(0, 3).map((member) => (
          <View key={member.userId} style={styles.avatar}>
            <Avatar name={member.user.name} size={28} guest={member.user.isPlaceholder === true} />
          </View>
        ))}
      </View>
      <Text variant="caption" tone="secondary">
        {t('groupDetail.members', { count: summary.members.length })}
      </Text>
    </View>
  );
}

type SettleParams = {
  groupId: string;
  payerId: string;
  receiverId: string;
  payerName: string;
  receiverName: string;
  amount: number;
  cap?: number;
  formerName?: string;
};

function openSettle({ amount, cap, formerName, ...rest }: SettleParams) {
  router.push({
    pathname: '/settle',
    params: {
      ...rest,
      amount: String(amount),
      ...(cap !== undefined && { cap: String(cap), formerName: formerName ?? '' }),
    },
  });
}

function BalanceChip({
  label,
  amount,
  onPress,
  testID,
}: {
  label: string;
  amount: number;
  onPress: () => void;
  testID?: string;
}) {
  const { t } = useLanguage();
  const { colors } = useTheme();
  const owedToYou = amount > 0;
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={`${label}, ${formatCurrency(Math.abs(amount))}`}
      accessibilityHint={t('groupDetail.settle')}
      onPress={onPress}
      style={({ pressed }) => [
        styles.balanceChip,
        {
          backgroundColor: owedToYou ? colors.positiveSoft : colors.negativeSoft,
          borderColor: colors.border,
        },
        pressed && styles.pressed,
      ]}>
      <Text variant="caption" tone={owedToYou ? 'positive' : 'negative'} style={styles.bold} numberOfLines={1}>
        {label}
      </Text>
      <AmountText amount={amount} tone="balance" signed variant="caption" />
      <Icon sf="chevron.right" md="chevron_right" size={14} color={owedToYou ? colors.positive : colors.negative} />
    </Pressable>
  );
}

function SimplifyToggle({
  summary,
  viewerId,
}: {
  summary: Extract<GroupSummaryResponse, { isSolo?: undefined }>;
  viewerId: string;
}) {
  const { t } = useLanguage();
  const { colors } = useTheme();
  const online = useOnline();
  const queryClient = useQueryClient();
  const isAdmin = summary.members.some((member) => member.userId === viewerId && member.role === 'ADMIN');
  const update = useMutation({
    mutationFn: (simplifyDebts: boolean) =>
      apiRequest<UpdateGroupResponse>(`/api/groups/${encodeURIComponent(summary.id)}`, {
        method: 'PUT',
        body: { simplifyDebts },
      }),
    // A refusal (409 FORMER_MEMBER_BALANCES) can mean the shown state is stale, so refetch either way.
    onSettled: () =>
      invalidateAfter(queryClient, {
        type: 'groupUpdated',
        groupId: summary.id,
      }),
  });
  const value = update.isPending && update.variables !== undefined ? update.variables : summary.simplifyDebts;

  return (
    <Card testID="group-simplify">
      <View style={styles.row}>
        <View style={styles.flex}>
          <Text variant="bodyStrong">{t('groupDetail.settingsModal.simplifyPayments')}</Text>
          <Text variant="caption" tone="secondary">
            {t('groupDetail.settingsModal.simplifyDescription')}
          </Text>
        </View>
        {/* Android barely dims a disabled Switch; non-admins need to see it's read-only. */}
        <View style={!isAdmin && styles.readOnly}>
          <Switch
            testID="group-simplify-switch"
            accessibilityLabel={t('groupDetail.settingsModal.simplifyPayments')}
            value={value}
            disabled={!isAdmin || !online || update.isPending}
            onValueChange={(next) => update.mutate(next)}
            trackColor={{ false: colors.borderStrong, true: colors.primary }}
            thumbColor={value ? colors.onPrimary : colors.textMuted}
          />
        </View>
      </View>
      {!isAdmin && (
        <Text variant="caption" tone="muted">
          {t('mobile.groupDetail.adminOnly')}
        </Text>
      )}
      {update.isError && (
        <Text variant="caption" tone="danger" testID="group-simplify-error">
          {errorMessage(update.error, t)}
        </Text>
      )}
    </Card>
  );
}

function WhoOwesWhom({
  summary,
  viewerId,
  named,
}: {
  summary: Extract<GroupSummaryResponse, { isSolo?: undefined }>;
  viewerId: string;
  named: (name: string | null | undefined, userId: string, isFormerMember?: boolean) => string;
}) {
  const { t } = useLanguage();
  const [open, setOpen] = useState(false);
  // Transfers the viewer isn't part of; their own rows are in the balances strip.
  const others = summary.groupDebts.filter((debt) => debt.fromUserId !== viewerId && debt.toUserId !== viewerId);
  if (others.length === 0) return null;
  // Q29: someone else's payment is recorded by them, except that an admin records a guest's side (guests can't sign in).
  const isAdmin = summary.members.some((member) => member.userId === viewerId && member.role === 'ADMIN');
  const guestIds = new Set(summary.members.filter((member) => member.user.isPlaceholder).map((member) => member.userId));

  return (
    <Card testID="group-who-owes">
      <Collapsible open={open} onToggle={() => setOpen((v) => !v)} title={t('mobile.groupDetail.whoOwesWhom')}>
        <Badge label={String(others.length)} />
      </Collapsible>
      {open &&
        others.map((debt) => (
          <View key={`${debt.fromUserId}-${debt.toUserId}`} style={styles.row}>
            <Text variant="caption" tone="negative" style={[styles.flex, styles.bold]} numberOfLines={1}>
              {named(debt.fromName, debt.fromUserId, debt.isFormerMember)}
            </Text>
            <Text variant="label" tone="secondary">
              {t('mobile.groupDetail.owes')}
            </Text>
            <Text variant="caption" tone="positive" style={[styles.flex, styles.bold]} numberOfLines={1}>
              {named(debt.toName, debt.toUserId, debt.isFormerMember)}
            </Text>
            <AmountText amount={debt.amount} variant="caption" />
            {isAdmin && (guestIds.has(debt.fromUserId) || guestIds.has(debt.toUserId)) && (
              <Pressable
                testID={`group-who-settle-${debt.fromUserId}-${debt.toUserId}`}
                accessibilityRole="button"
                accessibilityLabel={`${t('groupDetail.settle')}: ${debt.fromName} → ${debt.toName}`}
                hitSlop={8}
                onPress={() =>
                  openSettle({
                    groupId: summary.id,
                    payerId: debt.fromUserId,
                    receiverId: debt.toUserId,
                    payerName: debt.fromName,
                    receiverName: debt.toName,
                    amount: debt.amount,
                  })
                }>
                <Text variant="caption" tone="primary" style={styles.bold}>
                  {t('groupDetail.settle')}
                </Text>
              </Pressable>
            )}
          </View>
        ))}
    </Card>
  );
}

function Insights({ summary, visibleDebts }: { summary: GroupSummaryResponse; visibleDebts: { amount: number }[] }) {
  const { t } = useLanguage();
  const { colors } = useTheme();
  const [open, setOpen] = useState(false);
  const { stats } = summary;
  if (!(stats.total > 0)) return null;

  const netBalance = visibleDebts.reduce((sum, debt) => sum + debt.amount, 0);
  const owedToYou = netBalance >= BALANCE_EPSILON;
  const youOwe = netBalance <= -BALANCE_EPSILON;
  // Pairwise debts can cancel to a zero net while rows remain open, and those rows still block leaving.
  const settled = visibleDebts.length === 0;
  const netText = owedToYou
    ? `+${formatCurrency(netBalance)}`
    : youOwe
      ? `−${formatCurrency(Math.abs(netBalance))}`
      : settled
        ? t('groupDetail.insights.settled')
        : formatCurrency(0);
  const netTone = owedToYou ? 'positive' : youOwe ? 'negative' : 'secondary';
  const categoryTotal = stats.categories.reduce((sum, item) => sum + item.total, 0);

  return (
    <Card testID="group-insights">
      <Collapsible open={open} onToggle={() => setOpen((v) => !v)} title={t('groupDetail.insights.title')}>
        <Text variant="label" tone={netTone}>
          {netText}
        </Text>
        <Text variant="caption" tone="muted">
          {t('groups.totalAmount', { amount: formatAmount(stats.total) })}
        </Text>
      </Collapsible>
      {open && (
        <>
          <View style={styles.statsGrid}>
            <Stat
              label={t('groupDetail.insights.groupTotal')}
              value={formatCurrency(stats.total)}
              note={t('mobile.groupDetail.expenseCount', {
                count: stats.expenseCount,
              })}
            />
            <Stat
              label={t('groupDetail.insights.myShare')}
              value={formatCurrency(stats.myShare)}
              note={`${Math.round((stats.myShare / stats.total) * 100)}${t('groupDetail.insights.percentOfTotal')}`}
            />
            <Stat
              label={t('groupDetail.insights.iPaid')}
              value={formatCurrency(stats.iPaid)}
              note={
                stats.settledOut > 0
                  ? t('mobile.groupDetail.settledAmount', {
                      amount: formatCurrency(stats.settledOut),
                    })
                  : t('groupDetail.insights.asPayer')
              }
            />
            <Stat
              label={t('groupDetail.insights.netBalance')}
              value={netText}
              tone={netTone}
              note={
                owedToYou
                  ? t('groupDetail.insights.othersOweYou')
                  : youOwe
                    ? t('groupDetail.insights.youOweOthers')
                    : settled
                      ? t('groupDetail.insights.allClear')
                      : t('groupDetail.insights.balancesOpen')
              }
            />
          </View>
          {stats.categories.length > 0 && (
            <View style={styles.section}>
              <Text variant="label" tone="secondary">
                {t('groupDetail.insights.byCategory')}
              </Text>
              {stats.categories.slice(0, 5).map((item) => {
                const pct = categoryTotal > 0 ? (item.total / categoryTotal) * 100 : 0;
                return (
                  <View key={item.category} style={styles.row}>
                    <CategoryIcon category={item.category} size={14} color={colors.primaryText} />
                    <Text variant="caption" tone="secondary" style={styles.categoryLabel} numberOfLines={1}>
                      {t(categoryLabelKey(item.category))}
                    </Text>
                    <View style={[styles.track, { backgroundColor: colors.surfaceSunken }]}>
                      <View
                        style={[
                          styles.fill,
                          {
                            backgroundColor: colors.primary,
                            width: `${Math.max(pct, 3)}%`,
                          },
                        ]}
                      />
                    </View>
                    <AmountText amount={roundCurrencyAmount(item.total)} variant="caption" style={styles.categoryAmount} />
                  </View>
                );
              })}
            </View>
          )}
        </>
      )}
    </Card>
  );
}

function Stat({
  label,
  value,
  note,
  tone = 'default',
}: {
  label: string;
  value: string;
  note: string;
  tone?: 'default' | 'positive' | 'negative' | 'secondary';
}) {
  const { colors } = useTheme();
  return (
    <View style={[styles.stat, { backgroundColor: colors.surfaceMuted }]}>
      <Text variant="label" tone="secondary" numberOfLines={1}>
        {label}
      </Text>
      <Text variant="bodyStrong" tone={tone} numberOfLines={1} adjustsFontSizeToFit>
        {value}
      </Text>
      <Text variant="caption" tone="muted" numberOfLines={1}>
        {note}
      </Text>
    </View>
  );
}

function Collapsible({
  open,
  onToggle,
  title,
  children,
}: {
  open: boolean;
  onToggle: () => void;
  title: string;
  children: React.ReactNode;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ expanded: open }}
      accessibilityLabel={title}
      onPress={onToggle}
      style={styles.row}>
      <Text variant="label" tone="secondary">
        {title}
      </Text>
      {children}
      <View style={styles.flex} />
      <Icon sf={open ? 'chevron.up' : 'chevron.down'} md={open ? 'expand_less' : 'expand_more'} size={18} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  readOnly: { opacity: 0.45 },
  pressed: { opacity: 0.75 },
  bold: { fontWeight: '700' },
  container: { gap: Spacing.three, paddingBottom: Spacing.three },
  section: { gap: Spacing.two },
  row: { flexDirection: 'row', alignItems: 'center', gap: Spacing.two },
  members: { flexDirection: 'row', alignItems: 'center', gap: Spacing.three },
  avatars: { flexDirection: 'row' },
  avatar: { marginRight: -8 },
  strip: { gap: Spacing.two },
  balanceChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
    maxWidth: 260,
    paddingHorizontal: Spacing.three,
    paddingVertical: Spacing.two,
    borderRadius: Radius.md,
    borderWidth: StyleSheet.hairlineWidth,
  },
  statsGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.two },
  stat: {
    flexBasis: '47%',
    flexGrow: 1,
    borderRadius: Radius.md,
    padding: Spacing.two,
    gap: Spacing.half,
  },
  categoryLabel: { width: 88 },
  track: { flex: 1, height: 4, borderRadius: Radius.pill, overflow: 'hidden' },
  fill: { height: '100%', borderRadius: Radius.pill },
  categoryAmount: { minWidth: 64, textAlign: 'right' },
});
