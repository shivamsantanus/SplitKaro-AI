import { router } from 'expo-router';
import { useRef, useState } from 'react';
import { ActivityIndicator, Alert, Pressable, StyleSheet, Switch, View } from 'react-native';

import { ApiError, apiRequest, devSessionTools } from '@/api/client';
import { errorMessage } from '@/api/error-message';
import type { MeProfile } from '@/api/types';
import { useAuth } from '@/auth/auth-context';
import { DevCrashTest } from '@/components/dev-crash-test';
import { Avatar } from '@/components/ui/avatar';
import { Banner } from '@/components/ui/banner';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { ErrorState } from '@/components/ui/error-state';
import { Icon } from '@/components/ui/icon';
import { Input } from '@/components/ui/input';
import { ListItem } from '@/components/ui/list-item';
import { Screen } from '@/components/ui/screen';
import { Segmented } from '@/components/ui/segmented';
import { Sheet } from '@/components/ui/sheet';
import { Text } from '@/components/ui/text';
import {
  accountUnsettled,
  useAccountDeletionCheck,
  useDeleteAccount,
  useSignOutEverywhere,
  useUpdateMe,
  type AccountUnsettled,
} from '@/hooks/mutations/use-account-mutations';
import { useGroups } from '@/hooks/queries/use-groups';
import { useMe } from '@/hooks/queries/use-me';
import { useOnline } from '@/hooks/use-online';
import { useLanguage } from '@/i18n/language-context';
import { LANGUAGE_NAMES, LANGUAGES, type Translate, type TranslationKey } from '@/i18n/translations';
import { formatMonthYear } from '@/lib/dates';
import { groupDisplayName } from '@/lib/groups';
import { NAME_MAX } from '@/lib/money';
import { maskUpi } from '@/lib/upi';
import { usePushPermission } from '@/notifications/push';
import { useRealtimeStatus } from '@/realtime/connection';
import { confirmOwnerIfLocked, useAppLockSetting } from '@/security/app-lock';
import { ACCENT_NAMES, ACCENTS, type ThemeMode } from '@/theme/palette';
import { useTheme } from '@/theme/theme-context';
import { Radius, Spacing } from '@/theme/tokens';

// The web's check (src/app/(dashboard)/me/page.tsx); the server applies the same one.
const UPI_REGEX = /^[\w.-]+@[\w.-]+$/;
const UPI_MAX = 100;

export default function MeScreen() {
  const { colors } = useTheme();
  const { t } = useLanguage();
  const online = useOnline();
  const me = useMe();
  const { signOut } = useAuth();
  const everywhere = useSignOutEverywhere();
  const [signingOut, setSigningOut] = useState(false);

  const onSignOut = async () => {
    setSigningOut(true);
    // Local state clears first, so this never strands the user even when offline.
    await signOut();
  };

  const confirmEverywhere = () =>
    Alert.alert(t('mobile.profile.signOutAllTitle'), t('mobile.profile.signOutAllMessage'), [
      { text: t('common.cancel'), style: 'cancel' },
      { text: t('mobile.profile.signOutAll'), style: 'destructive', onPress: () => everywhere.mutate() },
    ]);

  let banner: { text: string; tone: 'warning' | 'danger' } | null = null;
  if (!online) banner = { text: t(me.data ? 'mobile.home.offlineStale' : 'mobile.home.offlineNoData'), tone: 'warning' };
  else if (me.isError && me.data) {
    banner = { text: `${t('mobile.home.refreshFailed')} ${errorMessage(me.error, t)}`, tone: 'danger' };
  }

  return (
    <Screen edges={['top']} onRefresh={() => me.refetch()}>
      <Text variant="title">{t('profile.title')}</Text>
      {banner && <Banner testID="me-banner" text={banner.text} tone={banner.tone} />}

      {me.data ? (
        <Profile profile={me.data} />
      ) : me.isError ? (
        <ErrorState testID="me-error" error={me.error} onRetry={() => me.refetch()} />
      ) : online ? (
        <ActivityIndicator testID="me-loading" style={styles.loading} color={colors.primary} />
      ) : null}

      <LanguageCard />
      <AppearanceCard />
      <NotificationsCard />
      <AppLockCard />
      <ActiveGroups />

      <Button
        testID="me-sign-out"
        title={signingOut ? t('mobile.home.signingOut') : t('profile.logout')}
        variant="secondary"
        onPress={onSignOut}
        loading={signingOut}
      />
      <Button
        testID="me-sign-out-all"
        title={t('mobile.profile.signOutAll')}
        variant="dangerGhost"
        loading={everywhere.isPending}
        onPress={confirmEverywhere}
      />
      {everywhere.isError ? (
        <Text variant="caption" tone="danger" testID="me-sign-out-all-error">
          {errorMessage(everywhere.error, t)}
        </Text>
      ) : null}

      <DeleteAccount />

      {__DEV__ && <DevDiagnostics />}
    </Screen>
  );
}

