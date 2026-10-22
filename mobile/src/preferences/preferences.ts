import AsyncStorage from '@react-native-async-storage/async-storage';

import { isLanguage, type Language } from '@/i18n/translations';
import { isAccent, isThemeMode, type Accent, type ThemeMode } from '@/theme/palette';

// UI preferences stay on this device (API_CONTRACT §7 #42); tokens live in SecureStore instead.
export type Preferences = {
  language: Language;
  themeMode: ThemeMode;
  accent: Accent;
};

export const DEFAULT_PREFERENCES: Preferences = {
  language: 'en',
  themeMode: 'system',
  accent: 'emerald',
};

const KEYS = {
  language: 'pref.language',
  themeMode: 'pref.themeMode',
  accent: 'pref.accent',
} as const;

// Never throws: unreadable or unknown stored values fall back to the defaults, so a
// corrupt entry can't keep the app on its splash screen.
export async function loadPreferences(): Promise<Preferences> {
  try {
    const entries = new Map(await AsyncStorage.multiGet(Object.values(KEYS)));
    const language = entries.get(KEYS.language);
    const themeMode = entries.get(KEYS.themeMode);
    const accent = entries.get(KEYS.accent);
    return {
      language: isLanguage(language) ? language : DEFAULT_PREFERENCES.language,
      themeMode: isThemeMode(themeMode) ? themeMode : DEFAULT_PREFERENCES.themeMode,
      accent: isAccent(accent) ? accent : DEFAULT_PREFERENCES.accent,
    };
  } catch {
    return DEFAULT_PREFERENCES;
  }
}

// Best effort: the in-memory choice already applies; a failed write only loses it on restart.
export function savePreference<K extends keyof Preferences>(key: K, value: Preferences[K]) {
  AsyncStorage.setItem(KEYS[key], value).catch(() => {});
}
