import { router } from 'expo-router';
import { useRef, useState, type ReactNode } from 'react';
import { ActivityIndicator, Alert, Pressable, StyleSheet, View } from 'react-native';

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
import { InkHeader, InkSheet } from '@/components/ui/ink';
import { Input } from '@/components/ui/input';
import { ListItem } from '@/components/ui/list-item';
import { Screen } from '@/components/ui/screen';
import { Segmented } from '@/components/ui/segmented';
import { Sheet } from '@/components/ui/sheet';
import { Skeleton } from '@/components/ui/skeleton';
import { Text } from '@/components/ui/text';
import { Toggle } from '@/components/ui/toggle';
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
    <Screen ink edges={['top']} padded={false} onRefresh={() => me.refetch()}>
      <InkHeader>
        {me.data ? (
          <ProfileHeader profile={me.data} />
        ) : me.isError || !online ? null : (
          <View style={styles.headerRow}>
            <Skeleton width={64} height={64} radius={Radius.pill} color={colors.inkTile} />
            <View style={[styles.flex, styles.stack]}>
              <Skeleton width={160} height={24} color={colors.inkTile} />
              <Skeleton width={200} height={14} color={colors.inkTile} />
            </View>
          </View>
        )}
      </InkHeader>

      <InkSheet>
        {banner && <Banner testID="me-banner" text={banner.text} tone={banner.tone} />}

        {me.data ? (
          <Section label={t('profile.title')}>
            <NameField profile={me.data} />
            <UpiField profile={me.data} />
          </Section>
        ) : me.isError ? (
          <ErrorState testID="me-error" error={me.error} onRetry={() => me.refetch()} />
        ) : online ? (
          <ActivityIndicator testID="me-loading" style={styles.loading} color={colors.primary} />
        ) : null}

        <AppearanceSection />
        <Section label={t('mobile.appearance.language')}>
          <LanguagePicker />
        </Section>
        <Section>
          <NotificationsRow />
          <AppLockRow />
        </Section>
        <ActiveGroups />

        <View style={styles.account}>
          <Button
            testID="me-sign-out"
            title={signingOut ? t('mobile.home.signingOut') : t('profile.logout')}
            variant="secondary"
            icon={<Icon sf="rectangle.portrait.and.arrow.right" md="logout" size={18} color={colors.text} />}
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
        </View>

        {__DEV__ && <DevDiagnostics />}
      </InkSheet>
    </Screen>
  );
}

// A titled block of divider rows.
function Section({ label, trailing, children, testID }: { label?: string; trailing?: ReactNode; children: ReactNode; testID?: string }) {
  return (
    <View testID={testID}>
      {label ? (
        <View style={styles.sectionHead}>
          <Text variant="label" tone="muted" style={styles.flex}>
            {label}
          </Text>
          {trailing}
        </View>
      ) : null}
      {children}
    </View>
  );
}

function ProfileHeader({ profile }: { profile: MeProfile }) {
  const { t } = useLanguage();
  const { colors } = useTheme();
  const created = new Date(profile.createdAt);

  return (
    <View testID="me-profile" style={styles.headerRow}>
      <View style={[styles.avatarRing, { borderColor: colors.inkBorder }]}>
        <Avatar name={profile.name} size={64} />
      </View>
      <View style={styles.flex}>
        <Text variant="title" tone="onInk" numberOfLines={2}>
          {profile.name || t('mobile.profile.noName')}
        </Text>
        <Text variant="caption" tone="onInkSecondary" numberOfLines={1}>
          {profile.email}
        </Text>
        {!Number.isNaN(created.getTime()) && (
          <Text variant="caption" tone="onInkSecondary">
            {t('profile.memberSince', { date: formatMonthYear(created.getMonth() + 1, created.getFullYear(), t) })}
          </Text>
        )}
      </View>
    </View>
  );
}

// "Name    Aarav Sharma  ✎": tapping it opens the editor in place.
function ValueRow({
  testID,
  label,
  value,
  muted,
  accessibilityLabel,
  onPress,
}: {
  testID: string;
  label: string;
  value: string;
  muted?: boolean;
  accessibilityLabel: string;
  onPress: () => void;
}) {
  const { colors } = useTheme();
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      onPress={onPress}
      android_ripple={{ color: colors.border }}
      style={[styles.valueRow, { borderBottomColor: colors.border }]}>
      <Text variant="bodyStrong">{label}</Text>
      <Text tone={muted ? 'muted' : 'secondary'} numberOfLines={1} style={styles.value}>
        {value}
      </Text>
      <Icon sf="pencil" md="edit" size={16} color={colors.textMuted} />
    </Pressable>
  );
}