function Profile({ profile }: { profile: MeProfile }) {
  const { t } = useLanguage();
  const { colors } = useTheme();
  const created = new Date(profile.createdAt);

  return (
    <Card testID="me-profile">
      <View style={styles.profileHead}>
        <Avatar name={profile.name} size={56} />
        <View style={styles.flex}>
          <NameField profile={profile} />
          <View style={styles.infoRow}>
            <Icon sf="envelope" md="mail" size={14} color={colors.textMuted} />
            <Text variant="caption" tone="secondary" numberOfLines={1} style={styles.flex}>
              {profile.email}
            </Text>
          </View>
          {!Number.isNaN(created.getTime()) && (
            <View style={styles.infoRow}>
              <Icon sf="calendar" md="calendar_today" size={14} color={colors.textMuted} />
              <Text variant="caption" tone="muted">
                {t('profile.memberSince', { date: formatMonthYear(created.getMonth() + 1, created.getFullYear(), t) })}
              </Text>
            </View>
          )}
        </View>
      </View>
      <UpiField profile={profile} />
    </Card>
  );
}

function NameField({ profile }: { profile: MeProfile }) {
  const { t } = useLanguage();
  const { colors } = useTheme();
  const update = useUpdateMe();
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState('');
  const [error, setError] = useState<string | undefined>();

  const start = () => {
    setName(profile.name ?? '');
    setError(undefined);
    setEditing(true);
  };
  const save = () => {
    const trimmed = name.trim();
    if (!trimmed) {
      setError(t('apiErrors.fieldRequired', { field: t('apiErrors.fields.name') }));
      return;
    }
    if (update.isPending) return;
    update.mutate({ name: trimmed }, { onSuccess: () => setEditing(false), onError: (e) => setError(errorMessage(e, t)) });
  };

  if (!editing) {
    return (
      <Pressable
        testID="me-name"
        accessibilityRole="button"
        accessibilityLabel={`${t('profile.name')}: ${profile.name ?? t('mobile.home.nameNotSet')}. ${t('common.edit')}`}
        onPress={start}
        style={styles.infoRow}>
        <Text variant="heading" numberOfLines={2} style={styles.shrink}>
          {profile.name || t('mobile.profile.noName')}
        </Text>
        <Icon sf="pencil" md="edit" size={14} color={colors.textMuted} />
      </Pressable>
    );
  }
  return (
    <View style={styles.editor}>
      <Input
        testID="me-name-input"
        label={t('profile.name')}
        placeholder={t('profile.namePlaceholder')}
        value={name}
        onChangeText={(text) => {
          setName(text);
          setError(undefined);
        }}
        maxLength={NAME_MAX}
        autoFocus
        onSubmitEditing={save}
        error={error}
      />
      <View style={styles.editorActions}>
        <Button testID="me-name-cancel" title={t('common.cancel')} size="sm" variant="ghost" onPress={() => setEditing(false)} />
        <Button testID="me-name-save" title={t('profile.saveName')} size="sm" loading={update.isPending} onPress={save} />
      </View>
    </View>
  );
}

