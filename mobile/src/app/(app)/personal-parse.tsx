import { router, Stack, useLocalSearchParams } from 'expo-router';
import { useHeaderHeight } from 'expo-router/react-navigation';
import { useEffect, useRef, useState } from 'react';
import { KeyboardAvoidingView, ScrollView, StyleSheet, View } from 'react-native';

import { ApiError } from '@/api/client';
import { errorMessage } from '@/api/error-message';
import type { ParsedTransaction, TransactionCategory, TransactionType } from '@/api/types';
import { DateField } from '@/components/expense/date-field';
import { amountProblemMessage } from '@/components/expense/form-errors';
import { Banner } from '@/components/ui/banner';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Chip } from '@/components/ui/chip';
import { Input } from '@/components/ui/input';
import { Screen } from '@/components/ui/screen';
import { Segmented } from '@/components/ui/segmented';
import { Text } from '@/components/ui/text';
import { VoiceButton } from '@/components/voice-button';
import { useBatchCreatePersonal, useParsePersonal } from '@/hooks/mutations/use-personal-mutations';
import { useVoiceInput } from '@/hooks/use-voice-input';
import { useLanguage } from '@/i18n/language-context';
import { EXPENSE_CATEGORIES, INCOME_CATEGORIES } from '@/lib/categories';
import { localDateString } from '@/lib/dates';
import { DESCRIPTION_MAX, amountInputText, fromPaise, parseAmountInput } from '@/lib/money';
import { useTheme } from '@/theme/theme-context';
import { Radius, Spacing } from '@/theme/tokens';

// The server rejects longer text (API_CONTRACT §2.2F).
const TEXT_MAX = 3000;
// /batch takes at most 100 entries.
const BATCH_MAX = 100;

type Draft = {
  key: number;
  description: string;
  amountText: string;
  type: TransactionType;
  category: TransactionCategory;
  date: Date;
  dateReplaced: boolean;
};

function toDraft(item: ParsedTransaction, key: number): Draft {
  const [year, month, day] = item.transactionDate.split('-').map(Number);
  return {
    key,
    description: item.description,
    amountText: item.amount > 0 ? amountInputText(item.amount) : '',
    type: item.type === 'INCOME' ? 'INCOME' : 'EXPENSE',
    category: item.category,
    date: new Date(year, month - 1, day),
    dateReplaced: item.dateReplaced === true,
  };
}

