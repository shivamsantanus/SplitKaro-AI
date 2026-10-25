import { router } from 'expo-router';
import { useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { errorMessage } from '@/api/error-message';
import type { ExpenseCategory, ExpenseSuggestion, GroupFeedItem, GroupMember, SplitInput } from '@/api/types';
import { CategoryPicker } from '@/components/expense/category-picker';
import { DateField } from '@/components/expense/date-field';
import { amountProblemMessage, serverFieldErrors, type FieldErrors } from '@/components/expense/form-errors';
import { Banner } from '@/components/ui/banner';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Chip } from '@/components/ui/chip';
import { Input } from '@/components/ui/input';
import { Segmented } from '@/components/ui/segmented';
import { Text } from '@/components/ui/text';
import { VoiceButton } from '@/components/voice-button';
import { useParseExpense, useSaveExpense } from '@/hooks/mutations/use-ledger-mutations';
import { useVoiceInput } from '@/hooks/use-voice-input';
import { useLanguage } from '@/i18n/language-context';
import { inferExpenseCategory, normalizeExpenseCategory } from '@/lib/categories';
import { formatCurrency } from '@/lib/currency';
import { localDateString } from '@/lib/dates';
import { DESCRIPTION_MAX, amountInputText, equalSplits, fromPaise, isEqualSplit, parseAmountInput } from '@/lib/money';
import { Spacing } from '@/theme/tokens';

const PARSE_MAX = 1000;

type ExpenseItem = Extract<GroupFeedItem, { kind: 'expense' }>;
type SplitMode = 'equal' | 'custom';

type Props = {
  groupId: string;
  viewerId: string;
  // Current members only (guests included): a former member can't be the payer or in a split.
  members: GroupMember[];
  existing?: ExpenseItem;
  // Refetches the member list; called when the server says the payer or someone in the split is no longer a member.
  onMembersStale: () => void;
};

