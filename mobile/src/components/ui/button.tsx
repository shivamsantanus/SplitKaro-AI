import type { ReactNode } from 'react';
import { ActivityIndicator, StyleSheet, View } from 'react-native';

import { PressableScale } from '@/components/ui/pressable-scale';
import { Text, type TextTone } from '@/components/ui/text';
import { useTheme } from '@/theme/theme-context';
import type { ThemeColors } from '@/theme/palette';
import { Radius, Spacing } from '@/theme/tokens';

// `outline` is the accent-bordered secondary action (Pay with a UPI app); `onInk` sits on the ink header.
type Variant = 'primary' | 'secondary' | 'outline' | 'ghost' | 'danger' | 'dangerGhost' | 'onInk';

type Props = {
  title: string;
  onPress: () => void;
  variant?: Variant;
  size?: 'md' | 'sm';
  disabled?: boolean;
  loading?: boolean;
  icon?: ReactNode;
  // For a button that opens and closes a panel, so TalkBack says which.
  expanded?: boolean;
  testID?: string;
};

const LABEL: Record<Variant, { tone: TextTone; color: keyof ThemeColors }> = {
  primary: { tone: 'onPrimary', color: 'onPrimary' },
  secondary: { tone: 'default', color: 'text' },
  outline: { tone: 'primary', color: 'primaryText' },
  ghost: { tone: 'primary', color: 'primaryText' },
  danger: { tone: 'onPrimary', color: 'onDanger' },
  dangerGhost: { tone: 'danger', color: 'danger' },
  onInk: { tone: 'onInk', color: 'onInk' },
};

export function Button({
  title,
  onPress,
  variant = 'primary',
  size = 'md',
  disabled = false,
  loading = false,
  icon,
  expanded,
  testID,
}: Props) {
  const { colors } = useTheme();
  const inactive = disabled || loading;

  const surface = {
    primary: { backgroundColor: colors.primary },
    secondary: { backgroundColor: colors.surface, borderColor: colors.border, borderWidth: 1.5 },
    outline: { backgroundColor: 'transparent', borderColor: colors.primary, borderWidth: 1.5 },
    ghost: { backgroundColor: 'transparent' },
    danger: { backgroundColor: colors.dangerFill },
    dangerGhost: { backgroundColor: 'transparent' },
    // An open toggle on ink is filled with the accent: a lighter tint alone didn't show which panel was open.
    onInk: expanded
      ? { backgroundColor: colors.primary, borderColor: colors.primary, borderWidth: 1 }
      : { backgroundColor: colors.inkTile, borderColor: colors.inkBorder, borderWidth: 1 },
  }[variant];
  const label = LABEL[variant];

  return (
    <PressableScale
      testID={testID}
      accessibilityRole="button"
      // Without an explicit label, Android keeps announcing "busy" after loading ends.
      accessibilityLabel={title}
      accessibilityState={{ disabled: inactive, busy: loading, expanded }}
      disabled={inactive}
      onPress={onPress}
      style={[styles.base, size === 'sm' ? styles.small : styles.medium, surface, inactive && styles.dimmed]}>
      {loading ? <ActivityIndicator color={colors[label.color]} /> : icon ? <View>{icon}</View> : null}
      <Text variant={size === 'sm' ? 'caption' : 'bodyStrong'} tone={label.tone} style={size === 'sm' ? styles.smallLabel : styles.label}>
        {title}
      </Text>
    </PressableScale>
  );
}

const styles = StyleSheet.create({
  base: {
    borderRadius: Radius.lg,
    alignItems: 'center',
    justifyContent: 'center',
    flexDirection: 'row',
    gap: Spacing.two,
  },
  medium: { minHeight: 52, paddingHorizontal: Spacing.four },
  small: { minHeight: 40, paddingHorizontal: Spacing.three, borderRadius: Radius.md },
  label: { fontWeight: '700' },
  smallLabel: { fontSize: 14, fontWeight: '700' },
  dimmed: { opacity: 0.5 },
});