function UpiField({ profile }: { profile: MeProfile }) {
  const { t } = useLanguage();
  const { colors } = useTheme();
  const update = useUpdateMe();
  const [editing, setEditing] = useState(false);
  const [upi, setUpi] = useState('');
  const [error, setError] = useState<string | undefined>();

  const start = () => {
    setUpi(profile.upiId ?? '');
    setError(undefined);
    setEditing(true);
  };
  // An empty value removes the UPI ID (API_CONTRACT §2.2B).
  const save = () => {
    const trimmed = upi.trim();
    if (trimmed && !UPI_REGEX.test(trimmed)) {
      setError(t('profile.upiError'));
      return;
    }
    if (update.isPending) return;
    update.mutate({ upiId: trimmed }, { onSuccess: () => setEditing(false), onError: (e) => setError(errorMessage(e, t)) });
  };

  if (!editing) {
    return (
      <Pressable
        testID="me-upi"
        accessibilityRole="button"
        accessibilityLabel={`${t('profile.upiId')}: ${profile.upiId ? maskUpi(profile.upiId) : t('mobile.home.upiNotSet')}. ${t('common.edit')}`}
        onPress={start}
        style={[styles.upiRow, { borderColor: colors.border }]}>
        <Icon sf="iphone" md="smartphone" size={16} color={colors.textMuted} />
        <View style={styles.flex}>
          <Text variant="label" tone="secondary">
            {t('profile.upiId')}
          </Text>
          <Text tone={profile.upiId ? 'default' : 'muted'}>{profile.upiId ? maskUpi(profile.upiId) : t('mobile.profile.addUpi')}</Text>
        </View>
        <Icon sf="pencil" md="edit" size={14} color={colors.textMuted} />
      </Pressable>
    );
  }
  return (
    <View style={styles.editor}>
      <Input
        testID="me-upi-input"
        label={t('profile.upiId')}
        placeholder={t('profile.upiPlaceholder')}
        value={upi}
        onChangeText={(text) => {
          setUpi(text);
          setError(undefined);
        }}
        autoCapitalize="none"
        autoCorrect={false}
        autoComplete="off"
        keyboardType="email-address"
        maxLength={UPI_MAX}
        autoFocus
        onSubmitEditing={save}
        error={error}
        hint={t('profile.upiDescription')}
      />
      <View style={styles.editorActions}>
        <Button testID="me-upi-cancel" title={t('common.cancel')} size="sm" variant="ghost" onPress={() => setEditing(false)} />
        <Button testID="me-upi-save" title={t('profile.saveUpi')} size="sm" loading={update.isPending} onPress={save} />
      </View>
    </View>
  );
}

// An older server has no DELETE /api/me yet: Next answers 405 for a method the route doesn't export.
function deletionErrorMessage(error: unknown, t: Translate) {
  if (error instanceof ApiError && error.status === 405) return t('mobile.account.notAvailable');
  return errorMessage(error, t);
}

