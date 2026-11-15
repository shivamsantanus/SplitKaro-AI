import { useState, type ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';

import { ApiError, NetworkError } from '@/api/client';
import { AmountText } from '@/components/ui/amount-text';
import { Avatar } from '@/components/ui/avatar';
import { Badge } from '@/components/ui/badge';
import { Banner } from '@/components/ui/banner';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Chip } from '@/components/ui/chip';
import { EmptyState } from '@/components/ui/empty-state';
import { ErrorState } from '@/components/ui/error-state';
import { InkChip, InkHeader, InkTile } from '@/components/ui/ink';
import { Input } from '@/components/ui/input';
import { LedgerMonth, LedgerRow } from '@/components/ui/ledger';
import { LinkButton } from '@/components/ui/link-button';
import { ListItem } from '@/components/ui/list-item';
import { Screen } from '@/components/ui/screen';
import { Segmented } from '@/components/ui/segmented';
import { Sheet } from '@/components/ui/sheet';
import { Skeleton } from '@/components/ui/skeleton';
import { Text } from '@/components/ui/text';
import { useLanguage } from '@/i18n/language-context';
import { LANGUAGE_NAMES, LANGUAGES, type TranslationKey } from '@/i18n/translations';
import { EXPENSE_CATEGORIES, INCOME_CATEGORIES } from '@/lib/categories';
import { formatDate, formatMonthYear, ledgerDate } from '@/lib/dates';
import { ACCENT_NAMES, ACCENTS, THEME_MODES, type Accent } from '@/theme/palette';
import { useTheme } from '@/theme/theme-context';
import { Radius, Spacing, Typography, type TypographyVariant } from '@/theme/tokens';

// Dev builds only (the route is guarded by __DEV__). Section titles are component names, not copy;
// everything a user would read comes from the locale files, so switching language shows coverage.
const ACCENT_LABEL: Record<Accent, TranslationKey> = {
  emerald: 'profile.themeEmerald',
  ocean: 'profile.themeOcean',
  violet: 'profile.themeViolet',
  sunset: 'profile.themeSunset',
  rose: 'profile.themeRose',
  teal: 'profile.themeTeal',
};

const SAMPLE_ERRORS = [
  new ApiError(409, 'Settle all balances before deleting this group', 'GROUP_UNSETTLED'),
  new ApiError(400, 'Description must be 200 characters or fewer'),
  new ApiError(400, 'You can add at most 25 people at once'),
  new NetworkError('timeout', null),
];

