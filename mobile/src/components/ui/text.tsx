import { Text as RNText, StyleSheet, type TextProps as RNTextProps } from 'react-native';

import { useTheme } from '@/theme/theme-context';
import type { ThemeColors } from '@/theme/palette';
import { DISPLAY_VARIANTS, Typography, type TypographyVariant } from '@/theme/tokens';

export type TextTone =
  | 'default'
  | 'secondary'
  | 'muted'
  | 'primary'
  | 'positive'
  | 'negative'
  | 'warning'
  | 'danger'
  | 'onPrimary'
  | 'onInk'
  | 'onInkSecondary'
  | 'inkPositive'
  | 'inkNegative';

const TONE_COLOR: Record<TextTone, keyof ThemeColors> = {
  default: 'text',
  secondary: 'textSecondary',
  muted: 'textMuted',
  primary: 'primaryText',
  positive: 'positive',
  negative: 'negative',
  warning: 'warning',
  danger: 'danger',
  onPrimary: 'onPrimary',
  onInk: 'onInk',
  onInkSecondary: 'onInkSecondary',
  inkPositive: 'inkPositive',
  inkNegative: 'inkNegative',
};

export type TextProps = RNTextProps & {
  variant?: TypographyVariant;
  tone?: TextTone;
  align?: 'left' | 'center' | 'right';
};

export function Text({ variant = 'body', tone = 'default', align, style, ...rest }: TextProps) {
  const { colors, font, displayFont } = useTheme();
  const display = DISPLAY_VARIANTS.has(variant);
  return (
    <RNText
      {...rest}
      style={[
        Typography[variant],
        { color: colors[TONE_COLOR[tone]], textAlign: align },
        display ? displayFont : font,
        // Amounts line up in columns (ledger rows, totals).
        display && styles.tabular,
        style,
      ]}
    />
  );
}

const styles = StyleSheet.create({
  tabular: { fontVariant: ['tabular-nums'] },
});