// /personal-parse: the web's "Paste a message". Nothing is saved until the reviewed rows go to /batch.
export default function PersonalParseScreen() {
  const { t } = useLanguage();
  const headerHeight = useHeaderHeight();
  const parse = useParsePersonal();
  const save = useBatchCreatePersonal();
  // Text shared from another app (src/sharing/incoming-share.ts) arrives as a param; each share opens its own screen.
  const params = useLocalSearchParams<{ text?: string; voice?: string }>();
  const [text, setText] = useState(() => (typeof params.text === 'string' ? params.text.slice(0, TEXT_MAX) : ''));
  const [drafts, setDrafts] = useState<Draft[] | null>(null);
  const [rowErrors, setRowErrors] = useState<Record<number, string>>({});
  const [formError, setFormError] = useState<string | undefined>();
  // Rows past the /batch limit that were left out of the review.
  const [dropped, setDropped] = useState(0);
  const submitting = useRef(false);

  const runParse = (input = text) => {
    const message = input.trim();
    if (!message) {
      setFormError(t('messageModal.errors.empty'));
      return;
    }
    if (parse.isPending) return;
    setFormError(undefined);
    parse.mutate(message, {
      onSuccess: ({ expenses }) => {
        setRowErrors({});
        setDropped(Math.max(expenses.length - BATCH_MAX, 0));
        setDrafts(expenses.slice(0, BATCH_MAX).map(toDraft));
      },
    });
  };

  // As on the web's voice entry, what was said goes straight to the parser; rows are still reviewed before saving.
  const voice = useVoiceInput({
    maxLength: TEXT_MAX,
    onText: (spoken) => {
      setText(spoken);
      setFormError(undefined);
    },
    onDone: runParse,
  });
  // Opened from the Personal tab's "Voice Note": start listening at once, one time only.
  const startVoice = params.voice === '1';
  const voiceStarted = useRef(false);
  useEffect(() => {
    if (!startVoice || voiceStarted.current) return;
    voiceStarted.current = true;
    voice.toggle();
  }, [startVoice, voice]);

  const change = (key: number, patch: Partial<Draft>) =>
    setDrafts((current) => current?.map((draft) => (draft.key === key ? { ...draft, ...patch } : draft)) ?? null);

  const submit = () => {
    if (!drafts || drafts.length === 0 || save.isPending || submitting.current) return;
    const errors: Record<number, string> = {};
    const items = drafts.map((draft) => {
      const amount = parseAmountInput(draft.amountText);
      if ('problem' in amount) errors[draft.key] = amountProblemMessage(amount.problem, t);
      else if (!draft.description.trim()) {
        errors[draft.key] = t('apiErrors.fieldRequired', { field: t('apiErrors.fields.description') });
      }
      return {
        amount: 'paise' in amount ? fromPaise(amount.paise) : 0,
        description: draft.description.trim(),
        type: draft.type,
        category: draft.category,
        transactionDate: localDateString(draft.date),
      };
    });
    setRowErrors(errors);
    setFormError(undefined);
    if (Object.keys(errors).length > 0) return;

    submitting.current = true;
    save.mutate(items, {
      onSuccess: () => router.back(),
      onError: (error) =>
        setFormError(
          error instanceof ApiError && error.code === 'IDEMPOTENCY_KEY_REUSED' ? t('common.alreadySubmitted') : errorMessage(error, t),
        ),
      onSettled: () => {
        submitting.current = false;
      },
    });
  };

  return (
    <KeyboardAvoidingView style={styles.flex} behavior="padding" keyboardVerticalOffset={headerHeight}>
      <Stack.Screen options={{ title: t(startVoice ? 'voiceModal.title' : 'messageModal.title') }} />
      <Screen testID="parse-screen">
        {drafts === null ? (
          <Card>
            <Text variant="bodyStrong">{t('messageModal.idle.title')}</Text>
            <Text variant="caption" tone="secondary">
              {t('messageModal.idle.description')}
            </Text>
            <Input
              testID="parse-text"
              placeholder={t('messageModal.idle.placeholder')}
              value={text}
              onChangeText={(next) => setText(next.slice(0, TEXT_MAX))}
              maxLength={TEXT_MAX}
              showCount
              multiline
              error={formError ?? (parse.isError ? errorMessage(parse.error, t) : undefined)}
            />
            <Button
              testID="parse-submit"
              title={parse.isPending ? t('messageModal.parsing') : t('messageModal.idle.parseButton')}
              loading={parse.isPending}
              disabled={voice.listening}
              onPress={() => runParse()}
            />
            <VoiceButton testID="parse-voice" voice={voice} disabled={parse.isPending} />
          </Card>
        ) : (
          <View style={styles.stack}>
            <View style={styles.row}>
              <Text variant="label" tone="secondary" style={styles.flex}>
                {t('messageModal.preview.found', { count: drafts.length })}
              </Text>
              <Button
                testID="parse-start-over"
                title={t('messageModal.preview.startOver')}
                size="sm"
                variant="ghost"
                onPress={() => {
                  setDrafts(null);
                  setFormError(undefined);
                }}
              />
            </View>
            {dropped > 0 ? (
              <Banner text={t('mobile.parse.tooMany', { max: BATCH_MAX, count: dropped })} testID="parse-dropped" />
            ) : null}
            {formError ? <Banner tone="danger" text={formError} testID="parse-save-error" /> : null}
            {drafts.map((draft, index) => (
              <DraftRow
                key={draft.key}
                index={index}
                draft={draft}
                error={rowErrors[draft.key]}
                onChange={(patch) => change(draft.key, patch)}
                onRemove={() => setDrafts((current) => current?.filter((item) => item.key !== draft.key) ?? null)}
              />
            ))}
            <Button
              testID="parse-save"
              title={
                save.isPending
                  ? t('messageModal.saving', { count: drafts.length })
                  : t('messageModal.preview.addButton', { count: drafts.length })
              }
              loading={save.isPending}
              disabled={drafts.length === 0}
              onPress={submit}
            />
          </View>
        )}
      </Screen>
    </KeyboardAvoidingView>
  );
}

