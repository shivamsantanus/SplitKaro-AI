import type { ReactNode } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, View } from 'react-native';

import { Text, type TextTone } from '@/components/ui/text';
import { useTheme } from '@/theme/theme-context';
import { Radius, Spacing } from '@/theme/tokens';

type Variant = 'primary' | 'secondary' | 'ghost' | 'danger' | 'dangerGhost';

type Props = {
  title: string;
  onPress: () => void;
  variant?: Variant;
  size?: 'md' | 'sm';
  disabled?: boolean;
  loading?: boolean;
  icon?: ReactNode;
  testID?: string;
};

const LABEL_TONE: Record<Variant, TextTone> = {
  primary: 'onPrimary',
  secondary: 'default',
  ghost: 'primary',
  danger: 'onPrimary',
  dangerGhost: 'danger',
};

export function Button({
  title,
  onPress,
  variant = 'primary',
  size = 'md',
  disabled = false,
  loading = false,
  icon,
  testID,
}: Props) {
  const { colors } = useTheme();
  const inactive = disabled || loading;

  const surface = {
    primary: { backgroundColor: colors.primary },
    secondary: { backgroundColor: colors.surface, borderColor: colors.borderStrong, borderWidth: StyleSheet.hairlineWidth },
    ghost: { backgroundColor: 'transparent' },
    danger: { backgroundColor: colors.danger },
    dangerGhost: { backgroundColor: 'transparent' },
  }[variant];
  const labelTone = LABEL_TONE[variant];

  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      // Without an explicit label, Android keeps announcing "busy" after loading ends.
      accessibilityLabel={title}
      accessibilityState={{ disabled: inactive, busy: loading }}
      disabled={inactive}
      onPress={onPress}
      style={({ pressed }) => [
        styles.base,
        size === 'sm' ? styles.small : styles.medium,
        surface,
        (pressed || inactive) && styles.dimmed,
      ]}>
      {loading ? (
        <ActivityIndicator color={variant === 'secondary' ? colors.text : variant === 'ghost' ? colors.primaryText : variant === 'dangerGhost' ? colors.danger : colors.onPrimary} />
      ) : icon ? (
        <View>{icon}</View>
      ) : null}
      <Text variant={size === 'sm' ? 'caption' : 'bodyStrong'} tone={labelTone} style={size === 'sm' && styles.smallLabel}>
        {title}
      </Text>
    </Pressable>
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
  medium: { minHeight: 48, paddingHorizontal: Spacing.three },
  small: { minHeight: 40, paddingHorizontal: Spacing.three, borderRadius: Radius.md },
  smallLabel: { fontWeight: '700' },
  dimmed: { opacity: 0.6 },
});
