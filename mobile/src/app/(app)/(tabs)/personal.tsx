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
import { InkChip, InkHeader, InkSheet, InkTile } from '@/components/ui/ink';
import { withLedgerDates } from '@/components/ui/ledger';
import { LinkButton } from '@/components/ui/link-button';
import { Screen } from '@/components/ui/screen';
import { Skeleton } from '@/components/ui/skeleton';
import { Text } from '@/components/ui/text';
import { usePersonalInsights, usePersonalSummary } from '@/hooks/queries/use-personal';
import { useOnline } from '@/hooks/use-online';
import { useLanguage } from '@/i18n/language-context';
import { categoryLabelKey } from '@/lib/categories';
import { formatCurrency } from '@/lib/currency';
import { ledgerDate, monthName } from '@/lib/dates';
import { useIncludeGroup } from '@/preferences/include-group';
import { useTheme } from '@/theme/theme-context';
import { Radius, Spacing } from '@/theme/tokens';

export default function PersonalScreen() {
  const { t } = useLanguage();
  const { colors } = useTheme();
  const online = useOnline();
  const [period, setPeriod] = useState<MonthValue>(() => currentMonth());
  const [includeGroup, setIncludeGroup] = useIncludeGroup();
  const summary = usePersonalSummary(period.month, period.year, includeGroup);
  const insights = usePersonalInsights(period.month, period.year);

  return (
    <Screen ink edges={['top']} padded={false} onRefresh={() => Promise.all([summary.refetch(), insights.refetch()])} testID="personal-screen">
      <InkHeader>
        <Text variant="label" tone="onInkSecondary">
          {t('personal.title')}
        </Text>
        <MonthStepper value={period} onChange={setPeriod} onInk />
        {summary.data ? (
          <Totals summary={summary.data} />
        ) : summary.isError ? null : (
          <View style={styles.stack}>
            <Skeleton width={200} height={48} radius={Radius.md} color={colors.inkTile} />
            <Skeleton height={72} radius={Radius.lg} color={colors.inkTile} />
          </View>
        )}
        <IncludeGroupSwitch value={includeGroup} onChange={setIncludeGroup} onInk />
        {/* Q14: say what the expense total counts, since Home's numbers leave group shares out. */}
        <Text variant="caption" tone="onInkSecondary" testID="personal-scope">
          {includeGroup ? t('mobile.personal.includesGroupShares') : t('mobile.personal.personalOnly')}
        </Text>
      </InkHeader>

      <InkSheet>
        <View style={styles.actions}>
          <View style={styles.flex}>
            <Button
              testID="personal-add"
              title={t('personal.fab.addTransaction')}
              size="sm"
              icon={<Icon sf="plus" md="add" size={16} color={colors.onPrimary} />}
              onPress={() => router.push('/transaction')}
            />
          </View>
        </View>
        <View style={styles.actions}>
          <View style={styles.flex}>
            <Button
              testID="personal-paste"
              title={t('personal.fab.pasteMessage')}
              size="sm"
              variant="secondary"
              icon={<Icon sf="doc.on.clipboard" md="content_paste" size={16} color={colors.text} />}
              onPress={() => router.push('/personal-parse')}
            />
          </View>
          <View style={styles.flex}>
            <Button
              testID="personal-voice"
              title={t('personal.fab.voiceNote')}
              size="sm"
              variant="secondary"
              icon={<Icon sf="mic.fill" md="mic" size={16} color={colors.text} />}
              onPress={() => router.push({ pathname: '/personal-parse', params: { voice: '1' } })}
            />
          </View>
        </View>

        {!online && <Banner text={t('mobile.offline.banner')} />}

        {summary.data ? (
          <Sections summary={summary.data} insights={insights} period={period} />
        ) : summary.isError ? (
          <ErrorState testID="personal-error" error={summary.error} onRetry={() => summary.refetch()} />
        ) : (
          <View style={styles.stack} accessibilityLabel={t('common.loading')} testID="personal-loading">
            {[0, 1, 2].map((key) => (
              <Skeleton key={key} height={48} radius={Radius.md} />
            ))}
          </View>
        )}
      </InkSheet>
    </Screen>
  );
}

function Totals({ summary }: { summary: PersonalSummary }) {
  const { t } = useLanguage();
  const { totals } = summary;
  const net = totals.net.monthlyAmount;
  const netText = `${net >= 0 ? '+' : '−'}${formatCurrency(Math.abs(net))}`;

  return (
    <>
      <View testID="personal-net" accessible accessibilityLabel={`${t('personal.stats.net')}, ${netText.replace('−', '-')}`}>
        <Text variant="label" tone="onInkSecondary">
          {t('personal.stats.net')}
        </Text>
        <Text variant="hero" tone={net >= 0 ? 'inkPositive' : 'inkNegative'} numberOfLines={1} adjustsFontSizeToFit>
          {netText}
        </Text>
      </View>
      <InkChip
        text={`${Math.round(totals.savingsRate * 100)}% · ${t('personal.stats.savingsRate')}`}
        tone={totals.savingsRate >= 0 ? 'inkPositive' : 'inkNegative'}
      />
      <View style={styles.tiles}>
        <InkTile
          testID="personal-income"
          label={t('personal.stats.income')}
          value={formatCurrency(totals.income.monthlyAmount)}
          note={t('personal.stats.entries', { count: totals.income.monthlyCount })}
          tone="inkPositive"
        />
        <InkTile
          testID="personal-expense"
          label={t('personal.stats.expense')}
          value={formatCurrency(totals.expense.monthlyAmount)}
          note={t('personal.stats.entries', { count: totals.expense.monthlyCount })}
          tone="inkNegative"
        />
      </View>
    </>
  );
}

