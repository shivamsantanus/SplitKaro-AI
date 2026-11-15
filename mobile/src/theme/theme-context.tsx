import { createContext, use, useEffect, useState, type ReactNode } from 'react';
import { Appearance, useColorScheme } from 'react-native';

import { savePreference } from '@/preferences/preferences';
import { buildColors, type Accent, type ColorScheme, type ThemeColors, type ThemeMode } from '@/theme/palette';
import { DISPLAY_FONT_FAMILY, FONT_FAMILY } from '@/theme/tokens';

type ThemeContextValue = {
  colors: ThemeColors;
  // Spread into text styles; empty when the fonts failed to load, so text keeps the system font
  // rather than naming a family the platform doesn't have. displayFont is for numbers and titles.
  font: { fontFamily?: string };
  displayFont: { fontFamily?: string };
  scheme: ColorScheme;
  mode: ThemeMode;
  setMode: (mode: ThemeMode) => void;
  accent: Accent;
  setAccent: (accent: Accent) => void;
};

const ThemeContext = createContext<ThemeContextValue | null>(null);

function applyNativeScheme(mode: ThemeMode) {
  // Native UI (alerts, pickers, sheets, the keyboard) follows this override, and with an
  // override set useColorScheme() reports it, so both stay on the same scheme.
  Appearance.setColorScheme(mode === 'system' ? 'unspecified' : mode);
}

export function AppThemeProvider({
  initialMode,
  initialAccent,
  fontsLoaded,
  children,
}: {
  initialMode: ThemeMode;
  initialAccent: Accent;
  fontsLoaded: boolean;
  children: ReactNode;
}) {
  const [mode, setModeState] = useState(initialMode);
  const [accent, setAccentState] = useState(initialAccent);
  const systemScheme = useColorScheme();
  const scheme: ColorScheme = mode === 'system' ? (systemScheme === 'dark' ? 'dark' : 'light') : mode;

  useEffect(() => {
    applyNativeScheme(mode);
  }, [mode]);

  const setMode = (next: ThemeMode) => {
    setModeState(next);
    savePreference('themeMode', next);
  };
  const setAccent = (next: Accent) => {
    setAccentState(next);
    savePreference('accent', next);
  };

  return (
    <ThemeContext
      value={{
        colors: buildColors(scheme, accent),
        font: fontsLoaded ? { fontFamily: FONT_FAMILY } : {},
        displayFont: fontsLoaded ? { fontFamily: DISPLAY_FONT_FAMILY } : {},
        scheme,
        mode,
        setMode,
        accent,
        setAccent,
      }}>
      {children}
    </ThemeContext>
  );
}

export function useTheme() {
  const value = use(ThemeContext);
  if (!value) throw new Error('useTheme must be used inside AppThemeProvider');
  return value;
}
