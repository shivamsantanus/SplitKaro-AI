import { useState } from 'react';
import { ActivityIndicator, RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';

import { apiRequest, devSessionTools } from '@/api/client';
import { errorMessage } from '@/api/error-message';
import type { MeProfile } from '@/api/types';
import { useAuth } from '@/auth/auth-context';
import { Button } from '@/components/button';
import { strings } from '@/constants/strings';
import { Spacing, type ThemeColors } from '@/constants/theme';
import { useMe } from '@/hooks/queries/use-me';
import { useOnline } from '@/hooks/use-online';
import { useTheme } from '@/hooks/use-theme';

export default function HomeScreen() {
  const colors = useTheme();
  const online = useOnline();
  const me = useMe();
  const { signOut } = useAuth();
  const [pulling, setPulling] = useState(false);
  const [signingOut, setSigningOut] = useState(false);

  const onRefresh = async () => {
    // Offline, a refetch is paused until reconnect and the spinner would never stop.
    if (!online) return;
    setPulling(true);
    try {
      await me.refetch();
    } finally {
      setPulling(false);
    }
  };

  const onSignOut = async () => {
    setSigningOut(true);
    // Local state clears first, so this never strands the user even when offline.
    await signOut();
  };

  let banner: { text: string; tone: 'warning' | 'danger' } | null = null;
  if (!online) banner = { text: me.data ? strings.home.offlineStale : strings.home.offlineNoData, tone: 'warning' };
  else if (me.isError && me.data) banner = { text: `${strings.home.refreshFailed} ${errorMessage(me.error)}`, tone: 'danger' };

  return (
    <ScrollView
      style={{ backgroundColor: colors.background }}
      contentContainerStyle={styles.content}
      refreshControl={
        <RefreshControl
          // If the network drops mid-pull the refetch pauses until reconnect; don't spin meanwhile.
          refreshing={pulling && me.fetchStatus === 'fetching'}
          onRefresh={onRefresh}
          tintColor={colors.primary}
          colors={[colors.primary]}
        />
      }>
      {banner && (
        <Text
          testID="home-banner"
          style={[
            styles.banner,
            banner.tone === 'warning'
              ? { color: colors.warningText, backgroundColor: colors.warningBackground }
              : { color: colors.danger, backgroundColor: colors.dangerBackground },
          ]}>
          {banner.text}
        </Text>
      )}

      {me.data ? (
        <Profile profile={me.data} colors={colors} />
      ) : me.isError ? (
        <View style={styles.centered}>
          <Text testID="home-error" style={[styles.errorText, { color: colors.danger }]}>
            {errorMessage(me.error)}
          </Text>
          <Button testID="home-retry" title={strings.home.retry} variant="secondary" onPress={() => me.refetch()} />
        </View>
      ) : online ? (
        <ActivityIndicator testID="home-loading" style={styles.centered} color={colors.primary} />
      ) : null}

      <Button
        testID="home-sign-out"
        title={signingOut ? strings.home.signingOut : strings.home.signOut}
        variant="secondary"
        onPress={onSignOut}
        loading={signingOut}
      />

      {__DEV__ && <DevDiagnostics colors={colors} />}
    </ScrollView>
  );
}

function Profile({ profile, colors }: { profile: MeProfile; colors: ThemeColors }) {
  const rows: [string, string][] = [
    [strings.home.name, profile.name ?? strings.home.nameNotSet],
    [strings.home.email, profile.email],
    [strings.home.upiId, profile.upiId ?? strings.home.upiNotSet],
    [strings.home.memberSince, new Date(profile.createdAt).toLocaleDateString()],
  ];

  return (
    <View testID="home-profile" style={[styles.card, { backgroundColor: colors.card, borderColor: colors.border }]}>
      <Text style={[styles.caption, { color: colors.textSecondary }]}>{strings.home.signedInAs}</Text>
      {rows.map(([label, value]) => (
        <View key={label} style={styles.row}>
          <Text style={[styles.label, { color: colors.textSecondary }]}>{label}</Text>
          <Text style={[styles.value, { color: colors.text }]} numberOfLines={2}>
            {value}
          </Text>
        </View>
      ))}
    </View>
  );
}

// Dev builds only: drives the Phase 1 token-expiry and single-flight checks without
// waiting 15 minutes for a real expiry.
function DevDiagnostics({ colors }: { colors: ThemeColors }) {
  const [output, setOutput] = useState('');
  const [busy, setBusy] = useState(false);

  const fireParallel = async () => {
    setBusy(true);
    const before = devSessionTools.refreshCallCount();
    const results = await Promise.allSettled([0, 1, 2].map(() => apiRequest<MeProfile>('/api/me')));
    const refreshes = devSessionTools.refreshCallCount() - before;
    const labels = results.map((r) => (r.status === 'fulfilled' ? strings.dev.ok : errorMessage(r.reason)));
    setOutput(strings.dev.parallelResult(labels, refreshes));
    setBusy(false);
  };

  const run = (action: () => void) => () => {
    action();
    setOutput(strings.dev.refreshCount(devSessionTools.refreshCallCount()));
  };

  return (
    <View style={[styles.card, { backgroundColor: colors.card, borderColor: colors.border }]}>
      <Text style={[styles.caption, { color: colors.textSecondary }]}>{strings.dev.title}</Text>
      <Button testID="dev-expire" title={strings.dev.expireToken} variant="secondary" onPress={run(devSessionTools.expireAccessToken)} />
      <Button testID="dev-corrupt" title={strings.dev.corruptToken} variant="secondary" onPress={run(devSessionTools.corruptAccessToken)} />
      <Button testID="dev-parallel" title={strings.dev.parallel} variant="secondary" onPress={fireParallel} loading={busy} />
      {output ? (
        <Text testID="dev-output" style={[styles.value, { color: colors.text }]}>
          {output}
        </Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  content: { padding: Spacing.three, gap: Spacing.three, flexGrow: 1 },
  banner: { borderRadius: 12, padding: Spacing.three, fontSize: 14 },
  centered: { paddingVertical: Spacing.five, alignItems: 'center', gap: Spacing.three },
  errorText: { fontSize: 15, textAlign: 'center' },
  card: { borderRadius: 16, borderWidth: StyleSheet.hairlineWidth, padding: Spacing.three, gap: Spacing.two },
  caption: { fontSize: 13, fontWeight: '600', textTransform: 'uppercase' },
  row: { gap: 2 },
  label: { fontSize: 13 },
  value: { fontSize: 16 },
});
