// Colours from the web's globals.css. Light/dark and the accent are independent choices.
export type ColorScheme = 'light' | 'dark';
export type ThemeMode = 'system' | ColorScheme;
export type Accent = 'emerald' | 'ocean' | 'violet' | 'sunset' | 'rose' | 'teal';

export const THEME_MODES: ThemeMode[] = ['system', 'light', 'dark'];

type Ramp = Record<50 | 100 | 200 | 300 | 400 | 500 | 600 | 700 | 800 | 900 | 950, string>;

// `primary` is the web's --primary for that accent (the swatch in the picker).
export const ACCENTS: Record<Accent, { primary: string; ramp: Ramp }> = {
  emerald: {
    primary: '#16a34a',
    ramp: { 50: '#f0fdf4', 100: '#dcfce7', 200: '#bbf7d0', 300: '#86efac', 400: '#4ade80', 500: '#16a34a', 600: '#15803d', 700: '#166534', 800: '#14532d', 900: '#14532d', 950: '#052e16' },
  },
  ocean: {
    primary: '#2563eb',
    ramp: { 50: '#eff6ff', 100: '#dbeafe', 200: '#bfdbfe', 300: '#93c5fd', 400: '#60a5fa', 500: '#3b82f6', 600: '#2563eb', 700: '#1d4ed8', 800: '#1e40af', 900: '#1e3a8a', 950: '#172554' },
  },
  violet: {
    primary: '#7c3aed',
    ramp: { 50: '#f5f3ff', 100: '#ede9fe', 200: '#ddd6fe', 300: '#c4b5fd', 400: '#a78bfa', 500: '#8b5cf6', 600: '#7c3aed', 700: '#6d28d9', 800: '#5b21b6', 900: '#4c1d95', 950: '#2e1065' },
  },
  sunset: {
    primary: '#ea580c',
    ramp: { 50: '#fff7ed', 100: '#ffedd5', 200: '#fed7aa', 300: '#fdba74', 400: '#fb923c', 500: '#f97316', 600: '#ea580c', 700: '#c2410c', 800: '#9a3412', 900: '#7c2d12', 950: '#431407' },
  },
  rose: {
    primary: '#e11d48',
    ramp: { 50: '#fff1f2', 100: '#ffe4e6', 200: '#fecdd3', 300: '#fda4af', 400: '#fb7185', 500: '#f43f5e', 600: '#e11d48', 700: '#be123c', 800: '#9f1239', 900: '#881337', 950: '#4c0519' },
  },
  teal: {
    primary: '#0d9488',
    ramp: { 50: '#f0fdfa', 100: '#ccfbf1', 200: '#99f6e4', 300: '#5eead4', 400: '#2dd4bf', 500: '#14b8a6', 600: '#0d9488', 700: '#0f766e', 800: '#115e59', 900: '#134e4a', 950: '#042f2e' },
  },
};

export const ACCENT_NAMES = Object.keys(ACCENTS) as Accent[];

// The app icon, splash, status bar background and offline screen stay brand green in every accent.
export const BRAND_GREEN = '#16a34a';

export function isAccent(value: unknown): value is Accent {
  return typeof value === 'string' && value in ACCENTS;
}

export function isThemeMode(value: unknown): value is ThemeMode {
  return typeof value === 'string' && (THEME_MODES as string[]).includes(value);
}

const SURFACES = {
  light: {
    background: '#F8FAFC',
    surface: '#ffffff',
    surfaceMuted: '#f8fafc',
    surfaceSunken: '#f1f5f9',
    border: 'rgba(0, 0, 0, 0.08)',
    borderStrong: '#e2e8f0',
    text: '#1f2937',
    textSecondary: '#64748b',
    textMuted: '#94a3b8',
    placeholder: '#94a3b8',
    skeleton: '#e2e8f0',
    scrim: 'rgba(15, 23, 42, 0.45)',
  },
  // The web's dark overrides: navy surfaces and its remapped slate text.
  dark: {
    background: '#111827',
    surface: '#1e2d3d',
    surfaceMuted: '#162333',
    surfaceSunken: '#1a2a3a',
    border: 'rgba(255, 255, 255, 0.08)',
    borderStrong: '#243447',
    text: '#f0f4f8',
    textSecondary: '#8fa3be',
    textMuted: '#7a94b0',
    placeholder: '#4a6580',
    skeleton: '#243447',
    scrim: 'rgba(0, 0, 0, 0.6)',
  },
} as const;

// Semantic colours never follow the accent (memory: theme-semantic-green-invariant). Q24 was
// decided as "fix in app": anything owed to you is `positive` (emerald) and anything you owe is
// `negative` (rose), everywhere, unlike the web's accent-coloured "You are owed" and orange badges.
const SEMANTIC = {
  light: {
    positive: '#059669',
    positiveStrong: '#10b981',
    positiveSoft: '#ecfdf5',
    negative: '#e11d48',
    negativeStrong: '#f43f5e',
    negativeSoft: '#fff1f2',
    warning: '#b45309',
    warningStrong: '#f59e0b',
    warningSoft: '#fffbeb',
    neutral: '#64748b',
    neutralSoft: '#f1f5f9',
    danger: '#ef4444',
    onDanger: '#ffffff',
  },
  dark: {
    positive: '#34d399',
    positiveStrong: '#10b981',
    positiveSoft: '#0f2a1e',
    negative: '#fb7185',
    negativeStrong: '#f43f5e',
    negativeSoft: '#2d1520',
    warning: '#fbbf24',
    warningStrong: '#f59e0b',
    warningSoft: '#281d0f',
    neutral: '#7a94b0',
    neutralSoft: '#1a2a3a',
    danger: '#ef4444',
    onDanger: '#ffffff',
  },
} as const;

export type ThemeColors = {
  [K in keyof (typeof SURFACES)['light'] | keyof (typeof SEMANTIC)['light']]: string;
} & {
  primary: string;
  primaryText: string;
  primarySoft: string;
  onPrimary: string;
};

export function buildColors(scheme: ColorScheme, accent: Accent): ThemeColors {
  const { primary, ramp } = ACCENTS[accent];
  return {
    ...SURFACES[scheme],
    ...SEMANTIC[scheme],
    primary,
    // Accent-coloured text needs more contrast than a filled button: darker in light, lighter in dark.
    primaryText: scheme === 'light' ? ramp[700] : ramp[400],
    // 8-digit hex: the accent at 15% over the dark surface, as the web's dark tints do.
    primarySoft: scheme === 'light' ? ramp[50] : `${primary}26`,
    onPrimary: '#ffffff',
  };
}