// Both app stores require in-app deletion. The server anonymises the account only while every balance is settled,
// so the tap asks first and the sheet either says what to settle or confirms; on success the hook signs this
// device out and the login screen says why.
function DeleteAccount() {
  const { t } = useLanguage();
  const check = useAccountDeletionCheck();
  const deletion = useDeleteAccount();
  const [open, setOpen] = useState(false);
  const [unsettled, setUnsettled] = useState<AccountUnsettled | null>(null);
  const [verifying, setVerifying] = useState(false);
  const [lockProblem, setLockProblem] = useState<TranslationKey | null>(null);
  // State lands a render later, so without these a quick double tap could send a request twice.
  const checking = useRef(false);
  const busy = useRef(false);
  const working = verifying || deletion.isPending;
  const problem = lockProblem
    ? t(lockProblem)
    : deletion.isError && !accountUnsettled(deletion.error)
      ? deletionErrorMessage(deletion.error, t)
      : null;
  const outsideProblem = problem ?? (check.isError ? errorMessage(check.error, t) : null);

  const start = async () => {
    if (checking.current) return;
    // A deletion still in flight after the sheet was swiped away: just show it again.
    if (busy.current) {
      setOpen(true);
      return;
    }
    checking.current = true;
    deletion.reset();
    setLockProblem(null);
    try {
      setUnsettled(await check.mutateAsync());
      setOpen(true);
    } catch {
      // Shown under the button; a session or account that is gone signs out in the hook.
    } finally {
      checking.current = false;
    }
  };

  const confirm = async () => {
    if (busy.current) return;
    busy.current = true;
    deletion.reset();
    setLockProblem(null);
    setVerifying(true);
    const owner = await confirmOwnerIfLocked(t, 'mobile.account.authPrompt');
    setVerifying(false);
    if (owner !== 'ok') {
      busy.current = false;
      if (owner !== 'cancelled') setLockProblem(owner.problem);
      return;
    }
    try {
      await deletion.mutateAsync();
    } catch (error) {
      // A balance changed since the check: the same sheet now says what to settle.
      const raced = accountUnsettled(error);
      if (raced) {
        setUnsettled(raced);
        setOpen(true);
      }
    } finally {
      busy.current = false;
    }
  };

  return (
    <>
      <Button
        testID="me-delete-account"
        title={t('mobile.account.deleteAccount')}
        variant="dangerGhost"
        loading={check.isPending}
        onPress={() => void start()}
      />
      <Text variant="caption" tone="muted" align="center">
        {t('mobile.account.deleteHint')}
      </Text>
      {!open && outsideProblem ? (
        <Text variant="caption" tone="danger" testID="me-delete-account-error">
          {outsideProblem}
        </Text>
      ) : null}
      <Sheet
        testID="me-delete-account-sheet"
        visible={open}
        onClose={() => setOpen(false)}
        title={t(unsettled ? 'mobile.account.unsettledTitle' : 'mobile.account.confirmTitle')}>
        {unsettled ? (
          <UnsettledList unsettled={unsettled} onLeave={() => setOpen(false)} />
        ) : (
          <>
            <Text>{t('mobile.account.confirmIntro')}</Text>
            <Text tone="secondary">{t('mobile.account.confirmEffect')}</Text>
            {problem ? (
              <Text variant="caption" tone="danger" testID="me-delete-account-sheet-error">
                {problem}
              </Text>
            ) : null}
            <Button
              testID="me-delete-account-confirm"
              title={deletion.isPending ? t('mobile.account.deleting') : t('mobile.account.confirm')}
              variant="danger"
              loading={working}
              onPress={() => void confirm()}
            />
          </>
        )}
        <Button
          testID="me-delete-account-cancel"
          title={t(unsettled ? 'common.close' : 'common.cancel')}
          variant="secondary"
          onPress={() => setOpen(false)}
        />
      </Sheet>
    </>
  );
}