function NameField({ profile }: { profile: MeProfile }) {
  const { t } = useLanguage();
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
      <ValueRow
        testID="me-name"
        label={t('profile.name')}
        value={profile.name || t('mobile.profile.noName')}
        muted={!profile.name}
        accessibilityLabel={`${t('profile.name')}: ${profile.name ?? t('mobile.home.nameNotSet')}. ${t('common.edit')}`}
        onPress={start}
      />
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
      <ValueRow
        testID="me-upi"
        label={t('profile.upiId')}
        value={profile.upiId ? maskUpi(profile.upiId) : t('mobile.profile.addUpi')}
        muted={!profile.upiId}
        accessibilityLabel={`${t('profile.upiId')}: ${profile.upiId ? maskUpi(profile.upiId) : t('mobile.home.upiNotSet')}. ${t('common.edit')}`}
        onPress={start}
      />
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
    <Text variant="caption" tone="primary" style={styles.bold}>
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

function LanguagePicker() {
  const { language, setLanguage } = useLanguage();
  return (
    <Segmented
      testID="me-language"
      value={language}
      onChange={setLanguage}
      options={LANGUAGES.map((value) => ({ value, label: LANGUAGE_NAMES[value] }))}
    />
  );
}

function NotificationsRow() {
  const { t } = useLanguage();
  const { colors } = useTheme();
  const { permission, enable } = usePushPermission();
  if (permission === null) return null;

  const text =
    permission === 'granted'
      ? t('mobile.notifications.on')
      : permission === 'blocked'
        ? t('mobile.notifications.blocked')
        : t('mobile.notifications.off');

  return (
    <View testID="me-notifications" style={[styles.settingRow, { borderBottomColor: colors.border }]}>
      <View style={styles.settingHead}>
        <Icon sf="bell" md="notifications" size={20} color={colors.textSecondary} />
        <Text variant="bodyStrong" style={styles.flex}>
          {t('mobile.notifications.title')}
        </Text>
      </View>
      <Text variant="caption" tone="secondary" testID="me-notifications-status" style={styles.settingText}>
        {text}
      </Text>
      {permission !== 'granted' && (
        <View style={styles.settingText}>
          <Button
            testID="me-notifications-enable"
            title={permission === 'blocked' ? t('mobile.notifications.openSettings') : t('mobile.notifications.turnOn')}
            variant="secondary"
            size="sm"
            onPress={() => void enable()}
          />
        </View>
      )}
    </View>
  );
}

function AppLockRow() {
  const { t } = useLanguage();
  const { colors } = useTheme();
  const lock = useAppLockSetting();

  return (
    <View testID="me-app-lock" style={[styles.settingRow, { borderBottomColor: colors.border }]}>
      <View style={styles.settingHead}>
        <Icon sf="lock" md="lock" size={20} color={colors.textSecondary} />
        <Text variant="bodyStrong" style={styles.flex}>
          {t('mobile.lock.title')}
        </Text>
        <Toggle
          testID="me-app-lock-switch"
          accessibilityLabel={t('mobile.lock.title')}
          value={lock.on}
          disabled={lock.busy}
          onValueChange={(next) => void lock.change(next)}
        />
      </View>
      <Text variant="caption" tone="secondary" style={styles.settingText}>
        {t('mobile.lock.description')}
      </Text>
      {lock.problem ? (
        <Text variant="caption" tone="danger" testID="me-app-lock-problem" style={styles.settingText}>
          {lock.problem}
        </Text>
      ) : null}
    </View>
  );
}

function AppearanceSection() {
  const { t } = useLanguage();
  const { colors, mode, setMode, accent, setAccent } = useTheme();
  const modes: { value: ThemeMode; label: string }[] = [
    { value: 'system', label: t('mobile.appearance.system') },
    { value: 'light', label: t('mobile.appearance.light') },
    { value: 'dark', label: t('mobile.appearance.dark') },
  ];

  return (
    <Section label={t('profile.appearance')}>
      <View style={styles.appearance}>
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
                style={[styles.swatchRing, { borderColor: selected ? colors.text : 'transparent' }]}>
                {/* The swatch is the accent's own colour, the one value here that can't be a theme token. */}
                <View style={[styles.swatch, { backgroundColor: ACCENTS[name].primary }]}>
                  {selected && <Icon sf="checkmark" md="check" size={16} color={colors.onPrimary} />}
                </View>
              </Pressable>
            );
          })}
        </View>
      </View>
    </Section>
  );
}

function ActiveGroups() {
  const { t } = useLanguage();
  const { colors } = useTheme();
  const groups = useGroups(false);
  const real = (groups.data ?? []).filter((group) => !group.isSolo);

  return (
    <Section
      testID="me-groups"
      label={t('profile.activeGroups')}
      trailing={
        <Text variant="caption" tone="primary" style={styles.bold}>
          {String(real.length)}
        </Text>
      }>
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
            trailing={<Icon sf="chevron.right" md="chevron_right" size={18} color={colors.textMuted} />}
          />
        ))
      )}
    </Section>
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
      <Text variant="label" tone="muted">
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
  bold: { fontWeight: '700' },
  stack: { gap: Spacing.two },
  loading: { paddingVertical: Spacing.five },
  headerRow: { flexDirection: 'row', alignItems: 'center', gap: Spacing.three },
  avatarRing: { borderWidth: 3, borderRadius: Radius.pill },
  sectionHead: { flexDirection: 'row', alignItems: 'center', gap: Spacing.two, paddingTop: Spacing.two, paddingBottom: Spacing.one },
  valueRow: {
    minHeight: 56,
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.three,
    paddingVertical: 12,
    borderBottomWidth: StyleSheet.hairlineWidth * 2,
  },
  value: { flex: 1, textAlign: 'right' },
  editor: { gap: Spacing.two, paddingVertical: Spacing.three },
  editorActions: { flexDirection: 'row', justifyContent: 'flex-end', gap: Spacing.two },
  unsettled: { gap: Spacing.two },
  settingRow: { paddingVertical: 14, gap: Spacing.one, borderBottomWidth: StyleSheet.hairlineWidth * 2 },
  settingHead: { flexDirection: 'row', alignItems: 'center', gap: Spacing.three, minHeight: 32 },
  settingText: { marginLeft: 20 + Spacing.three },
  appearance: { gap: Spacing.three, paddingVertical: Spacing.two },
  swatches: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.three },
  swatchRing: { borderWidth: 2.5, borderRadius: Radius.pill, padding: 2 },
  swatch: { width: 36, height: 36, borderRadius: Radius.pill, alignItems: 'center', justifyContent: 'center' },
  account: { gap: Spacing.two, paddingTop: Spacing.three },
});
