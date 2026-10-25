import AsyncStorage from '@react-native-async-storage/async-storage';
import Constants from 'expo-constants';
import * as Notifications from 'expo-notifications';
import { AndroidImportance } from 'expo-notifications';
import { router, type Href } from 'expo-router';
import { useEffect, useState } from 'react';
import { AppState, Linking, Platform } from 'react-native';

import { apiRequest, subscribeToSession } from '@/api/client';
import { useLanguage } from '@/i18n/language-context';
import type { Language } from '@/i18n/translations';

// Must match ANDROID_CHANNEL_ID in expense-ai/src/lib/push-service.ts.
const CHANNEL_ID = 'activity';
const ASKED_KEY = 'push.permissionAsked';
const FIRST_SYNC_DELAY_MS = 1500;
// Taps may only open these: a group (or the individual-payments view) and the groups list.
const TAPPABLE_PATH = /^\/group\/[A-Za-z0-9-]{1,64}$|^\/groups$/;

Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldShowBanner: true,
    shouldShowList: true,
    // The open screen already updates live; a sound on top of that is noise.
    shouldPlaySound: false,
    shouldSetBadge: false,
  }),
});

export type PushPermission = 'granted' | 'undetermined' | 'denied' | 'blocked';

// The server keeps one token per signed-in session, so a repeat with the same token and language is skipped,
// but only for a day: the server may have pruned the row after a transient DeviceNotRegistered.
const REREGISTER_AFTER_MS = 24 * 3_600_000;
let registered: { key: string; at: number } | null = null;
// One registration at a time, so two quick language changes can't reach the server out of order.
let registrationQueue: Promise<void> = Promise.resolve();
// The listener below also fires each time the token is merely read, so only a different value counts as a change.
let lastDeviceToken: string | null = null;
subscribeToSession(() => {
  registered = null;
  // A tap made while signed out (or as the previous user) must not be replayed after this sign-in.
  Notifications.clearLastNotificationResponse();
});

async function askedBefore() {
  try {
    return (await AsyncStorage.getItem(ASKED_KEY)) === '1';
  } catch {
    // Unreadable storage: don't risk asking at every launch.
    return true;
  }
}

async function markAsked() {
  await AsyncStorage.setItem(ASKED_KEY, '1').catch(() => {});
}

async function readPermission(): Promise<PushPermission> {
  const current = await Notifications.getPermissionsAsync();
  if (current.granted) return 'granted';
  if (current.status === 'undetermined') return 'undetermined';
  return current.canAskAgain ? 'denied' : 'blocked';
}

async function ensureChannel(name: string) {
  // Android 13+ shows the permission prompt only once a channel exists.
  if (Platform.OS !== 'android') return;
  await Notifications.setNotificationChannelAsync(CHANNEL_ID, { name, importance: AndroidImportance.HIGH });
}

function registerDevice(language: Language) {
  const run = registrationQueue.then(async () => {
    const projectId = Constants.expoConfig?.extra?.eas?.projectId as string | undefined;
    const { data: token } = await Notifications.getExpoPushTokenAsync({ projectId });
    const key = `${token}|${language}`;
    if (registered?.key === key && Date.now() - registered.at < REREGISTER_AFTER_MS) return;
    await apiRequest('/api/mobile/push-token', {
      method: 'PUT',
      body: { token, platform: Platform.OS === 'ios' ? 'ios' : 'android', locale: language },
    });
    registered = { key, at: Date.now() };
  });
  registrationQueue = run.catch(() => {});
  return run;
}

// Mounted once for signed-in users: asks on first sign-in, then keeps this install's token and
// language registered. Failures (offline, no Play services, iOS without APNs) retry on the next foreground.
export function usePushRegistration() {
  const { t, language } = useLanguage();
  const channelName = t('mobile.notifications.channelName');

  useEffect(() => {
    let cancelled = false;
    const sync = async () => {
      try {
        await ensureChannel(channelName);
        let permission = await readPermission();
        // Android 13+ reports a permission it never asked for as "denied, can ask again", not "undetermined",
        // so the one automatic ask per install is remembered here; after that only the Me tab asks.
        // Only while the app is in front: a request made during start-up (the dev launcher restarts the
        // activity) never shows its dialog, and would still use up the one automatic ask.
        const canPrompt = AppState.currentState === 'active';
        if (canPrompt && (permission === 'undetermined' || (permission === 'denied' && !(await askedBefore())))) {
          await markAsked();
          await Notifications.requestPermissionsAsync();
          permission = await readPermission();
        }
        if (!cancelled && permission === 'granted') await registerDevice(language);
      } catch {
        // Not fatal: the app works without pushes, and the next foreground tries again.
      }
    };
    // A moment after the signed-in screens mount, so the activity has settled before any permission dialog.
    const first = setTimeout(() => void sync(), FIRST_SYNC_DELAY_MS);
    const appState = AppState.addEventListener('change', (state) => {
      if (state === 'active') void sync();
    });
    const tokenChange = Notifications.addPushTokenListener(({ data }) => {
      const next = typeof data === 'string' ? data : JSON.stringify(data);
      if (next === lastDeviceToken) return;
      const changed = lastDeviceToken !== null;
      lastDeviceToken = next;
      // The first value is the one the sync above is already registering; a later one means FCM rotated it.
      if (changed) void sync();
    });
    return () => {
      cancelled = true;
      clearTimeout(first);
      appState.remove();
      tokenChange.remove();
    };
  }, [channelName, language]);
}

// Opens what a tapped notification points at, including the tap that cold-started the app.
export function useNotificationTaps() {
  const response = Notifications.useLastNotificationResponse();

  useEffect(() => {
    if (!response || response.actionIdentifier !== Notifications.DEFAULT_ACTION_IDENTIFIER) return;
    const path: unknown = response.notification.request.content.data?.path;
    // Cleared first, so a remount of this layout can't replay the same tap.
    Notifications.clearLastNotificationResponse();
    if (typeof path === 'string' && TAPPABLE_PATH.test(path)) router.push(path as Href);
  }, [response]);
}

// The Me tab's switch: asks when Android still may, otherwise sends the user to the system settings.
export function usePushPermission() {
  const { language } = useLanguage();
  const [permission, setPermission] = useState<PushPermission | null>(null);

  useEffect(() => {
    // Re-read on every foreground: the user may have changed it in the system settings.
    const refresh = () => readPermission().then(setPermission, () => setPermission(null));
    void refresh();
    const appState = AppState.addEventListener('change', (state) => {
      if (state === 'active') void refresh();
    });
    return () => appState.remove();
  }, []);

  const enable = async () => {
    if (permission === 'blocked') {
      await Linking.openSettings();
      return;
    }
    await Notifications.requestPermissionsAsync();
    const next = await readPermission();
    setPermission(next);
    if (next === 'granted') {
      try {
        await registerDevice(language);
      } catch {
        // Retried on the next foreground by usePushRegistration.
      }
    }
  };

  return { permission, enable };
}
