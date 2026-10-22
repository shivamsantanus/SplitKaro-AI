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

// Web: radius base 12 px, cards about 32 px, sheets about 40 px at the top.
export const Radius = {
  sm: 8,
  md: 12,
  lg: 16,
  xl: 24,
  card: 28,
  sheet: 40,
  pill: 999,
} as const;

// Loaded in the root layout; Hindi and Odia glyphs fall back to the system fonts.
export const FONT_FAMILY = 'Inter';

type Variant = Pick<TextStyle, 'fontSize' | 'lineHeight' | 'fontWeight' | 'letterSpacing' | 'textTransform'>;

// Web: numbers are font-black; labels are tiny upper-case with wide tracking.
export const Typography = {
  display: { fontSize: 32, lineHeight: 40, fontWeight: '900' },
  title: { fontSize: 24, lineHeight: 32, fontWeight: '800' },
  heading: { fontSize: 18, lineHeight: 26, fontWeight: '700' },
  body: { fontSize: 16, lineHeight: 24, fontWeight: '400' },
  bodyStrong: { fontSize: 16, lineHeight: 24, fontWeight: '600' },
  caption: { fontSize: 13, lineHeight: 18, fontWeight: '500' },
  label: { fontSize: 10, lineHeight: 14, fontWeight: '800', letterSpacing: 1.2, textTransform: 'uppercase' },
  amount: { fontSize: 20, lineHeight: 28, fontWeight: '900' },
} as const satisfies Record<string, Variant>;

export type TypographyVariant = keyof typeof Typography;
