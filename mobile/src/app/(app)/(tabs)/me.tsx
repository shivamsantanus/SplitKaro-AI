import { router } from 'expo-router';
import { useState } from 'react';
import { ActivityIndicator, StyleSheet, View } from 'react-native';

import { apiRequest, devSessionTools } from '@/api/client';
import { errorMessage } from '@/api/error-message';
import type { MeProfile } from '@/api/types';
import { useAuth } from '@/auth/auth-context';
import { Banner } from '@/components/ui/banner';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { ErrorState } from '@/components/ui/error-state';
import { Screen } from '@/components/ui/screen';
import { Text } from '@/components/ui/text';
import { useMe } from '@/hooks/queries/use-me';
import { useOnline } from '@/hooks/use-online';
import { useLanguage } from '@/i18n/language-context';
import { formatDate } from '@/lib/dates';
import { useTheme } from '@/theme/theme-context';
import { Spacing } from '@/theme/tokens';

export default function MeScreen() {
  const { colors } = useTheme();
  const { t } = useLanguage();
  const online = useOnline();
  const me = useMe();
  const { signOut } = useAuth();
  const [signingOut, setSigningOut] = useState(false);

  const onSignOut = async () => {
    setSigningOut(true);
    // Local state clears first, so this never strands the user even when offline.
    await signOut();
  };

  let banner: { text: string; tone: 'warning' | 'danger' } | null = null;
  if (!online) banner = { text: t(me.data ? 'mobile.home.offlineStale' : 'mobile.home.offlineNoData'), tone: 'warning' };
  else if (me.isError && me.data) {
    banner = { text: `${t('mobile.home.refreshFailed')} ${errorMessage(me.error, t)}`, tone: 'danger' };
  }

  return (
    <Screen edges={['top']} onRefresh={() => me.refetch()}>
      <Text variant="title">{t('nav.me')}</Text>
      {banner && <Banner testID="me-banner" text={banner.text} tone={banner.tone} />}

      {me.data ? (
        <Profile profile={me.data} />
      ) : me.isError ? (
        <ErrorState testID="me-error" error={me.error} onRetry={() => me.refetch()} />
      ) : online ? (
        <ActivityIndicator testID="me-loading" style={styles.loading} color={colors.primary} />
      ) : null}

      <Button
        testID="me-sign-out"
        title={signingOut ? t('mobile.home.signingOut') : t('profile.logout')}
        variant="secondary"
        onPress={onSignOut}
        loading={signingOut}
      />

      {__DEV__ && <DevDiagnostics />}
    </Screen>
  );
}

function Profile({ profile }: { profile: MeProfile }) {
  const { t } = useLanguage();
  const rows: [string, string][] = [
    [t('profile.name'), profile.name ?? t('mobile.home.nameNotSet')],
    [t('profile.email'), profile.email],
    [t('profile.upiId'), profile.upiId ?? t('mobile.home.upiNotSet')],
  ];

  return (
    <Card testID="me-profile">
      <Text variant="label" tone="secondary">
        {t('mobile.home.signedInAs')}
      </Text>
      {rows.map(([label, value]) => (
        <View key={label} style={styles.row}>
          <Text variant="caption" tone="secondary">
            {label}
          </Text>
          <Text numberOfLines={2}>{value}</Text>
        </View>
      ))}
      <Text variant="caption" tone="secondary">
        {t('profile.memberSince', { date: formatDate(profile.createdAt, t) })}
      </Text>
    </Card>
  );
}

// Dev builds only: drives the Phase 1 token-expiry and single-flight checks without
// waiting 15 minutes for a real expiry, and links to the Phase 5 kitchen sink.
function DevDiagnostics() {
  const { t } = useLanguage();
  const [output, setOutput] = useState('');
  const [busy, setBusy] = useState(false);

  const fireParallel = async () => {
    setBusy(true);
    const before = devSessionTools.refreshCallCount();
    const results = await Promise.allSettled([0, 1, 2].map(() => apiRequest<MeProfile>('/api/me')));
    const refreshes = devSessionTools.refreshCallCount() - before;
    const labels = results.map((r) => (r.status === 'fulfilled' ? t('mobile.dev.ok') : errorMessage(r.reason, t)));
    setOutput(t('mobile.dev.parallelResult', { results: labels.join(', '), refreshes }));
    setBusy(false);
  };

  const run = (action: () => void) => () => {
    action();
    setOutput(t('mobile.dev.refreshCount', { count: devSessionTools.refreshCallCount() }));
  };

  return (
    <Card>
      <Text variant="label" tone="secondary">
        {t('mobile.dev.title')}
      </Text>
      <Button testID="dev-kitchen-sink" title={t('mobile.dev.openKitchenSink')} variant="secondary" onPress={() => router.push('/kitchen-sink')} />
      <Button testID="dev-expire" title={t('mobile.dev.expireToken')} variant="secondary" onPress={run(devSessionTools.expireAccessToken)} />
      <Button testID="dev-corrupt" title={t('mobile.dev.corruptToken')} variant="secondary" onPress={run(devSessionTools.corruptAccessToken)} />
      <Button testID="dev-parallel" title={t('mobile.dev.parallel')} variant="secondary" onPress={fireParallel} loading={busy} />
      {output ? <Text testID="dev-output">{output}</Text> : null}
    </Card>
  );
}

const styles = StyleSheet.create({
  loading: { paddingVertical: Spacing.five },
  row: { gap: Spacing.half },
});
