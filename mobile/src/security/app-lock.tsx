import AsyncStorage from '@react-native-async-storage/async-storage';
import * as LocalAuthentication from 'expo-local-authentication';
import * as ScreenCapture from 'expo-screen-capture';
import { useEffect, useEffectEvent, useState, useSyncExternalStore } from 'react';
import { AppState, Modal, Platform, StyleSheet, View } from 'react-native';

import { subscribeToSession } from '@/api/client';
import { useAuth } from '@/auth/auth-context';
import { Button } from '@/components/ui/button';
import { Icon } from '@/components/ui/icon';
import { Text } from '@/components/ui/text';
import { useLanguage } from '@/i18n/language-context';
import type { Translate, TranslationKey } from '@/i18n/translations';
import { useTheme } from '@/theme/theme-context';
import { Spacing } from '@/theme/tokens';

// Optional, off by default, kept on this device like the other preferences.
const KEY = 'pref.appLock';
// Quick trips out of the app (a UPI app, the share sheet) don't lock it again.
const RELOCK_AFTER_MS = 60_000;

type Moment = { wall: number; mono: number };

let enabled = false;
let locked = false;
let leftAt: Moment | null = null;
// Why the last unlock attempt failed, shown on the lock screen until the next attempt.
let unlockProblem: TranslationKey | null = null;
// A device-PIN screen takes the app to the background; that trip must not count as time away...
let authenticating = false;
// ...unless the prompt then fails or is cancelled (the user pressed Home with it open): kept here until it ends.
let leftDuringAuth: Moment | null = null;
const listeners = new Set<() => void>();

