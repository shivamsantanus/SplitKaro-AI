import { QueryClientProvider } from '@tanstack/react-query';
import { useFonts } from 'expo-font';
import {
  DarkTheme,
  DefaultTheme,
  ErrorBoundary as ExpoRouterErrorBoundary,
  Stack,
  ThemeProvider,
  type ErrorBoundaryProps,
} from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { useEffect, useState, type ReactNode } from 'react';

import { AuthProvider, useAuth } from '@/auth/auth-context';
import { LanguageProvider } from '@/i18n/language-context';
import { initCrashReporting, wrapErrorBoundary, wrapRoot } from '@/monitoring/crash-reporting';
import { loadPreferences, type Preferences } from '@/preferences/preferences';
import { queryClient } from '@/query/query-client';
import { AppLockGate, loadAppLock } from '@/security/app-lock';
import { APP_FONTS } from '@/theme/fonts';
import { setInkOnTop, setStatusBarScheme } from '@/theme/status-bar';
import { AppThemeProvider, useTheme } from '@/theme/theme-context';

// Before anything renders, so start-up errors are reported too. Does nothing without a DSN.
initCrashReporting();

// Keep the native splash up until stored tokens, preferences and fonts are read, so a
// signed-in user never sees the login screen, the wrong language or the wrong theme flash.
SplashScreen.preventAutoHideAsync();

// Expo Router shows this (with Retry) when a screen throws while rendering; the wrapper reports the
// error, which React would otherwise swallow. A throw before start-up finishes would leave the error
// screen under the native splash for good, so it hides the splash first.
function RootErrorBoundary(props: ErrorBoundaryProps) {
  useEffect(() => {
    SplashScreen.hide();
  }, []);
  return <ExpoRouterErrorBoundary {...props} />;
}

export const ErrorBoundary = wrapErrorBoundary(RootErrorBoundary);

export default wrapRoot(RootLayout);

function RootLayout() {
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
  const [fontsLoaded, fontError] = useFonts(APP_FONTS);

  useEffect(() => {
    Promise.all([loadPreferences(), loadAppLock()]).then(([loaded]) => setPreferences(loaded));
  }, []);

  // A font that fails to load falls back to the system font rather than holding the splash.
  if (!preferences || (!fontsLoaded && !fontError)) return null;

  return (
    <LanguageProvider initialLanguage={preferences.language}>
      <AppThemeProvider initialMode={preferences.themeMode} initialAccent={preferences.accent} fontsLoaded={fontsLoaded}>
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

  useEffect(() => {
    setStatusBarScheme(scheme);
  }, [scheme]);

  return <ThemeProvider value={theme}>{children}</ThemeProvider>;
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
    <Stack
      screenOptions={{ headerShown: false }}
      // The sign-in screen starts with ink; the (app) stack reports its own routes.
      screenListeners={({ route }) => ({ focus: () => (route.name === '(auth)' ? setInkOnTop(true) : undefined) })}>
      <Stack.Protected guard={signedIn} redirectTo="/login">
        <Stack.Screen name="(app)" />
      </Stack.Protected>
      <Stack.Protected guard={!signedIn} redirectTo="/">
        <Stack.Screen name="(auth)" />
      </Stack.Protected>
    </Stack>
  );
}
