import { useQueryClient } from '@tanstack/react-query';
import { router, Stack, useLocalSearchParams } from 'expo-router';
import { useHeaderHeight } from 'expo-router/react-navigation';
import { useRef, useState } from 'react';
import { KeyboardAvoidingView, StyleSheet, View } from 'react-native';

import type { PersonalSummary, PersonalTransaction, PersonalTransactionListItem, TransactionCategory, TransactionType } from '@/api/types';
import { DateField } from '@/components/expense/date-field';
import { amountProblemMessage, serverFieldErrors, type FieldErrors } from '@/components/expense/form-errors';
import { Banner } from '@/components/ui/banner';
import { Button } from '@/components/ui/button';
import { Chip } from '@/components/ui/chip';
import { Input } from '@/components/ui/input';
import { Screen } from '@/components/ui/screen';
import { Segmented } from '@/components/ui/segmented';
import { Text } from '@/components/ui/text';
import { useSavePersonalTransaction } from '@/hooks/mutations/use-personal-mutations';
import { useLanguage } from '@/i18n/language-context';
import {
  EXPENSE_CATEGORIES,
  INCOME_CATEGORIES,
  inferExpenseCategory,
  inferIncomeCategory,
  normalizeExpenseCategory,
  normalizeIncomeCategory,
} from '@/lib/categories';
import { localDateString } from '@/lib/dates';
import { DESCRIPTION_MAX, amountInputText, fromPaise, parseAmountInput } from '@/lib/money';
import { queryKeys } from '@/query/query-keys';
import { Spacing } from '@/theme/tokens';

