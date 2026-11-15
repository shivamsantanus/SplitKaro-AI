import type { ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';

import { PressableScale } from '@/components/ui/pressable-scale';
import { Text } from '@/components/ui/text';
import { useTheme } from '@/theme/theme-context';
import { Gutter, Radius, Spacing } from '@/theme/tokens';

type Props = {
  label: string;
  icon?: ReactNode;
  onPress: () => void;
  disabled?: boolean;
  // Distance from the bottom of the screen's content area (add the safe-area inset on stack screens).
  bottom?: number;
  testID?: string;
};

// The extended floating add button, bottom right.
export function Fab({ label, icon, onPress, disabled = false, bottom = Spacing.three, testID }: Props) {
  const { colors } = useTheme();
  return (
    <PressableScale
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      scaleTo={0.95}
      style={[styles.fab, { bottom, backgroundColor: colors.primary }, disabled && styles.disabled]}>
      {icon ? <View>{icon}</View> : null}
      <Text variant="bodyStrong" tone="onPrimary" style={styles.label}>
        {label}
      </Text>
    </PressableScale>
  );
}

const styles = StyleSheet.create({
  fab: {
    position: 'absolute',
    right: Gutter,
    minHeight: 56,
    paddingLeft: 18,
    paddingRight: 22,
    borderRadius: Radius.lg + 2,
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
    elevation: 6,
    shadowColor: '#0B1220',
    shadowOpacity: 0.28,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 8 },
  },
  label: { fontWeight: '700' },
  disabled: { opacity: 0.5 },
});
