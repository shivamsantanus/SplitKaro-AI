import * as Clipboard from 'expo-clipboard';
import { router, Stack, useLocalSearchParams, useNavigation } from 'expo-router';
import { useHeaderHeight } from 'expo-router/react-navigation';
import { useEffect, useRef, useState } from 'react';
import { KeyboardAvoidingView, Linking, Platform, StyleSheet, TextInput, View } from 'react-native';

import { ApiError } from '@/api/client';
import { errorMessage } from '@/api/error-message';
import { amountProblemMessage } from '@/components/expense/form-errors';
import { Banner } from '@/components/ui/banner';
import { Button } from '@/components/ui/button';
import { Avatar } from '@/components/ui/avatar';
import { Icon } from '@/components/ui/icon';
import { InkHeader, InkSheet } from '@/components/ui/ink';
import { Screen } from '@/components/ui/screen';
import { Text } from '@/components/ui/text';
import { SOLO_GROUP_ID, useRecordSettlement } from '@/hooks/mutations/use-ledger-mutations';
import { useGroupSummary } from '@/hooks/queries/use-group-detail';
import { useMe } from '@/hooks/queries/use-me';
import { useLanguage } from '@/i18n/language-context';
import { formatCurrency } from '@/lib/currency';
import { amountInputText, fromPaise, parseAmountInput } from '@/lib/money';
import { IOS_UPI_APPS, upiPayLink } from '@/lib/upi';
import { clearPendingUpi, savePendingUpi } from '@/payments/pending-upi';
import { useTheme } from '@/theme/theme-context';
import { Spacing, Typography } from '@/theme/tokens';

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
  returned?: string;
};

const param = (value: string | string[] | undefined) => (typeof value === 'string' ? value : '');

