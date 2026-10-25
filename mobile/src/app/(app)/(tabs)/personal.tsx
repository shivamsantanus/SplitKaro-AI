import { router } from 'expo-router';
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import type { CategoryTotal, PersonalInsights, PersonalSummary } from '@/api/types';
import { CategoryIcon } from '@/components/category-icon';
import { currentMonth, IncludeGroupSwitch, MonthStepper, type MonthValue } from '@/components/personal/month-stepper';
import { TransactionRow } from '@/components/personal/transaction-row';
import { AmountText } from '@/components/ui/amount-text';
import { Banner } from '@/components/ui/banner';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { ErrorState } from '@/components/ui/error-state';
import { Icon } from '@/components/ui/icon';
import { Screen } from '@/components/ui/screen';
import { Skeleton } from '@/components/ui/skeleton';
import { Text } from '@/components/ui/text';
import { useMe } from '@/hooks/queries/use-me';
import { usePersonalInsights, usePersonalSummary } from '@/hooks/queries/use-personal';
import { useOnline } from '@/hooks/use-online';
import { useLanguage } from '@/i18n/language-context';
import { categoryLabelKey } from '@/lib/categories';
import { formatCurrency } from '@/lib/currency';
import { monthName } from '@/lib/dates';
import { useIncludeGroup } from '@/preferences/include-group';
import { useTheme } from '@/theme/theme-context';
import { Radius, Spacing } from '@/theme/tokens';

export default function PersonalScreen() {
  const { t } = useLanguage();
  const { colors } = useTheme();
  const online = useOnline();
  const me = useMe();
  const [period, setPeriod] = useState<MonthValue>(() => currentMonth());
  const [includeGroup, setIncludeGroup] = useIncludeGroup();
  const summary = usePersonalSummary(period.month, period.year, includeGroup);
  const insights = usePersonalInsights(period.month, period.year);
  const firstName = me.data?.name?.trim().split(/\s+/)[0] || t('mobile.dashboard.fallbackName');

  return (
    <Screen edges={['top']} onRefresh={() => Promise.all([summary.refetch(), insights.refetch()])} testID="personal-screen">
      <View style={styles.heading}>
        <Text variant="title">{t('personal.title')}</Text>
        <Text tone="secondary">{t('personal.subtitle', { name: firstName })}</Text>
      </View>

      <Button
        testID="personal-add"
        title={t('personal.fab.addTransaction')}
        size="sm"
        icon={<Icon sf="plus" md="add" size={16} color={colors.onPrimary} />}
        onPress={() => router.push('/transaction')}
      />
      <View style={styles.actions}>
        <View style={styles.flex}>
          <Button
            testID="personal-paste"
            title={t('personal.fab.pasteMessage')}
            size="sm"
            variant="secondary"
            onPress={() => router.push('/personal-parse')}
          />
        </View>
        <View style={styles.flex}>
          <Button
            testID="personal-voice"
            title={t('personal.fab.voiceNote')}
            size="sm"
            variant="secondary"
            icon={<Icon sf="mic.fill" md="mic" size={16} color={colors.primaryText} />}
            onPress={() => router.push({ pathname: '/personal-parse', params: { voice: '1' } })}
          />
        </View>
      </View>

      {!online && <Banner text={t('mobile.offline.banner')} />}
      <MonthStepper value={period} onChange={setPeriod} />
      <IncludeGroupSwitch value={includeGroup} onChange={setIncludeGroup} />

      {summary.data ? (
        <Summary summary={summary.data} insights={insights} period={period} includeGroup={includeGroup} />
      ) : summary.isError ? (
        <ErrorState testID="personal-error" error={summary.error} onRetry={() => summary.refetch()} />
      ) : (
        <View style={styles.stack} accessibilityLabel={t('common.loading')} testID="personal-loading">
          <Skeleton height={112} radius={Radius.card} />
          <Skeleton height={96} radius={Radius.card} />
          <Skeleton height={200} radius={Radius.card} />
        </View>
      )}
    </Screen>
  );
}