function Sections({
  summary,
  insights,
  period,
}: {
  summary: PersonalSummary;
  insights: ReturnType<typeof usePersonalInsights>;
  period: MonthValue;
}) {
  const { t } = useLanguage();
  const { colors } = useTheme();
  const { totals } = summary;
  const empty = summary.expenseByCategory.length === 0 && summary.incomeByCategory.length === 0;

  return (
    <>
      {summary.recentTransactions.length > 0 && (
        <View testID="personal-recent">
          <View style={styles.sectionHead}>
            <Text variant="heading" style={styles.flex}>
              {t('personal.recent')}
            </Text>
            <LinkButton
              testID="personal-view-all"
              title={t('personal.viewAll')}
              onPress={() =>
                router.push({ pathname: '/transactions', params: { month: String(period.month), year: String(period.year) } })
              }
            />
          </View>
          {/* The 8 most recent of all time, not of the chosen month (API_CONTRACT §2.2F), as on the web. */}
          {withLedgerDates(summary.recentTransactions, (txn) => ledgerDate(txn.transactionDate, t, { utc: true })).map((row) => (
            <TransactionRow key={row.item.id} txn={row.item} date={row.date} showDate={row.showDate} />
          ))}
        </View>
      )}

      {empty && (
        <EmptyState
          icon={<Icon sf="chart.pie" md="pie_chart" size={32} color={colors.textMuted} />}
          title={t('personal.empty.title')}
          description={t('personal.empty.description')}
          testID="personal-empty"
        />
      )}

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
    <Card testID="personal-insights" style={{ backgroundColor: colors.primarySoft, borderColor: colors.primarySoft }}>
      <View style={styles.row}>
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
      <View style={styles.row}>
        <Text variant="label" tone="muted" style={styles.flex}>
          {t('personal.trend')}
        </Text>
        <View style={[styles.dot, { backgroundColor: colors.positive }]} />
        <Text variant="caption" tone="positive">
          {t('personal.stats.income')}
        </Text>
        <View style={[styles.dot, { backgroundColor: colors.negative }]} />
        <Text variant="caption" tone="negative">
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
              <Text variant="caption" tone="muted">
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
    <View testID={testID} style={styles.section}>
      <Text variant="label" tone="muted">
        {title}
      </Text>
      {/* Keyed by position: legacy mixed-case income rows can repeat a category (API_CONTRACT §2.2F). */}
      {items.map((item, index) => {
        const pct = total > 0 ? (item.amount / total) * 100 : 0;
        return (
          <View key={`${item.category}-${index}`} style={[styles.categoryRow, { borderBottomColor: colors.border }]}>
            <View style={styles.row}>
              <View style={[styles.categoryIcon, { backgroundColor: colors.surfaceSunken }]}>
                <CategoryIcon category={item.category} type={income ? 'INCOME' : 'EXPENSE'} size={18} color={colors.textSecondary} />
              </View>
              <View style={styles.flex}>
                <Text variant="bodyStrong" numberOfLines={1}>
                  {t(categoryLabelKey(item.category))}
                </Text>
                <Text variant="caption" tone="muted">
                  {t('personal.categoryEntries', { count: item.count })}
                </Text>
              </View>
              <AmountText amount={item.amount} variant="bodyStrong" tone={income ? 'positive' : 'default'} style={styles.bold} />
            </View>
            <View style={[styles.track, { backgroundColor: colors.surfaceSunken }]}>
              <View style={[styles.fill, { width: `${Math.min(pct, 100)}%`, backgroundColor: color }]} />
            </View>
          </View>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  bold: { fontWeight: '700' },
  actions: { flexDirection: 'row', gap: Spacing.two },
  stack: { gap: Spacing.three },
  tiles: { flexDirection: 'row', gap: Spacing.two },
  section: { gap: Spacing.one },
  sectionHead: { flexDirection: 'row', alignItems: 'center', gap: Spacing.two },
  row: { flexDirection: 'row', alignItems: 'center', gap: Spacing.two },
  insight: { flexDirection: 'row', alignItems: 'flex-start', gap: Spacing.two },
  dot: { width: 8, height: 8, borderRadius: Radius.pill, marginTop: 2 },
  bars: { flexDirection: 'row', alignItems: 'flex-end', gap: Spacing.two, height: 112 },
  barColumn: { flex: 1, alignItems: 'center', gap: Spacing.one },
  barPair: { height: 88, width: '100%', flexDirection: 'row', alignItems: 'flex-end', justifyContent: 'center', gap: 2 },
  bar: { width: '45%', borderTopLeftRadius: Radius.sm / 2, borderTopRightRadius: Radius.sm / 2 },
  categoryRow: { gap: Spacing.two, paddingVertical: 12, borderBottomWidth: StyleSheet.hairlineWidth * 2 },
  categoryIcon: { width: 40, height: 40, borderRadius: Radius.md, alignItems: 'center', justifyContent: 'center' },
  track: { height: 6, borderRadius: Radius.pill, overflow: 'hidden', marginLeft: 48 },
  fill: { height: '100%', borderRadius: Radius.pill },
});