// Nothing can be deleted yet. Each group opens; individual balances live under Groups › People.
function UnsettledList({ unsettled, onLeave }: { unsettled: AccountUnsettled; onLeave: () => void }) {
  const { t } = useLanguage();
  const known = useGroups(false).data;
  const open = (
    <Text variant="label" tone="primary">
      {t('common.open')}
    </Text>
  );

  return (
    <View testID="me-delete-account-unsettled" style={styles.unsettled}>
      <Text tone="secondary">{t('mobile.account.unsettledMessage')}</Text>
      {unsettled.groups.map((group) => (
        <ListItem
          key={group.id}
          testID={`me-unsettled-group-${group.id}`}
          // The server names the individual-payments group in English; the cached list knows which one it is.
          title={groupDisplayName({ name: group.name, isSolo: known?.some((g) => g.id === group.id && g.isSolo) }, t)}
          subtitle={group.isMember ? undefined : t('mobile.account.leftGroupHint')}
          onPress={
            group.isMember
              ? () => {
                  onLeave();
                  router.push({ pathname: '/group/[groupId]', params: { groupId: group.id } });
                }
              : undefined
          }
          trailing={group.isMember ? open : undefined}
        />
      ))}
      {unsettled.hasIndividualBalances && (
        <ListItem
          testID="me-unsettled-individual"
          title={t('mobile.account.individualBalances')}
          subtitle={t('mobile.account.individualHint')}
          onPress={() => {
            onLeave();
            // A fresh `at` per tap, so Groups switches to People even if it already has this request.
            router.navigate({ pathname: '/groups', params: { segment: 'people', at: String(Date.now()) } });
          }}
          trailing={open}
        />
      )}
    </View>
  );
}

function LanguageCard() {
  const { t, language, setLanguage } = useLanguage();
  return (
    <Card>
      <Text variant="label" tone="secondary">
        {t('mobile.appearance.language')}
      </Text>
      <Segmented
        testID="me-language"
        value={language}
        onChange={setLanguage}
        options={LANGUAGES.map((value) => ({ value, label: LANGUAGE_NAMES[value] }))}
      />
    </Card>
  );
}

function NotificationsCard() {
  const { t } = useLanguage();
  const { permission, enable } = usePushPermission();
  if (permission === null) return null;

  const text =
    permission === 'granted'
      ? t('mobile.notifications.on')
      : permission === 'blocked'
        ? t('mobile.notifications.blocked')
        : t('mobile.notifications.off');

  return (
    <Card testID="me-notifications">
      <Text variant="label" tone="secondary">
        {t('mobile.notifications.title')}
      </Text>
      <Text testID="me-notifications-status">{text}</Text>
      {permission !== 'granted' && (
        <Button
          testID="me-notifications-enable"
          title={permission === 'blocked' ? t('mobile.notifications.openSettings') : t('mobile.notifications.turnOn')}
          variant="secondary"
          onPress={() => void enable()}
        />
      )}
    </Card>
  );
}

function AppLockCard() {
  const { t } = useLanguage();
  const { colors } = useTheme();
  const lock = useAppLockSetting();

  return (
    <Card testID="me-app-lock">
      <View style={styles.infoRow}>
        <Text variant="bodyStrong" style={styles.flex}>
          {t('mobile.lock.title')}
        </Text>
        <Switch
          testID="me-app-lock-switch"
          accessibilityLabel={t('mobile.lock.title')}
          value={lock.on}
          disabled={lock.busy}
          onValueChange={(next) => void lock.change(next)}
          trackColor={{ false: colors.borderStrong, true: colors.primary }}
          thumbColor={lock.on ? colors.onPrimary : colors.textMuted}
        />
      </View>
      <Text variant="caption" tone="secondary">
        {t('mobile.lock.description')}
      </Text>
      {lock.problem ? (
        <Text variant="caption" tone="danger" testID="me-app-lock-problem">
          {lock.problem}
        </Text>
      ) : null}
    </Card>
  );
}

function AppearanceCard() {
  const { t } = useLanguage();
  const { colors, mode, setMode, accent, setAccent } = useTheme();
  const modes: { value: ThemeMode; label: string }[] = [
    { value: 'system', label: t('mobile.appearance.system') },
    { value: 'light', label: t('mobile.appearance.light') },
    { value: 'dark', label: t('mobile.appearance.dark') },
  ];

  return (
    <Card>
      <Text variant="label" tone="secondary">
        {t('profile.appearance')}
      </Text>
      <Segmented testID="me-theme-mode" value={mode} onChange={setMode} options={modes} />
      <Text variant="caption" tone="secondary">
        {t('profile.themeColor')}
      </Text>
      <View style={styles.swatches}>
        {ACCENT_NAMES.map((name) => {
          const label = t(`profile.theme${name.charAt(0).toUpperCase()}${name.slice(1)}` as TranslationKey);
          const selected = accent === name;
          return (
            <Pressable
              key={name}
              testID={`me-accent-${name}`}
              accessibilityRole="radio"
              accessibilityLabel={label}
              accessibilityState={{ selected }}
              onPress={() => setAccent(name)}
              style={[
                styles.swatch,
                // The swatch is the accent's own colour, the one value here that can't be a theme token.
                { backgroundColor: ACCENTS[name].primary, borderColor: selected ? colors.text : 'transparent' },
              ]}>
              {selected && <Icon sf="checkmark" md="check" size={16} color={colors.onPrimary} />}
            </Pressable>
          );
        })}
      </View>
    </Card>
  );
}