function Summary({
  summary,
  insights,
  period,
  includeGroup,
}: {
  summary: PersonalSummary;
  insights: ReturnType<typeof usePersonalInsights>;
  period: MonthValue;
  includeGroup: boolean;
}) {
  const { t } = useLanguage();
  const { colors } = useTheme();
  const { totals } = summary;
  const net = totals.net.monthlyAmount;
  const empty = summary.expenseByCategory.length === 0 && summary.incomeByCategory.length === 0;

  return (
    <>
      <View style={styles.statsRow}>
        <Card style={styles.flex} testID="personal-income">
          <Text variant="label" tone="positive">
            {t('personal.stats.income')}
          </Text>
          <AmountText amount={totals.income.monthlyAmount} tone="positive" numberOfLines={1} adjustsFontSizeToFit />
          <Text variant="caption" tone="secondary">
            {t('personal.stats.entries', { count: totals.income.monthlyCount })}
          </Text>
        </Card>
        <Card style={styles.flex} testID="personal-expense">
          <Text variant="label" tone="negative">
            {t('personal.stats.expense')}
          </Text>
          <AmountText amount={totals.expense.monthlyAmount} tone="negative" numberOfLines={1} adjustsFontSizeToFit />
          <Text variant="caption" tone="secondary">
            {t('personal.stats.entries', { count: totals.expense.monthlyCount })}
          </Text>
        </Card>
      </View>
      {/* Q14: say what the expense total counts, since Home's numbers leave group shares out. */}
      <Text variant="caption" tone="secondary" testID="personal-scope">
        {includeGroup ? t('mobile.personal.includesGroupShares') : t('mobile.personal.personalOnly')}
      </Text>

      <Card testID="personal-net">
        <View style={styles.netRow}>
          <View style={styles.flex}>
            <Text variant="label" tone="secondary">
              {t('personal.stats.net')}
            </Text>
            <Text variant="amount" tone={net >= 0 ? 'positive' : 'negative'}>
              {`${net >= 0 ? '+' : '−'}${formatCurrency(Math.abs(net))}`}
            </Text>
          </View>
          <View style={styles.right}>
            <Text variant="label" tone="secondary">
              {t('personal.stats.savingsRate')}
            </Text>
            <Text variant="amount" tone={totals.savingsRate >= 0 ? 'positive' : 'negative'}>
              {`${Math.round(totals.savingsRate * 100)}%`}
            </Text>
          </View>
        </View>
      </Card>

      <InsightsCard insights={insights} />

      <Trend summary={summary} />

      {summary.expenseByCategory.length > 0 && (
        <CategoryBars
          title={t('personal.byCategory')}
          items={summary.expenseByCategory}
          total={totals.expense.monthlyAmount}
          color={colors.primary}
          testID="personal-by-category"
        />
      )}
      {summary.incomeByCategory.length > 0 && (
        <CategoryBars
          title={t('personal.byIncomeSource')}
          items={summary.incomeByCategory}
          total={totals.income.monthlyAmount}
          color={colors.positive}
          income
          testID="personal-by-income"
        />
      )}

      {empty && (
        <EmptyState
          icon={<Icon sf="chart.pie" md="pie_chart" size={32} color={colors.textMuted} />}
          title={t('personal.empty.title')}
          description={t('personal.empty.description')}
          testID="personal-empty"
        />
      )}

      {summary.recentTransactions.length > 0 && (
        <Card testID="personal-recent">
          <View style={styles.netRow}>
            <Text variant="label" tone="secondary" style={styles.flex}>
              {t('personal.recent')}
            </Text>
            <Text
              variant="label"
              tone="primary"
              accessibilityRole="link"
              testID="personal-view-all"
              onPress={() =>
                router.push({ pathname: '/transactions', params: { month: String(period.month), year: String(period.year) } })
              }
              style={styles.viewAll}>
              {t('personal.viewAll')}
            </Text>
          </View>
          {/* The 8 most recent of all time, not of the chosen month (API_CONTRACT §2.2F), as on the web. */}
          {summary.recentTransactions.map((txn) => (
            <TransactionRow key={txn.id} txn={txn} />
          ))}
        </Card>
      )}
    </>
  );
}

// Shown while loading, or when there is something to say; hidden on 400/429 or an AI failure, as on the web.
function InsightsCard({ insights }: { insights: ReturnType<typeof usePersonalInsights> }) {
  const { t } = useLanguage();
  const { colors } = useTheme();
  const data: PersonalInsights | undefined = insights.data;
  if (!insights.isPending && !(data && !data.empty && data.insights.length > 0)) return null;

  return (
    <Card testID="personal-insights">
      <View style={styles.netRow}>
        <Icon sf="sparkles" md="auto_awesome" size={16} color={colors.primaryText} />
        <Text variant="label" tone="primary">
          {t('personal.insights.title')}
        </Text>
      </View>
      {insights.isPending || !data ? (
        <Text variant="caption" tone="secondary">
          {t('personal.insights.loading')}
        </Text>
      ) : (
        <>
          {data.summary ? <Text variant="bodyStrong">{data.summary}</Text> : null}
          {data.insights.map((item, index) => (
            <View key={index} style={styles.insight}>
              <View
                style={[
                  styles.dot,
                  {
                    backgroundColor:
                      item.tone === 'positive' ? colors.positive : item.tone === 'watch' ? colors.negative : colors.borderStrong,
                  },
                ]}
              />
              <Text tone="secondary" style={styles.flex}>
                {item.text}
              </Text>
            </View>
          ))}
          <Text variant="caption" tone="muted">
            {t('personal.insights.disclaimer')}
          </Text>
        </>
      )}
    </Card>
  );
}

