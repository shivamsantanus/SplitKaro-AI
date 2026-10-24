import { router } from 'expo-router';
import { useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { apiRequest } from '@/api/client';
import { errorMessage } from '@/api/error-message';
import type { ExpenseCategory, FindUserResponse, SoloFeedItem, SplitInput } from '@/api/types';
import { CategoryPicker } from '@/components/expense/category-picker';
import { DateField } from '@/components/expense/date-field';
import { amountProblemMessage, serverFieldErrors, type FieldErrors } from '@/components/expense/form-errors';
import { Banner } from '@/components/ui/banner';
import { Button } from '@/components/ui/button';
import { Chip } from '@/components/ui/chip';
import { Input } from '@/components/ui/input';
import { Segmented } from '@/components/ui/segmented';
import { Text } from '@/components/ui/text';
import { SOLO_GROUP_ID, useCreateSoloGuest, useSaveExpense } from '@/hooks/mutations/use-ledger-mutations';
import { useFriends } from '@/hooks/queries/use-friends';
import { useSoloGuests } from '@/hooks/queries/use-solo-guests';
import { useLanguage } from '@/i18n/language-context';
import { inferExpenseCategory, normalizeExpenseCategory } from '@/lib/categories';
import { localDateString } from '@/lib/dates';
import { DESCRIPTION_MAX, NAME_MAX, amountInputText, equalSplits, fromPaise, isEqualSplit, parseAmountInput } from '@/lib/money';
import { Spacing } from '@/theme/tokens';

type ExpenseItem = Extract<SoloFeedItem, { kind: 'expense' }>;
type Person = { id: string; name: string | null; guest: boolean };
type Payer = 'me' | 'them';
type Split = 'full' | 'equal';

// initialPerson: a friend picked elsewhere (the Groups tab's friends list) before the form opened.
type Props = { viewerId: string; existing?: ExpenseItem; initialPerson?: Person };

function storedDay(iso: string) {
  const date = new Date(iso);
  return new Date(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
}

// What the app can reopen for editing: two people, one owing the other the full amount or half of it, which is
// all the app and the web create. Anything else (a third participant, an uneven split) is left to the web.
function readExisting(existing: ExpenseItem, viewerId: string) {
  const people = new Map<string, Person>();
  people.set(existing.paidById, { id: existing.paidById, name: existing.payer.name, guest: existing.payer.isPlaceholder });
  for (const split of existing.splits) {
    people.set(split.userId, { id: split.userId, name: split.user.name, guest: split.user.isPlaceholder });
  }
  const other = [...people.values()].filter((person) => person.id !== viewerId);
  if (people.size !== 2 || !people.has(viewerId) || other.length !== 1) return null;
  const counterpart = other[0];
  const payer: Payer = existing.paidById === viewerId ? 'me' : 'them';
  const nonPayer = payer === 'me' ? counterpart.id : viewerId;
  const full =
    existing.splits.length === 1 &&
    existing.splits[0].userId === nonPayer &&
    Math.round(existing.splits[0].amount * 100) === Math.round(existing.amount * 100);
  const equal = existing.splits.length === 2 && isEqualSplit(existing.amount, existing.splits);
  if (!full && !equal) return null;
  return { counterpart, payer, split: (full ? 'full' : 'equal') as Split };
}

export function SoloExpenseForm({ viewerId, existing, initialPerson }: Props) {
  const { t } = useLanguage();
  const { create, update } = useSaveExpense(SOLO_GROUP_ID);
  const friends = useFriends();
  const guests = useSoloGuests();
  const createGuest = useCreateSoloGuest();
  const shape = existing ? readExisting(existing, viewerId) : null;

  const [counterpart, setCounterpart] = useState<Person | null>(shape?.counterpart ?? initialPerson ?? null);
  const [payer, setPayer] = useState<Payer>(shape?.payer ?? 'me');
  const [split, setSplit] = useState<Split>(shape?.split ?? 'full');
  const [amountText, setAmountText] = useState(existing ? amountInputText(existing.amount) : '');
  const [description, setDescription] = useState(existing?.description ?? '');
  const [category, setCategory] = useState<ExpenseCategory | null>(existing ? normalizeExpenseCategory(existing.category) : null);
  const [date, setDate] = useState(existing ? storedDay(existing.transactionDate) : new Date());
  const [guestName, setGuestName] = useState('');
  const [email, setEmail] = useState('');
  const [lookupError, setLookupError] = useState<string | undefined>();
  const [lookingUp, setLookingUp] = useState(false);
  const [errors, setErrors] = useState<FieldErrors>({});
  const submitting = useRef(false);

  if (existing && !shape) {
    return <Banner text={t('mobile.expenseForm.editOnWeb')} testID="expense-edit-unsupported" />;
  }

  const amount = parseAmountInput(amountText);
  const shownCategory = category ?? inferExpenseCategory(description);
  const saving = create.isPending || update.isPending;
  const them = counterpart?.name || t('groupDetail.someone');

  const people: Person[] = [
    ...(friends.data ?? []).map((friend) => ({ id: friend.id, name: friend.name, guest: false })),
    ...(guests.data?.guests ?? []).map((guest) => ({ id: guest.id, name: guest.name, guest: true })),
  ];
  if (counterpart && !people.some((person) => person.id === counterpart.id)) people.unshift(counterpart);

  const addGuest = () => {
    const name = guestName.trim();
    if (!name || createGuest.isPending) return;
    createGuest.mutate(name, {
      onSuccess: ({ guest }) => {
        setCounterpart({ id: guest.id, name: guest.name, guest: true });
        setGuestName('');
      },
    });
  };

  const lookUp = async () => {
    const address = email.trim();
    if (!address || lookingUp) return;
    setLookingUp(true);
    setLookupError(undefined);
    try {
      const user = await apiRequest<FindUserResponse>(`/api/users/find?email=${encodeURIComponent(address)}`);
      setCounterpart({ id: user.id, name: user.name, guest: false });
      setEmail('');
    } catch (error) {
      setLookupError(errorMessage(error, t, { userLookup: true }));
    } finally {
      setLookingUp(false);
    }
  };

  const submit = () => {
    if (saving || submitting.current) return;
    const next: FieldErrors = {};
    if (!counterpart) next.splits = t('mobile.expenseForm.pickPerson');
    if ('problem' in amount) next.amount = amountProblemMessage(amount.problem, t);
    if (!description.trim()) next.description = t('apiErrors.fieldRequired', { field: t('apiErrors.fields.description') });
    setErrors(next);
    if (Object.keys(next).length > 0 || !counterpart || 'problem' in amount) return;

    const payerId = payer === 'me' ? viewerId : counterpart.id;
    const nonPayerId = payer === 'me' ? counterpart.id : viewerId;
    const splits: SplitInput[] =
      split === 'full'
        ? [{ userId: nonPayerId, amount: fromPaise(amount.paise) }]
        : equalSplits(amount.paise, [viewerId, counterpart.id], payerId);
    const body = {
      amount: fromPaise(amount.paise),
      description: description.trim(),
      paidById: payerId,
      splits,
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
    if (existing) update.mutate({ expenseId: existing.id, input: body }, done);
    else create.mutate({ groupId: null, ...body }, done);
  };

  return (
    <View style={styles.form}>
      {errors.form ? <Banner tone="danger" text={errors.form} testID="expense-form-error" /> : null}

      <View style={styles.field}>
        <Text variant="label" tone="secondary">
          {t('soloExpenseModal.friend')}
        </Text>
        <View style={styles.chips}>
          {people.map((person) => (
            <Chip
              key={person.id}
              testID={`solo-person-${person.id}`}
              label={person.name || t('groupDetail.someone')}
              guest={person.guest}
              selected={counterpart?.id === person.id}
              onPress={() => setCounterpart(person)}
            />
          ))}
        </View>
        {!existing && (
          <>
            <View style={styles.inline}>
              <View style={styles.flex}>
                <Input
                  testID="solo-email"
                  placeholder={t('soloExpenseModal.emailPlaceholder')}
                  keyboardType="email-address"
                  autoCapitalize="none"
                  autoCorrect={false}
                  value={email}
                  onChangeText={setEmail}
                  error={lookupError}
                />
              </View>
              <Button title={t('mobile.expenseForm.find')} size="sm" variant="secondary" loading={lookingUp} onPress={lookUp} />
            </View>
            <View style={styles.inline}>
              <View style={styles.flex}>
                <Input
                  testID="solo-guest-name"
                  placeholder={t('mobile.expenseForm.guestPlaceholder')}
                  maxLength={NAME_MAX}
                  value={guestName}
                  onChangeText={setGuestName}
                  error={createGuest.isError ? errorMessage(createGuest.error, t) : undefined}
                />
              </View>
              <Button
                title={t('mobile.expenseForm.addGuest')}
                size="sm"
                variant="secondary"
                loading={createGuest.isPending}
                onPress={addGuest}
              />
            </View>
          </>
        )}
        {errors.splits ? (
          <Text variant="caption" tone="danger" testID="expense-splits-error">
            {errors.splits}
          </Text>
        ) : null}
      </View>

      <Input
        testID="expense-amount"
        label={t('soloExpenseModal.amount')}
        placeholder={t('soloExpenseModal.amountPlaceholder')}
        keyboardType="decimal-pad"
        value={amountText}
        onChangeText={setAmountText}
        error={errors.amount}
      />
      <Input
        testID="expense-description"
        label={t('soloExpenseModal.descriptionLabel')}
        placeholder={t('soloExpenseModal.descriptionPlaceholder')}
        value={description}
        onChangeText={setDescription}
        maxLength={DESCRIPTION_MAX}
        showCount
        error={errors.description}
      />

      <View style={styles.field}>
        <Text variant="label" tone="secondary">
          {t('groupDetail.addExpenseModal.whoPaid')}
        </Text>
        <Segmented
          testID="solo-payer"
          value={payer}
          onChange={setPayer}
          options={[
            { value: 'me', label: t('groupDetail.addExpenseModal.you') },
            { value: 'them', label: them },
          ]}
        />
        <Segmented
          testID="solo-split"
          value={split}
          onChange={setSplit}
          options={[
            { value: 'full', label: payer === 'me' ? t('mobile.expenseForm.theyOweAll', { name: them }) : t('mobile.expenseForm.youOweAll') },
            { value: 'equal', label: t('mobile.expenseForm.splitEqually') },
          ]}
        />
        {errors.payer ? (
          <Text variant="caption" tone="danger">
            {errors.payer}
          </Text>
        ) : null}
      </View>

      <CategoryPicker value={shownCategory} onChange={setCategory} error={errors.category} />
      <DateField value={date} onChange={setDate} error={errors.date} />

      <Button
        testID="expense-save"
        title={saving ? t('common.saving') : existing ? t('common.save') : t('soloExpenseModal.save')}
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
  inline: { flexDirection: 'row', alignItems: 'flex-start', gap: Spacing.two },
});