function DraftRow({
  index,
  draft,
  error,
  onChange,
  onRemove,
}: {
  index: number;
  draft: Draft;
  error?: string;
  onChange: (patch: Partial<Draft>) => void;
  onRemove: () => void;
}) {
  const { t } = useLanguage();
  const { colors } = useTheme();
  const amount = parseAmountInput(draft.amountText);
  // The web's amber rows: an unknown category or no amount is worth a second look before saving.
  const uncertain = draft.category === 'OTHER' || draft.category === 'OTHER_INCOME' || !('paise' in amount);
  const options = draft.type === 'INCOME' ? INCOME_CATEGORIES : EXPENSE_CATEGORIES;

  return (
    <View
      testID={`parse-row-${index}`}
      style={[
        styles.draft,
        { backgroundColor: uncertain ? colors.warningSoft : colors.surface, borderColor: error ? colors.danger : colors.border },
      ]}>
      <View style={styles.row}>
        <View style={styles.flex}>
          <Segmented
            testID={`parse-type-${index}`}
            value={draft.type}
            onChange={(type) => onChange({ type, category: type === 'INCOME' ? 'OTHER_INCOME' : 'OTHER' })}
            options={[
              { value: 'EXPENSE', label: t('personalModal.typeExpense') },
              { value: 'INCOME', label: t('personalModal.typeIncome') },
            ]}
          />
        </View>
        <Button testID={`parse-remove-${index}`} title={t('messageModal.preview.dismiss')} size="sm" variant="dangerGhost" onPress={onRemove} />
      </View>
      <Input
        testID={`parse-description-${index}`}
        accessibilityLabel={t('personalModal.description')}
        placeholder={t('messageModal.preview.descriptionPlaceholder')}
        value={draft.description}
        onChangeText={(description) => onChange({ description })}
        maxLength={DESCRIPTION_MAX}
      />
      <Input
        testID={`parse-amount-${index}`}
        accessibilityLabel={t('personalModal.amount')}
        placeholder={t('messageModal.preview.amountPlaceholder')}
        keyboardType="decimal-pad"
        value={draft.amountText}
        onChangeText={(amountText) => onChange({ amountText })}
      />
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chips} keyboardShouldPersistTaps="handled">
        {options.map((option) => (
          <Chip
            key={option.value}
            testID={`parse-category-${index}-${option.value}`}
            label={t(option.labelKey)}
            selected={option.value === draft.category}
            onPress={() => onChange({ category: option.value })}
          />
        ))}
      </ScrollView>
      <DateField value={draft.date} onChange={(date) => onChange({ date, dateReplaced: false })} />
      {draft.dateReplaced ? (
        <Text variant="caption" tone="warning" testID={`parse-date-replaced-${index}`}>
          {t('mobile.parse.dateReplaced')}
        </Text>
      ) : null}
      {error ? (
        <Text variant="caption" tone="danger">
          {error}
        </Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  stack: { gap: Spacing.three },
  row: { flexDirection: 'row', alignItems: 'center', gap: Spacing.two },
  chips: { gap: Spacing.two },
  draft: { gap: Spacing.two, padding: Spacing.three, borderRadius: Radius.lg, borderWidth: 1 },
});