function emit() {
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

// Read before the first screen renders, so a cold start opens locked. Unreadable storage leaves it off,
// like the other preferences, rather than lock out someone who never turned it on.
export async function loadAppLock() {
  try {
    enabled = (await AsyncStorage.getItem(KEY)) === '1';
  } catch {
    enabled = false;
  }
  locked = enabled;
}

const now = (): Moment => ({ wall: Date.now(), mono: performance.now() });

// The wall clock also counts time the phone slept (the monotonic clock pauses in deep sleep), and a negative
// gap means someone set the clock back, which must lock rather than keep the app open.
function awayTooLong(since: Moment) {
  const wall = Date.now() - since.wall;
  return wall < 0 || wall > RELOCK_AFTER_MS || performance.now() - since.mono > RELOCK_AFTER_MS;
}

AppState.addEventListener('change', (state) => {
  if (!enabled) return;
  if (state === 'background') {
    if (authenticating) leftDuringAuth = now();
    else leftAt = now();
  } else if (state === 'active' && !authenticating) {
    if (leftAt !== null && awayTooLong(leftAt)) {
      locked = true;
      unlockProblem = null;
      emit();
    }
    leftAt = null;
  }
});

// Signing in doesn't unlock: Google sign-in offers the phone's own accounts without a password, so "Log out,
// then sign back in" must not get past the lock. Signed out, the gate hides anyway (there's nothing to show).
subscribeToSession(() => {
  unlockProblem = null;
  emit();
});

type AuthOutcome = 'ok' | 'cancelled' | 'noDeviceLock' | { problem: TranslationKey };

async function prompt(t: Translate, promptKey: TranslationKey): Promise<AuthOutcome> {
  try {
    // NONE means no biometrics and no PIN, pattern or password: there's nothing to unlock with.
    if ((await LocalAuthentication.getEnrolledLevelAsync()) === LocalAuthentication.SecurityLevel.NONE) return 'noDeviceLock';
    // Device-credential fallback stays on, so a phone with only a PIN (or a failing sensor) can still unlock.
    const result = await LocalAuthentication.authenticateAsync({ promptMessage: t(promptKey), cancelLabel: t('common.cancel') });
    if (result.success) return 'ok';
    if (result.error === 'user_cancel' || result.error === 'system_cancel' || result.error === 'app_cancel') return 'cancelled';
    if (result.error === 'not_enrolled' || result.error === 'passcode_not_set') return 'noDeviceLock';
    return { problem: result.error === 'lockout' ? 'mobile.lock.lockout' : 'mobile.lock.failed' };
  } catch {
    return { problem: 'mobile.lock.failed' };
  }
}

async function authenticate(t: Translate, promptKey: TranslationKey): Promise<AuthOutcome> {
  if (authenticating) return 'cancelled';
  authenticating = true;
  leftDuringAuth = null;
  const outcome = await prompt(t, promptKey);
  authenticating = false;
  // Success covers the trip (it was the device-PIN screen); otherwise the time away still counts on return.
  leftAt = outcome === 'ok' ? null : (leftDuringAuth ?? leftAt);
  leftDuringAuth = null;
  return outcome;
}

function persist(next: boolean) {
  enabled = next;
  locked = false;
  leftAt = null;
  emit();
  AsyncStorage.setItem(KEY, next ? '1' : '0').catch(() => {});
}

// For an action that can't be undone (deleting the account): while the lock is on, the phone's owner confirms it
// first. With the phone's own lock removed there's nothing to check, as when turning the lock off.
export async function confirmOwnerIfLocked(
  t: Translate,
  promptKey: TranslationKey,
): Promise<'ok' | 'cancelled' | { problem: TranslationKey }> {
  if (!enabled) return 'ok';
  const outcome = await authenticate(t, promptKey);
  return outcome === 'noDeviceLock' ? 'ok' : outcome;
}

// The Me tab's switch. Turning it on or off both ask first, so the phone's owner is the one choosing.
export function useAppLockSetting() {
  const { t } = useLanguage();
  const on = useSyncExternalStore(subscribe, () => enabled);
  const [problem, setProblem] = useState<TranslationKey | null>(null);
  const [busy, setBusy] = useState(false);

  const change = async (next: boolean) => {
    if (busy || next === enabled) return;
    setBusy(true);
    setProblem(null);
    const outcome = await authenticate(t, next ? 'mobile.lock.turnOnPrompt' : 'mobile.lock.turnOffPrompt');
    setBusy(false);
    if (outcome === 'ok') persist(next);
    // With the phone's own lock gone, there's nothing left to check: turning it off is allowed.
    else if (outcome === 'noDeviceLock') {
      if (next) setProblem('mobile.lock.noDeviceLock');
      else persist(false);
    } else if (outcome !== 'cancelled') setProblem(outcome.problem);
  };

  return { on, busy, problem: problem ? t(problem) : null, change };
}

// Covers every screen, modals included (a Modal is its own window on Android), while the app is locked.
// While the lock is on and someone may be signed in, the app's content stays out of Recents. Android does
// that with FLAG_SECURE, which also blocks screenshots (accepted: only app-lock users, who chose privacy);
// iOS blurs the app-switcher snapshot and still allows screenshots. Signed out, the login screen has
// nothing to hide. Calls run one at a time, and a failed one leaves the lock itself working.
const CAPTURE_KEY = 'app-lock';
let wantPrivacy = false;
let appliedPrivacy = false;
let privacyQueue = Promise.resolve();

function setScreenPrivacy(on: boolean) {
  wantPrivacy = on;
  privacyQueue = privacyQueue.then(async () => {
    const next = wantPrivacy;
    if (next === appliedPrivacy) return;
    try {
      if (Platform.OS === 'ios') {
        await (next ? ScreenCapture.enableAppSwitcherProtectionAsync(1) : ScreenCapture.disableAppSwitcherProtectionAsync());
      } else {
        await (next ? ScreenCapture.preventScreenCaptureAsync(CAPTURE_KEY) : ScreenCapture.allowScreenCaptureAsync(CAPTURE_KEY));
      }
      appliedPrivacy = next;
    } catch {
      // No activity yet, or the native call failed: the lock still works, and the next change tries again.
    }
  });
}

export function AppLockGate() {
  const { status, signOut } = useAuth();
  const isLocked = useSyncExternalStore(subscribe, () => enabled && locked);
  const on = useSyncExternalStore(subscribe, () => enabled);
  const visible = status === 'signedIn' && isLocked;

  // 'loading' counts as signed in: stored tokens are being read, and the lock may be about to show.
  useEffect(() => {
    setScreenPrivacy(on && status !== 'signedOut');
  }, [on, status]);

  return (
    <Modal visible={visible} animationType="none" statusBarTranslucent navigationBarTranslucent onRequestClose={() => {}}>
      {visible ? <LockScreen onSignOut={signOut} /> : null}
    </Modal>
  );
}

async function unlock(t: Translate) {
  const outcome = await authenticate(t, 'mobile.lock.prompt');
  unlockProblem = typeof outcome === 'object' ? outcome.problem : null;
  if (outcome === 'ok') locked = false;
  // The phone's screen lock was removed: whoever holds it can open everything else, so the lock turns off.
  if (outcome === 'noDeviceLock') persist(false);
  else emit();
}

function LockScreen({ onSignOut }: { onSignOut: () => Promise<void> }) {
  const { t } = useLanguage();
  const { colors } = useTheme();
  const problem = useSyncExternalStore(subscribe, () => unlockProblem);

  const ask = useEffectEvent(() => void unlock(t));

  // Ask when the lock appears and after each real trip away, only with the app in front (a prompt from the
  // background fails). The device-PIN screen's own trip doesn't count, or cancelling it would ask again forever.
  useEffect(() => {
    let away = AppState.currentState !== 'active';
    if (!away) ask();
    const subscription = AppState.addEventListener('change', (state) => {
      if (state !== 'active') {
        if (!authenticating) away = true;
      } else if (away) {
        away = false;
        ask();
      }
    });
    return () => subscription.remove();
  }, []);

  return (
    <View testID="app-lock" style={[styles.screen, { backgroundColor: colors.background }]}>
      <Icon sf="lock.fill" md="lock" size={48} color={colors.primaryText} />
      <Text variant="heading">{t('mobile.lock.lockedTitle')}</Text>
      <Text tone="secondary" style={styles.center}>
        {t('mobile.lock.lockedHint')}
      </Text>
      {problem ? (
        <Text tone="danger" style={styles.center} testID="app-lock-problem">
          {t(problem)}
        </Text>
      ) : null}
      <View style={styles.actions}>
        <Button testID="app-lock-unlock" title={t('mobile.lock.unlock')} onPress={() => void unlock(t)} />
        <Button testID="app-lock-sign-out" title={t('profile.logout')} variant="ghost" onPress={() => void onSignOut()} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: Spacing.three, padding: Spacing.five },
  center: { textAlign: 'center' },
  actions: { alignSelf: 'stretch', gap: Spacing.two },
});