function Trend({ summary }: { summary: PersonalSummary }) {
  const { t } = useLanguage();
  const { colors } = useTheme();
  if (summary.monthlySummary.length === 0) return null;
  const max = Math.max(...summary.monthlySummary.flatMap((entry) => [entry.income, entry.expense]), 1);
  // A non-zero bar is at least 4% tall, so a small month stays visible (the web's rule).
  const height = (value: number) => (value > 0 ? Math.max((value / max) * 100, 4) : 0);

  return (
    <Card testID="personal-trend">
      <View style={styles.netRow}>
        <Text variant="label" tone="secondary" style={styles.flex}>
          {t('personal.trend')}
        </Text>
        <View style={[styles.dot, { backgroundColor: colors.positive }]} />
        <Text variant="label" tone="positive">
          {t('personal.stats.income')}
        </Text>
        <View style={[styles.dot, { backgroundColor: colors.negative }]} />
        <Text variant="label" tone="negative">
          {t('personal.stats.expense')}
        </Text>
      </View>
      <View style={styles.bars}>
        {summary.monthlySummary.map((entry) => {
          const month = Number(entry.month.split('-')[1]);
          return (
            <View
              key={entry.month}
              style={styles.barColumn}
              accessible
              accessibilityLabel={`${monthName(month, t)}: ${t('personal.stats.income')} ${formatCurrency(entry.income)}, ${t('personal.stats.expense')} ${formatCurrency(entry.expense)}`}>
              <View style={styles.barPair}>
                <View style={[styles.bar, { height: `${height(entry.income)}%`, backgroundColor: colors.positive }]} />
                <View style={[styles.bar, { height: `${height(entry.expense)}%`, backgroundColor: colors.negative }]} />
              </View>
              <Text variant="label" tone="muted">
                {monthName(month, t, 'short')}
              </Text>
            </View>
          );
        })}
      </View>
    </Card>
  );
}

function CategoryBars({
  title,
  items,
  total,
  color,
  income = false,
  testID,
}: {
  title: string;
  items: CategoryTotal<string>[];
  total: number;
  color: string;
  income?: boolean;
  testID: string;
}) {
  const { t } = useLanguage();
  const { colors } = useTheme();
  return (
    <Card testID={testID}>
      <Text variant="label" tone="secondary">
        {title}
      </Text>
      {/* Keyed by position: legacy mixed-case income rows can repeat a category (API_CONTRACT §2.2F). */}
      {items.map((item, index) => {
        const pct = total > 0 ? (item.amount / total) * 100 : 0;
        return (
          <View key={`${item.category}-${index}`} style={styles.categoryRow}>
            <View style={styles.netRow}>
              <CategoryIcon category={item.category} type={income ? 'INCOME' : 'EXPENSE'} size={16} color={color} />
              <View style={styles.flex}>
                <Text variant="bodyStrong" numberOfLines={1}>
                  {t(categoryLabelKey(item.category))}
                </Text>
                <Text variant="caption" tone="secondary">
                  {t('personal.categoryEntries', { count: item.count })}
                </Text>
              </View>
              <AmountText amount={item.amount} variant="bodyStrong" tone={income ? 'positive' : 'default'} />
            </View>
            <View style={[styles.track, { backgroundColor: colors.surfaceSunken }]}>
              <View style={[styles.fill, { width: `${Math.min(pct, 100)}%`, backgroundColor: color }]} />
            </View>
          </View>
        );
      })}
    </Card>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  heading: { gap: Spacing.half },
  actions: { flexDirection: 'row', gap: Spacing.two },
  stack: { gap: Spacing.three },
  statsRow: { flexDirection: 'row', gap: Spacing.three },
  netRow: { flexDirection: 'row', alignItems: 'center', gap: Spacing.two },
  right: { alignItems: 'flex-end' },
  viewAll: { paddingVertical: Spacing.one },
  insight: { flexDirection: 'row', alignItems: 'flex-start', gap: Spacing.two },
  dot: { width: 8, height: 8, borderRadius: Radius.pill, marginTop: 2 },
  bars: { flexDirection: 'row', alignItems: 'flex-end', gap: Spacing.two, height: 112 },
  barColumn: { flex: 1, alignItems: 'center', gap: Spacing.one },
  barPair: { height: 88, width: '100%', flexDirection: 'row', alignItems: 'flex-end', justifyContent: 'center', gap: 2 },
  bar: { width: '45%', borderTopLeftRadius: Radius.sm / 2, borderTopRightRadius: Radius.sm / 2 },
  categoryRow: { gap: Spacing.one },
  track: { height: 8, borderRadius: Radius.pill, overflow: 'hidden' },
  fill: { height: '100%', borderRadius: Radius.pill },
});