function ActiveGroups() {
  const { t } = useLanguage();
  const groups = useGroups(false);
  const real = (groups.data ?? []).filter((group) => !group.isSolo);

  return (
    <Card testID="me-groups">
      <View style={styles.infoRow}>
        <Text variant="label" tone="secondary" style={styles.flex}>
          {t('profile.activeGroups')}
        </Text>
        <Text variant="bodyStrong" tone="primary">
          {String(real.length)}
        </Text>
      </View>
      {groups.isError ? (
        <ErrorState error={groups.error} onRetry={() => groups.refetch()} />
      ) : !groups.data ? (
        <Text variant="caption" tone="secondary">
          {t('profile.loadingGroups')}
        </Text>
      ) : real.length === 0 ? (
        <Text variant="caption" tone="secondary">
          {t('profile.noGroups')}
        </Text>
      ) : (
        real.map((group) => (
          <ListItem
            key={group.id}
            testID={`me-group-${group.id}`}
            title={group.name}
            onPress={() => router.push({ pathname: '/group/[groupId]', params: { groupId: group.id } })}
            trailing={
              <Text variant="label" tone="primary">
                {t('common.open')}
              </Text>
            }
          />
        ))
      )}
    </Card>
  );
}

// Dev builds only: drives the Phase 1 token-expiry and single-flight checks without
// waiting 15 minutes for a real expiry, and links to the Phase 5 kitchen sink.
function DevDiagnostics() {
  const { t } = useLanguage();
  const [output, setOutput] = useState('');
  const [busy, setBusy] = useState(false);
  const realtime = useRealtimeStatus();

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
      <Text testID="dev-realtime">{t('mobile.dev.realtime', { status: realtime })}</Text>
      <Button testID="dev-kitchen-sink" title={t('mobile.dev.openKitchenSink')} variant="secondary" onPress={() => router.push('/kitchen-sink')} />
      <Button testID="dev-expire" title={t('mobile.dev.expireToken')} variant="secondary" onPress={run(devSessionTools.expireAccessToken)} />
      <Button testID="dev-corrupt" title={t('mobile.dev.corruptToken')} variant="secondary" onPress={run(devSessionTools.corruptAccessToken)} />
      <Button testID="dev-parallel" title={t('mobile.dev.parallel')} variant="secondary" onPress={fireParallel} loading={busy} />
      {output ? <Text testID="dev-output">{output}</Text> : null}
      <DevCrashTest />
    </Card>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  shrink: { flexShrink: 1 },
  loading: { paddingVertical: Spacing.five },
  profileHead: { flexDirection: 'row', alignItems: 'flex-start', gap: Spacing.three },
  infoRow: { flexDirection: 'row', alignItems: 'center', gap: Spacing.one },
  upiRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
    paddingTop: Spacing.two,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  editor: { gap: Spacing.two },
  editorActions: { flexDirection: 'row', justifyContent: 'flex-end', gap: Spacing.two },
  unsettled: { gap: Spacing.two },
  swatches: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.three },
  swatch: { width: 40, height: 40, borderRadius: Radius.pill, borderWidth: 3, alignItems: 'center', justifyContent: 'center' },
});
