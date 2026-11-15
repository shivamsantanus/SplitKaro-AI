import type { TextStyle } from 'react-native';

export const Spacing = {
  half: 2,
  one: 4,
  two: 8,
  three: 16,
  four: 24,
  five: 32,
  six: 48,
} as const;

// Side padding of screens and of the sheet over the ink header; ledger payment bands bleed to it.
export const Gutter = 20;

export const Radius = {
  sm: 8,
  md: 12,
  lg: 16,
  xl: 20,
  card: 20,
  // The sheet that slides up over the ink header.
  sheet: 28,
  pill: 999,
} as const;

// Loaded in the root layout; Hindi and Odia glyphs fall back to the system fonts in both.
export const FONT_FAMILY = 'Inter';
export const DISPLAY_FONT_FAMILY = 'SpaceGrotesk';

type Variant = Pick<TextStyle, 'fontSize' | 'lineHeight' | 'fontWeight' | 'letterSpacing' | 'textTransform'>;

// Numbers and titles use the display face (Space Grotesk); running text uses Inter.
export const Typography = {
  hero: { fontSize: 46, lineHeight: 54, fontWeight: '700', letterSpacing: -0.5 },
  display: { fontSize: 32, lineHeight: 40, fontWeight: '700', letterSpacing: -0.3 },
  title: { fontSize: 24, lineHeight: 30, fontWeight: '700' },
  heading: { fontSize: 19, lineHeight: 26, fontWeight: '700' },
  body: { fontSize: 16, lineHeight: 24, fontWeight: '400' },
  bodyStrong: { fontSize: 16, lineHeight: 24, fontWeight: '600' },
  caption: { fontSize: 13, lineHeight: 18, fontWeight: '500' },
  label: { fontSize: 12, lineHeight: 16, fontWeight: '700', letterSpacing: 1, textTransform: 'uppercase' },
  amount: { fontSize: 20, lineHeight: 28, fontWeight: '700' },
} as const satisfies Record<string, Variant>;

export type TypographyVariant = keyof typeof Typography;

export const DISPLAY_VARIANTS: ReadonlySet<TypographyVariant> = new Set(['hero', 'display', 'title', 'heading', 'amount']);
