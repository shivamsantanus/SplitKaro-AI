import { router } from 'expo-router';
import { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';

import type { GroupSummaryResponse } from '@/api/types';
import { CategoryIcon } from '@/components/category-icon';
import { AmountText } from '@/components/ui/amount-text';
import { Avatar } from '@/components/ui/avatar';
import { Banner } from '@/components/ui/banner';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Icon } from '@/components/ui/icon';
import { InkHeader, InkSheet } from '@/components/ui/ink';
import { Text, type TextTone } from '@/components/ui/text';
import { useLanguage } from '@/i18n/language-context';
import type { Translate } from '@/i18n/translations';
import { categoryLabelKey } from '@/lib/categories';
import { formatAmount, formatCurrency, roundCurrencyAmount } from '@/lib/currency';
import { useTheme } from '@/theme/theme-context';
import { Gutter, Radius, Spacing } from '@/theme/tokens';

// The server rounds balances to paise, so anything from half a paisa up is a real row (API_CONTRACT §1.11).
const BALANCE_EPSILON = 0.005;

type Props = { summary: GroupSummaryResponse; viewerId: string };
type Named = (name: string | null | undefined, userId: string, isFormerMember?: boolean) => string;
type Panel = 'balances' | 'insights' | 'whoOwes' | null;