// The transactionDate is UTC midnight of the chosen day (API_CONTRACT §1.5): reopen it as that local day.
function storedDay(iso: string) {
  const date = new Date(iso);
  return new Date(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
}

export function GroupExpenseForm({ groupId, viewerId, members, existing, onMembersStale }: Props) {
  const { t } = useLanguage();
  const { create, update } = useSaveExpense(groupId);
  const parse = useParseExpense(groupId);
  const memberIds = members.map((member) => member.userId);
  const startedEqual = !existing || isEqualSplit(existing.amount, existing.splits);

  const [amountText, setAmountText] = useState(existing ? amountInputText(existing.amount) : '');
  const [description, setDescription] = useState(existing?.description ?? '');
  // null until picked by hand: a new expense follows the description's keywords, as the server would.
  const [category, setCategory] = useState<ExpenseCategory | null>(existing ? normalizeExpenseCategory(existing.category) : null);
  const [date, setDate] = useState(existing ? storedDay(existing.transactionDate) : new Date());
  const [payerId, setPayerId] = useState(existing?.paidById ?? viewerId);
  const [mode, setMode] = useState<SplitMode>(startedEqual ? 'equal' : 'custom');
  const [selected, setSelected] = useState<Set<string>>(
    () => new Set(existing ? existing.splits.map((split) => split.userId) : memberIds),
  );
  const [custom, setCustom] = useState<Record<string, string>>(() =>
    Object.fromEntries((existing?.splits ?? []).map((split) => [split.userId, amountInputText(split.amount)])),
  );
  const [parseText, setParseText] = useState('');
  const [parsed, setParsed] = useState(false);
  const [errors, setErrors] = useState<FieldErrors>({});
  const submitting = useRef(false);

  const amount = parseAmountInput(amountText);
  const totalPaise = 'paise' in amount ? amount.paise : 0;
  const shownCategory = category ?? inferExpenseCategory(description);
  const saving = create.isPending || update.isPending;
  const name = (member: GroupMember) =>
    member.userId === viewerId ? t('groupDetail.addExpenseModal.you') : member.user.name || t('groupDetail.someone');

  const customPaise = (userId: string) => {
    const parsedShare = parseAmountInput(custom[userId] ?? '');
    return 'paise' in parsedShare ? parsedShare.paise : 0;
  };
  const customTotal = memberIds.reduce((sum, id) => sum + customPaise(id), 0);

  const applySuggestion = (suggestion: ExpenseSuggestion) => {
    // The AI's ids are current members when it answered; anyone who left since is dropped.
    const known = new Set(memberIds);
    setAmountText(suggestion.amount > 0 ? amountInputText(suggestion.amount) : '');
    setDescription(suggestion.description.slice(0, DESCRIPTION_MAX));
    if (known.has(suggestion.paidByUserId)) setPayerId(suggestion.paidByUserId);
    const active = suggestion.activeSplitMembers.filter((id) => known.has(id));
    setSelected(new Set(active.length > 0 ? active : memberIds));
    const customEntries = Object.entries(suggestion.customSplits).filter(([id]) => known.has(id));
    if (suggestion.splitMode === 'custom' && customEntries.length > 0) {
      setMode('custom');
      setCustom(Object.fromEntries(customEntries.map(([id, value]) => [id, amountInputText(value)])));
    } else {
      setMode('equal');
    }
    setErrors({});
    setParsed(true);
  };

  const runParse = (text = parseText) => {
    const message = text.trim();
    if (!message || parse.isPending) return;
    parse.mutate(message, { onSuccess: ({ suggestion }) => applySuggestion(suggestion) });
  };
  // As on the web, what was said goes straight to the parser; nothing is saved until Save.
  const voice = useVoiceInput({
    maxLength: PARSE_MAX,
    onText: (text) => {
      setParseText(text);
      setParsed(false);
    },
    onDone: runParse,
  });

  const buildSplits = (): SplitInput[] | string => {
    if (mode === 'equal') {
      const ids = memberIds.filter((id) => selected.has(id));
      if (ids.length === 0) return t('groupDetail.errors.selectSplitMember');
      return equalSplits(totalPaise, ids, payerId);
    }
    if (customTotal !== totalPaise) {
      return t('groupDetail.addExpenseModal.splitMismatch', {
        totalEntered: fromPaise(customTotal).toFixed(2),
        amount: fromPaise(totalPaise).toFixed(2),
      });
    }
    // Zero rows are left out; the server refuses an all-zero split anyway.
    return memberIds.filter((id) => customPaise(id) > 0).map((userId) => ({ userId, amount: fromPaise(customPaise(userId)) }));
  };

  const submit = () => {
    if (saving || submitting.current) return;
    const next: FieldErrors = {};
    if ('problem' in amount) next.amount = amountProblemMessage(amount.problem, t);
    if (!description.trim()) next.description = t('apiErrors.fieldRequired', { field: t('apiErrors.fields.description') });
    const splits = 'paise' in amount ? buildSplits() : [];
    if (typeof splits === 'string') next.splits = splits;
    setErrors(next);
    if (Object.keys(next).length > 0 || typeof splits === 'string') return;

    const body = {
      amount: fromPaise(totalPaise),
      description: description.trim(),
      paidById: payerId,
      splits,
      category: shownCategory,
      transactionDate: localDateString(date),
    };
    submitting.current = true;
    const done = {
      onSuccess: () => router.back(),
      onError: (error: unknown) => {
        const next = serverFieldErrors(error, t);
        setErrors(next);
        // Someone left or was removed while the form was open: once the list refreshes they drop out of the
        // payer and split choices (buildSplits only sends current members), so saving again works.
        if (next.splits || next.payer) onMembersStale();
      },
      onSettled: () => {
        submitting.current = false;
      },
    };
    if (existing) update.mutate({ expenseId: existing.id, input: body }, done);
    else create.mutate({ groupId, ...body }, done);
  };

  return (
    <View style={styles.form}>
      {!existing && (
        <Card>
          <Text variant="bodyStrong">{t('mobile.expenseForm.parseTitle')}</Text>
          <Input
            testID="expense-parse-text"
            placeholder={t('mobile.expenseForm.parsePlaceholder')}
            value={parseText}
            onChangeText={setParseText}
            maxLength={PARSE_MAX}
            multiline
            error={parse.isError ? errorMessage(parse.error, t) : undefined}
            hint={parsed ? t('mobile.expenseForm.parseDone') : undefined}
          />
          <Button
            testID="expense-parse-submit"
            title={t('mobile.expenseForm.parseButton')}
            variant="secondary"
            size="sm"
            loading={parse.isPending}
            disabled={!parseText.trim() || voice.listening}
            onPress={() => runParse()}
          />
          <VoiceButton testID="expense-parse-voice" voice={voice} disabled={parse.isPending} />
        </Card>
      )}

      {errors.form ? <Banner tone="danger" text={errors.form} testID="expense-form-error" /> : null}

      <Input
        testID="expense-amount"
        label={t('groupDetail.addExpenseModal.totalAmount')}
        placeholder={t('groupDetail.addExpenseModal.amountPlaceholder')}
        keyboardType="decimal-pad"
        value={amountText}
        onChangeText={setAmountText}
        error={errors.amount}
      />
      <Input
        testID="expense-description"
        label={t('groupDetail.addExpenseModal.descriptionLabel')}
        placeholder={t('groupDetail.addExpenseModal.descriptionPlaceholder')}
        value={description}
        onChangeText={setDescription}
        maxLength={DESCRIPTION_MAX}
        showCount
        error={errors.description}
      />
      <CategoryPicker value={shownCategory} onChange={setCategory} error={errors.category} />
      <DateField value={date} onChange={setDate} error={errors.date} />

      <View style={styles.field}>
        <Text variant="label" tone="secondary">
          {t('groupDetail.addExpenseModal.whoPaid')}
        </Text>
        <View style={styles.chips}>
          {members.map((member) => (
            <Chip
              key={member.userId}
              testID={`expense-payer-${member.userId}`}
              label={name(member)}
              guest={member.user.isPlaceholder}
              selected={payerId === member.userId}
              onPress={() => setPayerId(member.userId)}
            />
          ))}
        </View>
        {errors.payer ? (
          <Text variant="caption" tone="danger">
            {errors.payer}
          </Text>
        ) : null}
      </View>

      <View style={styles.field}>
        <Text variant="label" tone="secondary">
          {t('groupDetail.addExpenseModal.splitOptions')}
        </Text>
        <Segmented
          testID="expense-split-mode"
          value={mode}
          onChange={setMode}
          options={[
            { value: 'equal', label: t('mobile.expenseForm.equal') },
            { value: 'custom', label: t('mobile.expenseForm.custom') },
          ]}
        />
        {mode === 'equal' ? (
          <>
            <View style={styles.chips}>
              {members.map((member) => (
                <Chip
                  key={member.userId}
                  testID={`expense-split-${member.userId}`}
                  label={name(member)}
                  guest={member.user.isPlaceholder}
                  selected={selected.has(member.userId)}
                  onPress={() =>
                    setSelected((current) => {
                      const next = new Set(current);
                      if (next.has(member.userId)) next.delete(member.userId);
                      else next.add(member.userId);
                      return next;
                    })
                  }
                />
              ))}
            </View>
            {selected.size > 0 && totalPaise > 0 ? (
              <Text variant="caption" tone="secondary">
                {t('groupDetail.addExpenseModal.splitInfo', { amount: (totalPaise / 100 / selected.size).toFixed(2) })}
              </Text>
            ) : null}
          </>
        ) : (
          <View style={styles.customList}>
            {members.map((member) => (
              <View key={member.userId} style={styles.customRow}>
                <Text style={styles.flex} numberOfLines={1}>
                  {name(member)}
                </Text>
                <View style={styles.customInput}>
                  <Input
                    testID={`expense-custom-${member.userId}`}
                    accessibilityLabel={
                      member.userId === viewerId ? t('mobile.expenseForm.yourShare') : t('mobile.expenseForm.shareOf', { name: name(member) })
                    }
                    placeholder="0"
                    keyboardType="decimal-pad"
                    value={custom[member.userId] ?? ''}
                    onChangeText={(text) => setCustom((current) => ({ ...current, [member.userId]: text }))}
                  />
                </View>
              </View>
            ))}
            <Text variant="caption" tone={customTotal === totalPaise ? 'secondary' : 'danger'} testID="expense-custom-total">
              {t('mobile.expenseForm.customTotal', {
                entered: formatCurrency(fromPaise(customTotal)),
                total: formatCurrency(fromPaise(totalPaise)),
              })}
            </Text>
          </View>
        )}
        {errors.splits ? (
          <Text variant="caption" tone="danger" testID="expense-splits-error">
            {errors.splits}
          </Text>
        ) : null}
      </View>

      <Button
        testID="expense-save"
        title={saving ? t('groupDetail.addExpenseModal.saving') : existing ? t('common.save') : t('groupDetail.addExpenseModal.save')}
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
  customList: { gap: Spacing.two },
  customRow: { flexDirection: 'row', alignItems: 'center', gap: Spacing.two },
  customInput: { width: 120 },
});
