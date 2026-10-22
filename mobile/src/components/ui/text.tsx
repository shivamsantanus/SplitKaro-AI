import { Text as RNText, type TextProps as RNTextProps } from 'react-native';

import { useTheme } from '@/theme/theme-context';
import type { ThemeColors } from '@/theme/palette';
import { Typography, type TypographyVariant } from '@/theme/tokens';

export type TextTone =
  | 'default'
  | 'secondary'
  | 'muted'
  | 'primary'
  | 'positive'
  | 'negative'
  | 'warning'
  | 'danger'
  | 'onPrimary';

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
};

export type TextProps = RNTextProps & {
  variant?: TypographyVariant;
  tone?: TextTone;
  align?: 'left' | 'center' | 'right';
};

export function Text({ variant = 'body', tone = 'default', align, style, ...rest }: TextProps) {
  const { colors, font } = useTheme();
  return (
    <RNText
      {...rest}
      style={[
        Typography[variant],
        { color: colors[TONE_COLOR[tone]], textAlign: align },
        font,
        style,
      ]}
    />
  );
}