// Everything above the feed: the ink header (your net in the group, members, and the Balances, Who Owes
// Whom and Insights toggles) and the open panel at the top of the sheet. Every panel starts closed so the
// expense list comes first; the net in the header already says where you stand.
// Simplify payments lives in group settings only (Phase 12).
export function GroupSummaryHeader({ summary, viewerId }: Props) {
  const { t } = useLanguage();
  const { colors } = useTheme();
  const [panel, setPanel] = useState<Panel>(null);
  const currentMemberIds = new Set(summary.members.map((member) => member.userId));
  // Rows involving someone who left carry isFormerMember; only the side no longer in members gets the marker.
  const named: Named = (name, userId, isFormerMember) =>
    `${name || t('groupDetail.someone')}${isFormerMember === true && !currentMemberIds.has(userId) ? ` ${t('groupDetail.formerMember')}` : ''}`;
  const visibleDebts = summary.debts.filter((debt) => Math.abs(debt.amount) >= BALANCE_EPSILON);
  // Transfers the viewer isn't part of; their own rows are in Balances.
  const others = summary.isSolo
    ? []
    : summary.groupDebts.filter((debt) => debt.fromUserId !== viewerId && debt.toUserId !== viewerId);
  const hasInsights = summary.stats.total > 0;
  const toggle = (next: Exclude<Panel, null>) => setPanel((current) => (current === next ? null : next));

  return (
    <>
      <InkHeader testID="group-ink">
        <NetBalance visibleDebts={visibleDebts} />
        <MembersRow summary={summary} />
        {hasInsights || others.length > 0 || visibleDebts.length > 0 ? (
          // One line that scrolls sideways, bleeding to the screen edge: wrapping to a second row made the
          // header taller than the feed it is meant to leave room for.
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            style={styles.togglesScroll}
            contentContainerStyle={styles.toggles}>
            {visibleDebts.length > 0 && (
              <Button
                testID="group-balances-toggle"
                title={`${t('groupDetail.balances')} · ${visibleDebts.length}`}
                variant="onInk"
                size="sm"
                expanded={panel === 'balances'}
                icon={<Icon sf="banknote" md="payments" size={16} color={colors.onInk} />}
                onPress={() => toggle('balances')}
              />
            )}
            {others.length > 0 && (
              <Button
                testID="group-who-owes"
                title={`${t('mobile.groupDetail.whoOwesWhom')} · ${others.length}`}
                variant="onInk"
                size="sm"
                expanded={panel === 'whoOwes'}
                icon={<Icon sf="arrow.left.arrow.right" md="swap_horiz" size={16} color={colors.onInk} />}
                onPress={() => toggle('whoOwes')}
              />
            )}
            {hasInsights && (
              <Button
                testID="group-insights"
                title={t('groupDetail.insights.title')}
                variant="onInk"
                size="sm"
                expanded={panel === 'insights'}
                icon={<Icon sf="chart.bar" md="bar_chart" size={16} color={colors.onInk} />}
                onPress={() => toggle('insights')}
              />
            )}
          </ScrollView>
        ) : null}
      </InkHeader>

      <InkSheet style={styles.sheet}>
        {!summary.isSolo && summary.isArchived && <Banner text={t('mobile.groupDetail.archived')} />}
        {panel === 'insights' && hasInsights && <Insights summary={summary} visibleDebts={visibleDebts} />}
        {panel === 'whoOwes' && others.length > 0 && !summary.isSolo && (
          <WhoOwesWhom summary={summary} viewerId={viewerId} named={named} others={others} />
        )}
        {panel === 'balances' && visibleDebts.length > 0 && (
          <View style={styles.section} testID="group-balances">
            <Text variant="label" tone="muted">
              {t('groupDetail.balances')}
            </Text>
            {visibleDebts.map((debt) => {
              const former =
                (debt as { isFormerMember?: boolean }).isFormerMember === true && !currentMemberIds.has(debt.userId);
              const theyPay = debt.amount > 0;
              return (
                <BalanceRow
                  key={debt.userId}
                  testID={`group-balance-${debt.userId}`}
                  label={named(debt.name, debt.userId, former)}
                  amount={debt.amount}
                  onSettle={() =>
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
          </View>
        )}
      </InkSheet>
    </>
  );
}

// Your net in the group, as the header and Insights show it.
function describeNet(visibleDebts: { amount: number }[], t: Translate) {
  const netBalance = visibleDebts.reduce((sum, debt) => sum + debt.amount, 0);
  const owedToYou = netBalance >= BALANCE_EPSILON;
  const youOwe = netBalance <= -BALANCE_EPSILON;
  // Pairwise debts can cancel to a zero net while rows remain open, and those rows still block leaving.
  const settled = visibleDebts.length === 0;
  return {
    owedToYou,
    youOwe,
    text: owedToYou
      ? `+${formatCurrency(netBalance)}`
      : youOwe
        ? `−${formatCurrency(Math.abs(netBalance))}`
        : settled
          ? t('groupDetail.insights.settled')
          : formatCurrency(0),
    note: owedToYou
      ? t('groupDetail.insights.othersOweYou')
      : youOwe
        ? t('groupDetail.insights.youOweOthers')
        : settled
          ? t('groupDetail.insights.allClear')
          : t('groupDetail.insights.balancesOpen'),
  };
}

function NetBalance({ visibleDebts }: { visibleDebts: { amount: number }[] }) {
  const { t } = useLanguage();
  const { owedToYou, youOwe, text, note } = describeNet(visibleDebts, t);
  const tone: TextTone = owedToYou ? 'inkPositive' : youOwe ? 'inkNegative' : 'onInk';

  return (
    <View accessible accessibilityLabel={`${t('groupDetail.insights.netBalance')}, ${text.replace('−', '-')}, ${note}`} testID="group-net">
      <Text variant="label" tone="onInkSecondary">
        {t('groupDetail.insights.netBalance')}
      </Text>
      <Text variant="hero" tone={tone} numberOfLines={1} adjustsFontSizeToFit>
        {text}
      </Text>
      <Text variant="caption" tone="onInkSecondary">
        {note}
      </Text>
    </View>
  );
}

function MembersRow({ summary }: { summary: GroupSummaryResponse }) {
  const { t } = useLanguage();
  const { colors } = useTheme();
  const total = summary.stats.total > 0 ? ` · ${t('groups.totalAmount', { amount: formatAmount(summary.stats.total) })}` : '';
  return (
    <View style={styles.members}>
      <View style={styles.avatars}>
        {summary.members.slice(0, 4).map((member) => (
          <View key={member.userId} style={[styles.avatar, { borderColor: colors.ink }]}>
            <Avatar name={member.user.name} size={28} guest={member.user.isPlaceholder === true} />
          </View>
        ))}
      </View>
      <Text variant="caption" tone="onInkSecondary" style={styles.flex} numberOfLines={1}>
        {`${t('groupDetail.members', { count: summary.members.length })}${total}`}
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

function BalanceRow({ label, amount, onSettle, testID }: { label: string; amount: number; onSettle: () => void; testID?: string }) {
  const { t } = useLanguage();
  const { colors } = useTheme();
  const owedToYou = amount > 0;
  const note = owedToYou ? t('groups.people.owesYou') : t('groups.people.youOwe');
  return (
    <View style={[styles.balanceRow, { borderBottomColor: colors.border }]}>
      <Avatar name={label} size={36} />
      <View style={styles.flex} accessible accessibilityLabel={`${label}, ${note}, ${formatCurrency(Math.abs(amount))}`}>
        <Text variant="bodyStrong" numberOfLines={1}>
          {label}
        </Text>
        <View style={styles.inline}>
          <AmountText amount={amount} tone="balance" signed variant="heading" style={styles.balanceAmount} />
          <Text variant="caption" tone="muted">
            {note}
          </Text>
        </View>
      </View>
      <Button testID={testID} title={t('groupDetail.settle')} variant="secondary" size="sm" onPress={onSettle} />
    </View>
  );
}

function WhoOwesWhom({
  summary,
  viewerId,
  named,
  others,
}: {
  summary: Extract<GroupSummaryResponse, { isSolo?: undefined }>;
  viewerId: string;
  named: Named;
  others: Extract<GroupSummaryResponse, { isSolo?: undefined }>['groupDebts'];
}) {
  const { t } = useLanguage();
  const { colors } = useTheme();
  // Q29: someone else's payment is recorded by them, except that an admin records a guest's side (guests can't sign in).
  const isAdmin = summary.members.some((member) => member.userId === viewerId && member.role === 'ADMIN');
  const guestIds = new Set(summary.members.filter((member) => member.user.isPlaceholder).map((member) => member.userId));

  // Names of any length: payer on one line, "owes <receiver>" on the next, amount in its own right column.
  return (
    <View style={styles.section} testID="group-who-owes-panel">
      <Text variant="label" tone="muted">
        {t('mobile.groupDetail.whoOwesWhom')}
      </Text>
      {others.map((debt) => {
        const from = named(debt.fromName, debt.fromUserId, debt.isFormerMember);
        const to = named(debt.toName, debt.toUserId, debt.isFormerMember);
        const owes = t('mobile.groupDetail.owes', { name: to });
        return (
          <View key={`${debt.fromUserId}-${debt.toUserId}`} style={[styles.balanceRow, { borderBottomColor: colors.border }]}>
            <View style={styles.pair}>
              <Avatar name={from} size={34} guest={guestIds.has(debt.fromUserId)} />
              <View style={[styles.pairTo, { borderColor: colors.background }]}>
                <Avatar name={to} size={22} guest={guestIds.has(debt.toUserId)} />
              </View>
            </View>
            <View style={styles.flex} accessible accessibilityLabel={`${from} ${owes}, ${formatCurrency(debt.amount)}`}>
              <Text variant="bodyStrong" numberOfLines={1}>
                {from}
              </Text>
              <Text variant="caption" tone="secondary" numberOfLines={1}>
                {owes}
              </Text>
            </View>
            <View style={styles.trailing}>
              <AmountText amount={debt.amount} variant="bodyStrong" style={styles.bold} />
              {isAdmin && (guestIds.has(debt.fromUserId) || guestIds.has(debt.toUserId)) && (
                <Pressable
                  testID={`group-who-settle-${debt.fromUserId}-${debt.toUserId}`}
                  accessibilityRole="button"
                  accessibilityLabel={`${t('groupDetail.settle')}: ${from} → ${to}`}
                  hitSlop={12}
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
          </View>
        );
      })}
    </View>
  );
}

function Insights({ summary, visibleDebts }: { summary: GroupSummaryResponse; visibleDebts: { amount: number }[] }) {
  const { t } = useLanguage();
  const { colors } = useTheme();
  const { stats } = summary;
  const net = describeNet(visibleDebts, t);
  const netTone = net.owedToYou ? 'positive' : net.youOwe ? 'negative' : 'secondary';
  const categoryTotal = stats.categories.reduce((sum, item) => sum + item.total, 0);

  return (
    <Card testID="group-insights-panel">
      <Text variant="label" tone="muted">
        {t('groupDetail.insights.title')}
      </Text>
      <View style={styles.statsGrid}>
        <Stat
          label={t('groupDetail.insights.groupTotal')}
          value={formatCurrency(stats.total)}
          note={t('mobile.groupDetail.expenseCount', { count: stats.expenseCount })}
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
              ? t('mobile.groupDetail.settledAmount', { amount: formatCurrency(stats.settledOut) })
              : t('groupDetail.insights.asPayer')
          }
        />
        <Stat label={t('groupDetail.insights.netBalance')} value={net.text} tone={netTone} note={net.note} />
      </View>
      {stats.categories.length > 0 && (
        <View style={styles.section}>
          <Text variant="label" tone="muted">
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
                  <View style={[styles.fill, { backgroundColor: colors.primary, width: `${Math.max(pct, 3)}%` }]} />
                </View>
                <AmountText amount={roundCurrencyAmount(item.total)} variant="caption" style={styles.categoryAmount} />
              </View>
            );
          })}
        </View>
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
    <View style={[styles.stat, { backgroundColor: colors.surfaceSunken }]}>
      <Text variant="label" tone="muted" numberOfLines={1}>
        {label}
      </Text>
      <Text variant="heading" tone={tone} numberOfLines={1} adjustsFontSizeToFit>
        {value}
      </Text>
      <Text variant="caption" tone="muted" numberOfLines={1}>
        {note}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  bold: { fontWeight: '700' },
  togglesScroll: { marginHorizontal: -Gutter },
  toggles: { flexDirection: 'row', gap: Spacing.two, paddingHorizontal: Gutter },
  sheet: { flexGrow: 0, paddingBottom: Spacing.two },  section: { gap: Spacing.two },
  row: { flexDirection: 'row', alignItems: 'center', gap: Spacing.two, minHeight: 32 },
  inline: { flexDirection: 'row', alignItems: 'baseline', gap: Spacing.two },
  members: { flexDirection: 'row', alignItems: 'center', gap: Spacing.three },
  avatars: { flexDirection: 'row' },
  avatar: { marginRight: -8, borderWidth: 2, borderRadius: Radius.pill },
  balanceRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.three,
    paddingVertical: 12,
    borderBottomWidth: StyleSheet.hairlineWidth * 2,
  },
  balanceAmount: { fontSize: 17, lineHeight: 22 },
  // The receiver's small avatar sits on the payer's bottom-right edge, clear of the payer's initials.
  pair: { width: 56, height: 44 },
  pairTo: { position: 'absolute', left: 28, top: 18, borderWidth: 2, borderRadius: Radius.pill },
  trailing: { alignItems: 'flex-end', gap: Spacing.half },
  statsGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.two },
  stat: {
    flexBasis: '47%',
    flexGrow: 1,
    borderRadius: Radius.md,
    padding: 12,
    gap: Spacing.half,
  },
  categoryLabel: { width: 88 },
  track: { flex: 1, height: 6, borderRadius: Radius.pill, overflow: 'hidden' },
  fill: { height: '100%', borderRadius: Radius.pill },
  categoryAmount: { minWidth: 64, textAlign: 'right' },
});