// A stored transactionDate is UTC midnight of the chosen day (API_CONTRACT §1.5): reopen it as that local day.
function storedDay(iso: string) {
  const date = new Date(iso);
  return new Date(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
}

const isOwnRow = (row: PersonalTransactionListItem): row is PersonalTransaction => row.source === undefined;

// /transaction[?id=]: add a personal entry, or edit one of yours that a loaded list already shows.
export default function TransactionScreen() {
  const params = useLocalSearchParams<{ id?: string }>();
  const id = typeof params.id === 'string' && params.id ? params.id : undefined;
  const { t } = useLanguage();
  const headerHeight = useHeaderHeight();
  const queryClient = useQueryClient();

  // Read once from whichever personal list holds it: a refetch must not swap the row under the form.
  const [existing] = useState(() => {
    if (!id) return undefined;
    for (const [, data] of queryClient.getQueriesData<PersonalSummary | PersonalTransactionListItem[]>({ queryKey: queryKeys.personal })) {
      const rows = Array.isArray(data) ? data : (data?.recentTransactions ?? []);
      const row = rows.find((item) => item.id === id);
      if (row && isOwnRow(row)) return row;
    }
    return undefined;
  });

  return (
    <KeyboardAvoidingView style={styles.flex} behavior="padding" keyboardVerticalOffset={headerHeight}>
      <Screen testID="transaction-screen">
        {id && !existing ? (
          <>
            <Stack.Screen options={{ title: t('personalModal.editTitle') }} />
            <Banner text={t('apiErrors.transactionNotFound')} testID="transaction-not-found" />
          </>
        ) : (
          <TransactionForm existing={existing} />
        )}
      </Screen>
    </KeyboardAvoidingView>
  );
}

function TransactionForm({ existing }: { existing?: PersonalTransaction }) {
  const { t } = useLanguage();
  const { create, update } = useSavePersonalTransaction();
  const [type, setType] = useState<TransactionType>(existing?.type === 'INCOME' ? 'INCOME' : 'EXPENSE');
  const [amountText, setAmountText] = useState(existing ? amountInputText(existing.amount) : '');
  const [description, setDescription] = useState(existing?.description ?? '');
  // null until picked by hand: follows the description's keywords, as the server would infer it.
  const [category, setCategory] = useState<TransactionCategory | null>(() => {
    if (!existing) return null;
    return existing.type === 'INCOME' ? normalizeIncomeCategory(existing.category) : normalizeExpenseCategory(existing.category);
  });
  const [date, setDate] = useState(existing ? storedDay(existing.transactionDate) : new Date());
  const [errors, setErrors] = useState<FieldErrors>({});
  const submitting = useRef(false);

  const income = type === 'INCOME';
  const amount = parseAmountInput(amountText);
  const shownCategory = category ?? (income ? inferIncomeCategory(description) : inferExpenseCategory(description));
  const saving = create.isPending || update.isPending;
  const options = income ? INCOME_CATEGORIES : EXPENSE_CATEGORIES;
  const title = existing
    ? t(income ? 'personalModal.editIncomeTitle' : 'personalModal.editTitle')
    : t(income ? 'personalModal.addIncomeTitle' : 'personalModal.addTitle');

  const switchType = (next: TransactionType) => {
    setType(next);
    // An expense category means nothing for income: start over from the description, as the web resets it.
    setCategory(null);
  };

  const submit = () => {
    if (saving || submitting.current) return;
    const next: FieldErrors = {};
    if ('problem' in amount) next.amount = amountProblemMessage(amount.problem, t);
    if (!description.trim()) next.description = t('apiErrors.fieldRequired', { field: t('apiErrors.fields.description') });
    setErrors(next);
    if (Object.keys(next).length > 0 || !('paise' in amount)) return;

    const body = {
      amount: fromPaise(amount.paise),
      description: description.trim(),
      type,
      category: shownCategory,
      transactionDate: localDateString(date),
    };
    submitting.current = true;
    const done = {
      onSuccess: () => router.back(),
      onError: (error: unknown) => setErrors(serverFieldErrors(error, t)),
      onSettled: () => {
        submitting.current = false;
      },
    };
    if (existing) update.mutate({ id: existing.id, input: body }, done);
    else create.mutate(body, done);
  };

  return (
    <View style={styles.form}>
      <Stack.Screen options={{ title }} />
      <Segmented
        testID="transaction-type"
        value={type}
        onChange={switchType}
        options={[
          { value: 'EXPENSE', label: t('personalModal.typeExpense') },
          { value: 'INCOME', label: t('personalModal.typeIncome') },
        ]}
      />
      {errors.form ? <Banner tone="danger" text={errors.form} testID="transaction-form-error" /> : null}
      <Input
        testID="transaction-amount"
        label={t('personalModal.amount')}
        placeholder={t('personalModal.amountPlaceholder')}
        keyboardType="decimal-pad"
        value={amountText}
        onChangeText={setAmountText}
        error={errors.amount}
      />
      <Input
        testID="transaction-description"
        label={t('personalModal.description')}
        placeholder={t('personalModal.descriptionPlaceholder')}
        value={description}
        onChangeText={setDescription}
        maxLength={DESCRIPTION_MAX}
        showCount
        error={errors.description}
      />
      <DateField value={date} onChange={setDate} error={errors.date} />
      <View style={styles.field}>
        <Text variant="label" tone="secondary">
          {t('personalModal.category')}
        </Text>
        <View style={styles.chips}>
          {options.map((option) => (
            <Chip
              key={option.value}
              testID={`transaction-category-${option.value}`}
              label={t(option.labelKey)}
              selected={option.value === shownCategory}
              onPress={() => setCategory(option.value)}
            />
          ))}
        </View>
        {errors.category ? (
          <Text variant="caption" tone="danger">
            {errors.category}
          </Text>
        ) : null}
      </View>
      <Button
        testID="transaction-save"
        title={
          saving
            ? t('common.saving')
            : existing
              ? t(income ? 'personalModal.updateIncome' : 'personalModal.update')
              : t(income ? 'personalModal.saveIncome' : 'personalModal.save')
        }
        loading={saving}
        onPress={submit}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  form: { gap: Spacing.three },
  field: { gap: Spacing.two },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.two },
});
