import { router } from 'expo-router';
import { useRef, useState, type ReactNode } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { errorMessage } from '@/api/error-message';
import type { ExpenseCategory, ExpenseSuggestion, GroupFeedItem, GroupMember, SplitInput } from '@/api/types';
import { AmountField } from '@/components/expense/amount-field';
import { CategoryPicker } from '@/components/expense/category-picker';
import { DateField } from '@/components/expense/date-field';
import { amountProblemMessage, serverFieldErrors, type FieldErrors } from '@/components/expense/form-errors';
import { PersonPicker } from '@/components/expense/person-picker';
import { Avatar } from '@/components/ui/avatar';
import { Banner } from '@/components/ui/banner';
import { Button } from '@/components/ui/button';
import { Icon } from '@/components/ui/icon';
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
import { useTheme } from '@/theme/theme-context';
import { Radius, Spacing } from '@/theme/tokens';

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
  const { colors } = useTheme();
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
  const [parseOpen, setParseOpen] = useState(false);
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

  const equalShares = new Map(
    equalSplits(totalPaise, memberIds.filter((id) => selected.has(id)), payerId).map((split) => [split.userId, split.amount]),
  );
  const toggleSplit = (userId: string) =>
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(userId)) next.delete(userId);
      else next.add(userId);
      return next;
    });

  return (
    <View style={styles.form}>
      {!existing && (
        <ParsePanel open={parseOpen || voice.listening || parse.isError} onToggle={() => setParseOpen((value) => !value)}>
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
          <View style={styles.parseActions}>
            <Button
              testID="expense-parse-submit"
              title={t('mobile.expenseForm.parseButton')}
              size="sm"
              loading={parse.isPending}
              disabled={!parseText.trim() || voice.listening}
              onPress={() => runParse()}
            />
            <VoiceButton testID="expense-parse-voice" voice={voice} disabled={parse.isPending} />
          </View>
        </ParsePanel>
      )}

      {errors.form ? <Banner tone="danger" text={errors.form} testID="expense-form-error" /> : null}

      <AmountField
        testID="expense-amount"
        label={t('groupDetail.addExpenseModal.totalAmount')}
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

      <PersonPicker
        label={t('groupDetail.addExpenseModal.whoPaid')}
        testIDPrefix="expense-payer-"
        people={members.map((member) => ({
          id: member.userId,
          label: name(member),
          avatarName: member.user.name,
          guest: member.user.isPlaceholder,
        }))}
        value={payerId}
        onChange={setPayerId}
        error={errors.payer}
      />

      <View style={styles.field}>
        <View style={styles.splitHead}>
          <Text variant="label" tone="muted" style={styles.flex}>
            {t('groupDetail.addExpenseModal.splitOptions')}
          </Text>
          <View style={styles.mode}>
            <Segmented
              testID="expense-split-mode"
              value={mode}
              onChange={setMode}
              options={[
                { value: 'equal', label: t('mobile.expenseForm.equal') },
                { value: 'custom', label: t('mobile.expenseForm.custom') },
              ]}
            />
          </View>
        </View>
        {members.map((member) => {
          const checked = selected.has(member.userId);
          return mode === 'equal' ? (
            <Pressable
              key={member.userId}
              testID={`expense-split-${member.userId}`}
              accessibilityRole="checkbox"
              accessibilityState={{ checked }}
              accessibilityLabel={name(member)}
              onPress={() => toggleSplit(member.userId)}
              style={[styles.memberRow, { borderBottomColor: colors.border }]}>
              <View
                style={[
                  styles.box,
                  checked ? { backgroundColor: colors.primary, borderColor: colors.primary } : { borderColor: colors.borderStrong },
                ]}>
                {checked ? <Icon sf="checkmark" md="check" size={14} color={colors.onPrimary} /> : null}
              </View>
              <Avatar name={member.user.name} size={32} guest={member.user.isPlaceholder} />
              <Text variant="bodyStrong" style={styles.flex} numberOfLines={1}>
                {name(member)}
              </Text>
              <Text variant="bodyStrong" tone={checked ? 'default' : 'muted'} style={styles.share}>
                {checked && totalPaise > 0 ? formatCurrency(equalShares.get(member.userId) ?? 0) : '—'}
              </Text>
            </Pressable>
          ) : (
            <View key={member.userId} style={[styles.memberRow, { borderBottomColor: colors.border }]}>
              <Avatar name={member.user.name} size={32} guest={member.user.isPlaceholder} />
              <Text variant="bodyStrong" style={styles.flex} numberOfLines={1}>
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
          );
        })}
        {mode === 'custom' ? (
          <Text variant="caption" tone={customTotal === totalPaise ? 'secondary' : 'danger'} testID="expense-custom-total">
            {t('mobile.expenseForm.customTotal', {
              entered: formatCurrency(fromPaise(customTotal)),
              total: formatCurrency(fromPaise(totalPaise)),
            })}
          </Text>
        ) : null}
        {errors.splits ? (
          <Text variant="caption" tone="danger" testID="expense-splits-error">
            {errors.splits}
          </Text>
        ) : null}
      </View>

      <CategoryPicker value={shownCategory} onChange={setCategory} error={errors.category} />
      <DateField value={date} onChange={setDate} error={errors.date} />

      <Button
        testID="expense-save"
        title={saving ? t('groupDetail.addExpenseModal.saving') : existing ? t('common.save') : t('groupDetail.addExpenseModal.save')}
        loading={saving}
        onPress={submit}
      />
    </View>
  );
}

// "Describe it, and we'll fill in the form": one tappable line until opened, so the form itself comes first.
function ParsePanel({ open, onToggle, children }: { open: boolean; onToggle: () => void; children: ReactNode }) {
  const { t } = useLanguage();
  const { colors } = useTheme();
  return (
    <View style={[styles.parse, { backgroundColor: colors.primarySoft }]}>
      <Pressable
        testID="expense-parse-toggle"
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        accessibilityLabel={t('mobile.expenseForm.parseTitle')}
        onPress={onToggle}
        style={styles.parseHead}>
        <Icon sf="sparkles" md="auto_awesome" size={18} color={colors.primaryText} />
        <Text variant="bodyStrong" tone="primary" style={styles.flex}>
          {t('mobile.expenseForm.parseTitle')}
        </Text>
        <Icon sf={open ? 'chevron.up' : 'chevron.down'} md={open ? 'expand_less' : 'expand_more'} size={20} color={colors.primaryText} />
      </Pressable>
      {open ? <View style={styles.parseBody}>{children}</View> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  form: { gap: Spacing.four },
  field: { gap: Spacing.two },
  splitHead: { flexDirection: 'row', alignItems: 'center', gap: Spacing.three },
  mode: { width: 180 },
  memberRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.three,
    minHeight: 56,
    paddingVertical: Spacing.two,
    borderBottomWidth: StyleSheet.hairlineWidth * 2,
  },
  box: { width: 24, height: 24, borderRadius: 7, borderWidth: 1.5, alignItems: 'center', justifyContent: 'center' },
  share: { fontVariant: ['tabular-nums'], fontWeight: '700' },
  customInput: { width: 120 },
  parse: { borderRadius: Radius.lg, paddingHorizontal: Spacing.three },
  parseHead: { flexDirection: 'row', alignItems: 'center', gap: Spacing.two, minHeight: 52 },
  parseBody: { gap: Spacing.two, paddingBottom: Spacing.three },
  parseActions: { flexDirection: 'row', alignItems: 'flex-start', gap: Spacing.two, flexWrap: 'wrap' },
});
