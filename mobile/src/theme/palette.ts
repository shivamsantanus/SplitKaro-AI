// Light/dark and the accent are independent choices. Phase 12 look: "B + Ledger" (docs/native-app/PHASES.md).
export type ColorScheme = 'light' | 'dark';
export type ThemeMode = 'system' | ColorScheme;
export type Accent = 'emerald' | 'ocean' | 'violet' | 'sunset' | 'rose' | 'teal';

export const THEME_MODES: ThemeMode[] = ['system', 'light', 'dark'];

type Ramp = Record<50 | 100 | 200 | 300 | 400 | 500 | 600 | 700 | 800 | 900 | 950, string>;

// `primary` is the web's --primary for that accent (the swatch in the picker). `fill` is what buttons,
// switches and the add button are painted with: white text on it passes 4.5:1, which `primary` doesn't
// for sunset and teal.
export const ACCENTS: Record<Accent, { primary: string; fill: string; ramp: Ramp }> = {
  emerald: {
    primary: '#16a34a',
    fill: '#15803d',
    ramp: { 50: '#f0fdf4', 100: '#dcfce7', 200: '#bbf7d0', 300: '#86efac', 400: '#4ade80', 500: '#16a34a', 600: '#15803d', 700: '#166534', 800: '#14532d', 900: '#14532d', 950: '#052e16' },
  },
  ocean: {
    primary: '#2563eb',
    fill: '#1d4ed8',
    ramp: { 50: '#eff6ff', 100: '#dbeafe', 200: '#bfdbfe', 300: '#93c5fd', 400: '#60a5fa', 500: '#3b82f6', 600: '#2563eb', 700: '#1d4ed8', 800: '#1e40af', 900: '#1e3a8a', 950: '#172554' },
  },
  violet: {
    primary: '#7c3aed',
    fill: '#6d28d9',
    ramp: { 50: '#f5f3ff', 100: '#ede9fe', 200: '#ddd6fe', 300: '#c4b5fd', 400: '#a78bfa', 500: '#8b5cf6', 600: '#7c3aed', 700: '#6d28d9', 800: '#5b21b6', 900: '#4c1d95', 950: '#2e1065' },
  },
  sunset: {
    primary: '#ea580c',
    fill: '#c2410c',
    ramp: { 50: '#fff7ed', 100: '#ffedd5', 200: '#fed7aa', 300: '#fdba74', 400: '#fb923c', 500: '#f97316', 600: '#ea580c', 700: '#c2410c', 800: '#9a3412', 900: '#7c2d12', 950: '#431407' },
  },
  rose: {
    primary: '#e11d48',
    fill: '#be123c',
    ramp: { 50: '#fff1f2', 100: '#ffe4e6', 200: '#fecdd3', 300: '#fda4af', 400: '#fb7185', 500: '#f43f5e', 600: '#e11d48', 700: '#be123c', 800: '#9f1239', 900: '#881337', 950: '#4c0519' },
  },
  teal: {
    primary: '#0d9488',
    fill: '#0f766e',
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
    background: '#FFFFFF',
    surface: '#FFFFFF',
    surfaceMuted: '#F8F9FB',
    surfaceSunken: '#F2F4F7',
    border: '#EAECF0',
    borderStrong: '#D0D5DD',
    text: '#0B1220',
    textSecondary: '#475467',
    textMuted: '#5B6575',
    placeholder: '#7A8494',
    skeleton: '#EAECF0',
    scrim: 'rgba(11, 18, 32, 0.5)',
  },
  dark: {
    background: '#0B1220',
    surface: '#111A2B',
    surfaceMuted: '#131D30',
    surfaceSunken: '#18233A',
    border: 'rgba(255, 255, 255, 0.09)',
    borderStrong: '#2A3650',
    text: '#F2F4F7',
    textSecondary: '#B4BCC8',
    textMuted: '#98A2B3',
    placeholder: '#6B7A93',
    skeleton: '#1E2A40',
    scrim: 'rgba(0, 0, 0, 0.6)',
  },
} as const;

// The ink header: the deep block at the top of the main screens. Never the accent colour, so a "+₹"
// never sits on red or orange in the Rose or Sunset accents. Money on it uses the light ink tones.
const INK = {
  light: {
    ink: '#0B1220',
    onInk: '#FFFFFF',
    onInkSecondary: '#AAB4C5',
    inkTile: 'rgba(255, 255, 255, 0.08)',
    inkBorder: 'rgba(255, 255, 255, 0.14)',
    inkPositive: '#6EE7B7',
    inkNegative: '#FDA4AF',
  },
  dark: {
    ink: '#17233A',
    onInk: '#FFFFFF',
    onInkSecondary: '#AAB4C5',
    inkTile: 'rgba(255, 255, 255, 0.08)',
    inkBorder: 'rgba(255, 255, 255, 0.14)',
    inkPositive: '#6EE7B7',
    inkNegative: '#FDA4AF',
  },
} as const;

// Semantic colours never follow the accent (memory: theme-semantic-green-invariant). Q24 was
// decided as "fix in app": anything owed to you is `positive` (emerald) and anything you owe is
// `negative` (rose), everywhere, unlike the web's accent-coloured "You are owed" and orange badges.
const SEMANTIC = {
  light: {
    positive: '#067647',
    positiveStrong: '#10b981',
    positiveSoft: '#ECFDF3',
    negative: '#C01048',
    negativeStrong: '#f43f5e',
    negativeSoft: '#FFF1F3',
    warning: '#b45309',
    warningStrong: '#f59e0b',
    warningSoft: '#fffbeb',
    neutral: '#475467',
    neutralSoft: '#F2F4F7',
    danger: '#D92D20',
    dangerFill: '#D92D20',
    onDanger: '#ffffff',
  },
  dark: {
    positive: '#6EE7B7',
    positiveStrong: '#10b981',
    positiveSoft: 'rgba(110, 231, 183, 0.12)',
    negative: '#FDA4AF',
    negativeStrong: '#f43f5e',
    negativeSoft: 'rgba(253, 164, 175, 0.12)',
    warning: '#fbbf24',
    warningStrong: '#f59e0b',
    warningSoft: '#281d0f',
    neutral: '#98A2B3',
    neutralSoft: '#18233A',
    danger: '#F97066',
    // White text needs the darker red; the lighter one is for text on the dark background.
    dangerFill: '#D92D20',
    onDanger: '#ffffff',
  },
} as const;

export type ThemeColors = {
  [K in
    | keyof (typeof SURFACES)['light']
    | keyof (typeof SEMANTIC)['light']
    | keyof (typeof INK)['light']]: string;
} & {
  primary: string;
  primaryText: string;
  primarySoft: string;
  onPrimary: string;
};

export function buildColors(scheme: ColorScheme, accent: Accent): ThemeColors {
  const { fill, ramp } = ACCENTS[accent];
  return {
    ...SURFACES[scheme],
    ...SEMANTIC[scheme],
    ...INK[scheme],
    primary: fill,
    // Accent-coloured text needs more contrast than a filled button: darker in light, lighter in dark.
    primaryText: scheme === 'light' ? ramp[700] : ramp[400],
    // 8-digit hex: the accent at 24% over the dark surface.
    primarySoft: scheme === 'light' ? ramp[50] : `${fill}3D`,
    onPrimary: '#ffffff',
  };
}