export default function SettleScreen() {
  const raw = useLocalSearchParams<Params>();
  const groupId = param(raw.groupId);
  const payerId = param(raw.payerId);
  const receiverId = param(raw.receiverId);
  const cap = Number(param(raw.cap)) || null;
  const { t } = useLanguage();
  const { colors, displayFont } = useTheme();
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
  const [upiError, setUpiError] = useState<string | undefined>();
  // Reopened after the app was killed during a UPI payment (useResumePendingUpi): ask about it straight away.
  const [openedUpi, setOpenedUpi] = useState(raw.returned === '1');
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

  // The amount field's paise, or null after showing why it can't be used.
  const checkedAmount = () => {
    const amount = parseAmountInput(amountText);
    if ('problem' in amount) {
      setError(amountProblemMessage(amount.problem, t));
      return null;
    }
    if (cap !== null && amount.paise > Math.round(cap * 100)) {
      setError(t('groupDetail.errors.formerMemberTooLarge'));
      return null;
    }
    setError(undefined);
    return amount.paise;
  };

  const openUpiApp = async (url: (upiId: string, amount: number) => string) => {
    const paise = checkedAmount();
    if (paise === null || !receiverUpi) return;
    setUpiError(undefined);
    savePendingUpi({
      groupId,
      payerId,
      receiverId,
      payerName: param(raw.payerName),
      receiverName: param(raw.receiverName),
      amount: String(fromPaise(paise)),
      cap: param(raw.cap) || undefined,
      formerName: param(raw.formerName) || undefined,
    });
    try {
      await Linking.openURL(url(receiverUpi, fromPaise(paise)));
      setOpenedUpi(true);
    } catch {
      // No app handles the link (no UPI app installed, or the iOS app is missing): the copy flow still works.
      clearPendingUpi();
      setUpiError(t('mobile.settle.noUpiApp'));
    }
  };

  const payWithUpi = () =>
    void openUpiApp((upiId, amount) =>
      upiPayLink(upiId, param(raw.receiverName) || t('groupDetail.someone'), amount, summary.data?.name ?? ''),
    );

  // Closing this screen, or recording the payment, settles what to do about it. Not on unmount: Android may
  // destroy the activity during the payment (unmounting everything), which is exactly when it must survive.
  const navigation = useNavigation();
  useEffect(() => {
    const unsubscribe = navigation.addListener('removed', clearPendingUpi);
    // 'removed' fires after this screen's effects clean up, so the listener has to outlive them briefly.
    return () => queueMicrotask(unsubscribe);
  }, [navigation]);

  const submit = () => {
    if (record.isPending || submitting.current) return;
    const paise = checkedAmount();
    if (paise === null) return;
    submitting.current = true;
    record.mutate(
      { payerId, receiverId, amount: fromPaise(paise) },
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
      <Stack.Screen
        options={{
          title: t('groupDetail.settleModal.title'),
          headerStyle: { backgroundColor: colors.ink },
          headerTintColor: colors.onInk,
          headerTitleStyle: { ...displayFont, fontWeight: '700', color: colors.onInk },
        }}
      />
      <Screen ink padded={false} testID="settle-screen">
        <InkHeader>
          <View style={styles.flow}>
            <Avatar name={viewerId === payerId ? me.data?.name : payerName} size={44} />
            <Icon sf="arrow.right" md="arrow_forward" size={22} color={colors.onInkSecondary} />
            <Avatar name={viewerId === receiverId ? me.data?.name : receiverName} size={44} />
            <Text tone="onInkSecondary" style={styles.flex} numberOfLines={2} testID="settle-direction">
              {t('mobile.settle.direction', { payer: payerName, receiver: receiverName })}
            </Text>
          </View>
          <View>
            <Text variant="label" tone="onInkSecondary">
              {t('soloExpenseModal.amount')}
            </Text>
            <View style={[styles.amountRow, { borderBottomColor: error ? colors.inkNegative : colors.inkBorder }]}>
              <Text variant="display" tone="onInkSecondary">
                ₹
              </Text>
              <TextInput
                testID="settle-amount"
                accessibilityLabel={t('soloExpenseModal.amount')}
                keyboardType="decimal-pad"
                value={amountText}
                onChangeText={setAmountText}
                placeholder="0"
                placeholderTextColor={colors.onInkSecondary}
                selectionColor={colors.onInk}
                style={[Typography.hero, displayFont, styles.amount, { color: colors.onInk }]}
              />
            </View>
          </View>
        </InkHeader>

        <InkSheet>
          {receiverUpi ? (
            <View testID="settle-upi" style={styles.receipt}>
              <View style={[styles.receiptRow, { borderBottomColor: colors.border }]}>
                <View style={styles.flex}>
                  <Text variant="label" tone="muted">
                    {t('mobile.settle.upiLabel', { name: receiverName })}
                  </Text>
                  <Text variant="bodyStrong" selectable>
                    {receiverUpi}
                  </Text>
                </View>
                <Button
                  testID="settle-upi-copy"
                  title={copied ? t('common.copied') : t('common.copy')}
                  variant="secondary"
                  size="sm"
                  icon={<Icon sf="doc.on.doc" md="content_copy" size={16} color={colors.text} />}
                  onPress={copyUpi}
                />
              </View>
              {Platform.OS === 'ios' ? (
                <View style={styles.apps}>
                  {IOS_UPI_APPS.map((app) => (
                    <Button
                      key={app.id}
                      testID={`settle-upi-${app.id}`}
                      title={app.name}
                      variant="outline"
                      size="sm"
                      onPress={() => void openUpiApp(() => app.url)}
                    />
                  ))}
                </View>
              ) : (
                <Button
                  testID="settle-upi-pay"
                  title={t('mobile.settle.payWithUpi')}
                  variant="outline"
                  icon={<Icon sf="iphone" md="smartphone" size={18} color={colors.primaryText} />}
                  onPress={payWithUpi}
                />
              )}
              <Text variant="caption" tone="muted" align="center">
                {t(Platform.OS === 'ios' ? 'mobile.settle.upiHintIos' : 'mobile.settle.upiHint')}
              </Text>
              {upiError ? (
                <Text variant="caption" tone="danger" testID="settle-upi-error">
                  {upiError}
                </Text>
              ) : null}
            </View>
          ) : null}

          {openedUpi ? (
            <Banner
              text={t('mobile.settle.backFromUpi', { button: t('groupDetail.settleModal.confirm') })}
              testID="settle-upi-returned"
            />
          ) : null}

          {cap !== null ? (
            <Banner
              text={t('groupDetail.settleModal.formerMemberHint', {
                name: param(raw.formerName) || t('groupDetail.someone'),
                amount: formatCurrency(cap),
              })}
            />
          ) : null}

          {/* Next to the button that was just pressed, not up by the amount (memory: ui-short-text-check-first). */}
          {error ? (
            <Text variant="caption" tone="danger" testID="settle-error" accessibilityLiveRegion="polite">
              {error}
            </Text>
          ) : null}
          <Button
            testID="settle-confirm"
            title={record.isPending ? t('groupDetail.settleModal.confirming') : t('groupDetail.settleModal.confirm')}
            loading={record.isPending}
            disabled={!viewerId}
            onPress={submit}
          />
          {groupId === SOLO_GROUP_ID ? null : (
            <Text variant="caption" tone="muted" align="center">
              {t('mobile.settle.rule')}
            </Text>
          )}
        </InkSheet>
      </Screen>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  flow: { flexDirection: 'row', alignItems: 'center', gap: Spacing.two },
  amountRow: { flexDirection: 'row', alignItems: 'center', gap: Spacing.two, borderBottomWidth: 1.5 },
  amount: { flex: 1, paddingVertical: Spacing.one, paddingHorizontal: 0 },
  receipt: { gap: Spacing.three },
  receiptRow: { flexDirection: 'row', alignItems: 'center', gap: Spacing.three, paddingBottom: 14, borderBottomWidth: StyleSheet.hairlineWidth * 2 },
  apps: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.two },
});
