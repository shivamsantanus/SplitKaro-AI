import { QueryClientProvider } from '@tanstack/react-query';
import { useFonts } from 'expo-font';
import { DarkTheme, DefaultTheme, Stack, ThemeProvider } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { StatusBar } from 'expo-status-bar';
import { useEffect, useState, type ReactNode } from 'react';

import { AuthProvider, useAuth } from '@/auth/auth-context';
import { LanguageProvider } from '@/i18n/language-context';
import { loadPreferences, type Preferences } from '@/preferences/preferences';
import { queryClient } from '@/query/query-client';
import { AppLockGate, loadAppLock } from '@/security/app-lock';
import { INTER_FAMILY } from '@/theme/fonts';
import { AppThemeProvider, useTheme } from '@/theme/theme-context';

// Keep the native splash up until stored tokens, preferences and fonts are read, so a
// signed-in user never sees the login screen, the wrong language or the wrong theme flash.
SplashScreen.preventAutoHideAsync();

export default function RootLayout() {
  return (
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        <AppShell />
      </AuthProvider>
    </QueryClientProvider>
  );
}

function AppShell() {
  const [preferences, setPreferences] = useState<Preferences | null>(null);
  const [interLoaded, fontError] = useFonts(INTER_FAMILY);

  useEffect(() => {
    Promise.all([loadPreferences(), loadAppLock()]).then(([loaded]) => setPreferences(loaded));
  }, []);

  // A font that fails to load falls back to the system font rather than holding the splash.
  if (!preferences || (!interLoaded && !fontError)) return null;

  return (
    <LanguageProvider initialLanguage={preferences.language}>
      <AppThemeProvider initialMode={preferences.themeMode} initialAccent={preferences.accent} interLoaded={interLoaded}>
        <NavigationTheme>
          <SplashScreenController />
          <RootNavigator />
          <AppLockGate />
        </NavigationTheme>
      </AppThemeProvider>
    </LanguageProvider>
  );
}

function NavigationTheme({ children }: { children: ReactNode }) {
  const { colors, scheme } = useTheme();
  const base = scheme === 'dark' ? DarkTheme : DefaultTheme;
  const theme = {
    ...base,
    colors: {
      ...base.colors,
      primary: colors.primary,
      background: colors.background,
      card: colors.surface,
      text: colors.text,
      border: colors.borderStrong,
    },
  };

  return (
    <ThemeProvider value={theme}>
      {children}
      <StatusBar style={scheme === 'dark' ? 'light' : 'dark'} />
    </ThemeProvider>
  );
}

function SplashScreenController() {
  const { status } = useAuth();

  useEffect(() => {
    if (status !== 'loading') SplashScreen.hide();
  }, [status]);

  return null;
}

function RootNavigator() {
  const { status } = useAuth();
  // Nothing renders under the splash while loading, so a deep link isn't bounced
  // to /login before we know the user is signed in.
  if (status === 'loading') return null;
  const signedIn = status === 'signedIn';

  return (
    <Stack screenOptions={{ headerShown: false }}>
      <Stack.Protected guard={signedIn} redirectTo="/login">
        <Stack.Screen name="(app)" />
      </Stack.Protected>
      <Stack.Protected guard={!signedIn} redirectTo="/">
        <Stack.Screen name="(auth)" />
      </Stack.Protected>
    </Stack>
  );
}