export default function KitchenSinkScreen() {
  const { t, language, setLanguage } = useLanguage();
  const { mode, setMode, accent, setAccent } = useTheme();
  const [category, setCategory] = useState<string>('FOOD');
  const [name, setName] = useState('');
  const [amount, setAmount] = useState('');
  const [note, setNote] = useState('');
  const [sheetOpen, setSheetOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [errorIndex, setErrorIndex] = useState(0);
  const now = new Date();

  return (
    <Screen testID="kitchen-sink">
      <Section title="Theme · Language">
        <Segmented
          testID="ks-mode"
          options={THEME_MODES.map((value) => ({ value, label: t(`mobile.appearance.${value}`) }))}
          value={mode}
          onChange={setMode}
        />
        <Segmented
          testID="ks-language"
          options={LANGUAGES.map((value) => ({ value, label: LANGUAGE_NAMES[value] }))}
          value={language}
          onChange={setLanguage}
        />
        <View style={styles.wrap}>
          {ACCENT_NAMES.map((value) => (
            <View key={value} style={styles.swatchRow}>
              <View style={[styles.swatch, { backgroundColor: ACCENTS[value].primary }]} />
              <Chip testID={`ks-accent-${value}`} label={t(ACCENT_LABEL[value])} selected={accent === value} onPress={() => setAccent(value)} />
            </View>
          ))}
        </View>
      </Section>

      <Section title="Text">
        {(Object.keys(Typography) as TypographyVariant[]).map((variant) => (
          <Text key={variant} variant={variant}>
            {variant === 'amount' || variant === 'display' ? '₹12,34,567.5' : t('app.tagline')}
          </Text>
        ))}
        <View style={styles.wrap}>
          {(['default', 'secondary', 'muted', 'primary', 'positive', 'negative', 'warning', 'danger'] as const).map((tone) => (
            <Text key={tone} tone={tone} variant="caption">
              {tone}
            </Text>
          ))}
        </View>
      </Section>

      <Section title="AmountText (Q24: owed = emerald, owe = rose, never the accent)">
        <View style={styles.between}>
          <Text>{t('groups.youAreOwedShort')}</Text>
          <AmountText amount={1234.5} tone="balance" signed />
        </View>
        <View style={styles.between}>
          <Text>{t('groups.youOweShort')}</Text>
          <AmountText amount={-99999999.99} tone="balance" signed />
        </View>
        <View style={styles.between}>
          <Text>{t('groups.settledUp')}</Text>
          <AmountText amount={0.004} tone="balance" signed />
        </View>
        <AmountText amount={33.333333333333336} variant="display" />
      </Section>

      <Section title="Button">
        <Button title={t('common.save')} onPress={() => {}} />
        <Button title={t('common.cancel')} variant="secondary" onPress={() => {}} />
        <Button title={t('groups.createGroup')} variant="ghost" onPress={() => {}} />
        <Button title={t('common.delete')} variant="danger" onPress={() => {}} />
        <Button title={t('mobile.settle.payWithUpi')} variant="outline" onPress={() => {}} />
        <View style={styles.wrap}>
          <Button title={t('groupDetail.settle')} size="sm" onPress={() => {}} />
          <Button title={t('common.saving')} size="sm" variant="secondary" loading onPress={() => {}} />
          <Button title={t('common.edit')} size="sm" variant="secondary" disabled onPress={() => {}} />
        </View>
      </Section>

      <Section title="InkHeader · InkTile · InkChip (Phase 12; money on ink never uses the accent)">
        <View style={styles.inkDemo}>
          <InkHeader style={styles.inkDemoHeader}>
            <Text variant="label" tone="onInkSecondary">
              {t('personal.stats.net')}
            </Text>
            <Text variant="hero" tone="inkPositive">
              +₹12,480
            </Text>
            <InkChip text={`31% · ${t('personal.stats.savingsRate')}`} />
            <View style={styles.wrap}>
              <InkTile label={t('personal.stats.income')} value="₹40,000" tone="inkPositive" />
              <InkTile label={t('personal.stats.expense')} value="₹27,520" tone="inkNegative" />
            </View>
            <Button title={t('groupDetail.insights.title')} variant="onInk" size="sm" onPress={() => {}} />
          </InkHeader>
        </View>
      </Section>

      <Section title="LedgerRow · LedgerMonth · LinkButton">
        <LinkButton title={t('dashboard.viewAll')} onPress={() => {}} />
        <View>
          <LedgerMonth label={formatMonthYear(now.getMonth() + 1, now.getFullYear(), t)} />
          <LedgerRow
            date={ledgerDate(now.toISOString(), t)}
            showDate
            title="Beach shack dinner"
            subtitle={t('groupDetail.activity.paidBy', { name: 'Priya' })}
            amount={<AmountText amount={-800} signed tone="negative" variant="bodyStrong" />}
            note={t('groupDetail.activity.youOwe')}
          />
          <LedgerRow
            date={ledgerDate(now.toISOString(), t)}
            showDate={false}
            payment
            title={t('mobile.feed.paid', { payer: 'Neha', receiver: t('groupDetail.addExpenseModal.you') })}
            amount={<AmountText amount={600} tone="positive" variant="bodyStrong" />}
          />
        </View>
      </Section>

      <Section title="Input">
        <Input
          testID="ks-input-name"
          label={t('profile.name')}
          placeholder={t('profile.namePlaceholder')}
          value={name}
          onChangeText={setName}
          maxLength={100}
          showCount
          error={name.trim() ? undefined : t('apiErrors.fieldRequired', { field: t('apiErrors.fields.name') })}
        />
        <Input
          label={t('groupDetail.addExpenseModal.totalAmount')}
          placeholder={t('groupDetail.addExpenseModal.amountPlaceholder')}
          value={amount}
          onChangeText={setAmount}
          keyboardType="decimal-pad"
          hint={t('profile.upiDescription')}
        />
        <Input label={t('profile.email')} value="test@example.com" editable={false} />
      </Section>

      <Section title="Card · ListItem · Avatar · Badge">
        <Card>
          <ListItem
            title="Aarav Sharma"
            subtitle={t('groups.people.owesYou')}
            leading={<Avatar name="Aarav Sharma" />}
            trailing={<AmountText amount={250} tone="balance" variant="bodyStrong" signed />}
            onPress={() => {}}
          />
          <ListItem
            title="प्रिया"
            subtitle={t('groupDetail.formerMember')}
            leading={<Avatar name="प्रिया" />}
            trailing={<AmountText amount={-80.5} tone="balance" variant="bodyStrong" signed />}
          />
          <ListItem title="Ravi" subtitle={t('groups.status.settled')} leading={<Avatar name="Ravi" guest />} trailing={<Badge label={t('groups.status.settled')} />} />
        </Card>
        <View style={styles.wrap}>
          <Badge label={t('groups.status.owed')} tone="positive" />
          <Badge label={t('groups.status.youOwe')} tone="negative" />
          <Badge label={t('groups.status.settled')} tone="neutral" />
          <Badge label={t('groups.archived')} tone="primary" />
          <Badge label={t('groupDetail.formerMember')} tone="warning" />
        </View>
        <View style={styles.wrap}>
          {['प्रिया', 'शिवम कुमार', 'ଶିବମ', 'ସ୍ମିତା', 'Diya Patel', 'ravi', 'RA', ''].map((sample) => (
            <Avatar key={sample} name={sample} size={36} />
          ))}
        </View>
      </Section>

      <Section title="Chip · Segmented">
        <View style={styles.wrap}>
          {[...EXPENSE_CATEGORIES, ...INCOME_CATEGORIES].map((item) => (
            <Chip key={item.value} label={t(item.labelKey)} selected={category === item.value} onPress={() => setCategory(item.value)} />
          ))}
          <Chip label="Ravi" guest selected={category === 'guest'} onPress={() => setCategory('guest')} />
        </View>
        <Segmented
          options={[
            { value: 'personal', label: t('dashboard.tabs.personal') },
            { value: 'groups', label: t('dashboard.tabs.groups') },
          ]}
          value="groups"
          onChange={() => {}}
        />
      </Section>

      <Section title="Dates">
        <Text>{formatDate(now.toISOString(), t)}</Text>
        <Text>{formatDate('2026-10-01T00:00:00.000Z', t, { utc: true })}</Text>
        <Text>{formatMonthYear(now.getMonth() + 1, now.getFullYear(), t)}</Text>
      </Section>

      <Section title="Banner · EmptyState · ErrorState">
        <Banner text={t('mobile.offline.banner')} />
        <Banner text={t('apiErrors.leaveUnsettled')} tone="danger" />
        <Card>
          <EmptyState
            title={t('groups.empty.title')}
            description={t('groups.empty.description')}
            action={{ label: t('groups.createGroup'), onPress: () => {} }}
          />
        </Card>
        <Card>
          <ErrorState error={SAMPLE_ERRORS[errorIndex]} onRetry={() => setErrorIndex((errorIndex + 1) % SAMPLE_ERRORS.length)} />
        </Card>
      </Section>

      <Section title="Skeleton">
        <Button title={t('common.loading')} size="sm" variant="secondary" onPress={() => setLoading(!loading)} />
        {loading ? (
          <Text>{t('common.done')}</Text>
        ) : (
          <View style={styles.skeletons}>
            <Skeleton height={20} width="60%" />
            <Skeleton height={14} />
            <Skeleton height={14} width="80%" />
            <Skeleton height={48} radius={24} width={48} />
          </View>
        )}
      </Section>

      <Section title="Sheet">
        <Button testID="ks-open-sheet" title={t('groupDetail.addExpenseModal.title')} variant="secondary" onPress={() => setSheetOpen(true)} />
        <Sheet testID="ks-sheet" visible={sheetOpen} onClose={() => setSheetOpen(false)} title={t('groupDetail.addExpenseModal.title')}>
          <Input
            label={t('groupDetail.addExpenseModal.descriptionLabel')}
            placeholder={t('groupDetail.addExpenseModal.descriptionPlaceholder')}
            value={note}
            onChangeText={setNote}
            maxLength={200}
            showCount
          />
          <View style={styles.wrap}>
            {EXPENSE_CATEGORIES.slice(0, 4).map((item) => (
              <Chip key={item.value} label={t(item.labelKey)} selected={category === item.value} onPress={() => setCategory(item.value)} />
            ))}
          </View>
          <Button testID="ks-close-sheet" title={t('groupDetail.addExpenseModal.save')} onPress={() => setSheetOpen(false)} />
        </Sheet>
      </Section>

      <Text variant="caption" tone="muted" align="center">
        {`${language} · ${mode} · ${accent}`}
      </Text>
    </Screen>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <View style={styles.section}>
      <Text variant="label" tone="secondary">
        {title}
      </Text>
      {children}
    </View>
  );
}

const styles = StyleSheet.create({
  section: { gap: Spacing.two, marginBottom: Spacing.three },
  wrap: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.two, alignItems: 'center' },
  between: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  swatchRow: { flexDirection: 'row', alignItems: 'center', gap: Spacing.one },
  swatch: { width: 14, height: 14, borderRadius: 7 },
  skeletons: { gap: Spacing.two },
  inkDemo: { borderRadius: Radius.card, overflow: 'hidden' },
  inkDemoHeader: { paddingBottom: Spacing.three },
});
