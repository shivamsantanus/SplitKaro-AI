import * as Clipboard from 'expo-clipboard';
import { router, Stack, useLocalSearchParams } from 'expo-router';
import { useHeaderHeight } from 'expo-router/react-navigation';
import { useRef, useState } from 'react';
import { KeyboardAvoidingView, StyleSheet, View } from 'react-native';

import { ApiError } from '@/api/client';
import { errorMessage } from '@/api/error-message';
import { amountProblemMessage } from '@/components/expense/form-errors';
import { Banner } from '@/components/ui/banner';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Screen } from '@/components/ui/screen';
import { Text } from '@/components/ui/text';
import { SOLO_GROUP_ID, useRecordSettlement } from '@/hooks/mutations/use-ledger-mutations';
import { useGroupSummary } from '@/hooks/queries/use-group-detail';
import { useMe } from '@/hooks/queries/use-me';
import { useLanguage } from '@/i18n/language-context';
import { formatCurrency } from '@/lib/currency';
import { amountInputText, fromPaise, parseAmountInput } from '@/lib/money';
import { Spacing } from '@/theme/tokens';

type Params = {
  groupId: string;
  payerId: string;
  receiverId: string;
  payerName: string;
  receiverName: string;
  amount: string;
  // Set when one side has left: the server caps the payment at the balance shown for them.
  cap?: string;
  formerName?: string;
};

const param = (value: string | string[] | undefined) => (typeof value === 'string' ? value : '');

export default function SettleScreen() {
  const raw = useLocalSearchParams<Params>();
  const groupId = param(raw.groupId);
  const payerId = param(raw.payerId);
  const receiverId = param(raw.receiverId);
  const cap = Number(param(raw.cap)) || null;
  const { t } = useLanguage();
  const headerHeight = useHeaderHeight();
  const me = useMe();
  const summary = useGroupSummary(groupId);
  const record = useRecordSettlement(groupId);
  const [amountText, setAmountText] = useState(() => {
    const start = Number(param(raw.amount));
    return start > 0 ? amountInputText(start) : '';
  });
  const [error, setError] = useState<string | undefined>();
  const [copied, setCopied] = useState(false);
  const submitting = useRef(false);

  const viewerId = me.data?.id;
  const payerName = viewerId === payerId ? t('groupDetail.addExpenseModal.you') : param(raw.payerName) || t('groupDetail.someone');
  const receiverName = viewerId === receiverId ? t('groupDetail.addExpenseModal.you') : param(raw.receiverName) || t('groupDetail.someone');
  // The server shows a UPI ID only to someone who owes that member (API_CONTRACT §2.2C); guests never have one.
  const receiverUpi =
    viewerId === payerId && summary.data && !summary.data.isSolo
      ? summary.data.members.find((member) => member.userId === receiverId)?.user.upiId ?? null
      : null;

  const copyUpi = async () => {
    if (!receiverUpi) return;
    // UPI IDs are payment data: keep them out of Android's clipboard preview and keyboard suggestions.
    await Clipboard.setStringAsync(receiverUpi, { android: { isSensitive: true } });
    setCopied(true);
  };

  const submit = () => {
    if (record.isPending || submitting.current) return;
    const amount = parseAmountInput(amountText);
    if ('problem' in amount) {
      setError(amountProblemMessage(amount.problem, t));
      return;
    }
    if (cap !== null && amount.paise > Math.round(cap * 100)) {
      setError(t('groupDetail.errors.formerMemberTooLarge'));
      return;
    }
    setError(undefined);
    submitting.current = true;
    record.mutate(
      { payerId, receiverId, amount: fromPaise(amount.paise) },
      {
        onSuccess: () => router.back(),
        onError: (failure) =>
          setError(
            failure instanceof ApiError && failure.code === 'IDEMPOTENCY_KEY_REUSED'
              ? t('common.alreadySubmitted')
              : errorMessage(failure, t),
          ),
        onSettled: () => {
          submitting.current = false;
        },
      },
    );
  };

  // Android draws edge to edge (RN 0.88), so the window no longer shrinks for the keyboard: pad on both platforms,
  // offset by the stack header the view sits under.
  return (
    <KeyboardAvoidingView style={styles.flex} behavior="padding" keyboardVerticalOffset={headerHeight}>
      <Stack.Screen options={{ title: t('groupDetail.settleModal.title') }} />
      <Screen testID="settle-screen">
        <View style={styles.form}>
          <Text variant="heading" testID="settle-direction">
            {t('mobile.settle.direction', { payer: payerName, receiver: receiverName })}
          </Text>

          {receiverUpi ? (
            <Card testID="settle-upi">
              <Text variant="label" tone="secondary">
                {t('mobile.settle.upiLabel', { name: receiverName })}
              </Text>
              <Text variant="bodyStrong" selectable>
                {receiverUpi}
              </Text>
              <Text variant="caption" tone="secondary">
                {t('mobile.settle.upiHint')}
              </Text>
              <Button
                testID="settle-upi-copy"
                title={copied ? t('common.copied') : t('common.copy')}
                variant="secondary"
                size="sm"
                onPress={copyUpi}
              />
            </Card>
          ) : null}

          {cap !== null ? (
            <Banner
              text={t('groupDetail.settleModal.formerMemberHint', {
                name: param(raw.formerName) || t('groupDetail.someone'),
                amount: formatCurrency(cap),
              })}
            />
          ) : null}

          <Input
            testID="settle-amount"
            label={t('soloExpenseModal.amount')}
            keyboardType="decimal-pad"
            value={amountText}
            onChangeText={setAmountText}
            error={error}
          />

          <Button
            testID="settle-confirm"
            title={record.isPending ? t('groupDetail.settleModal.confirming') : t('groupDetail.settleModal.confirm')}
            loading={record.isPending}
            disabled={!viewerId}
            onPress={submit}
          />
          {groupId === SOLO_GROUP_ID ? null : (
            <Text variant="caption" tone="muted">
              {t('mobile.settle.rule')}
            </Text>
          )}
        </View>
      </Screen>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  form: { gap: Spacing.three },
});
