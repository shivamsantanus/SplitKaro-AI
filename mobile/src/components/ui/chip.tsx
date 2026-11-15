import { Pressable, StyleSheet } from 'react-native';

import { Text } from '@/components/ui/text';
import { useTheme } from '@/theme/theme-context';
import { Radius, Spacing } from '@/theme/tokens';

type Props = {
  label: string;
  selected?: boolean;
  onPress: () => void;
  disabled?: boolean;
  // Guest chips are amber, as on the web's individual-payment sheet.
  guest?: boolean;
  testID?: string;
};

// A selectable pill: categories, split members, "Who paid?".
export function Chip({ label, selected = false, onPress, disabled = false, guest = false, testID }: Props) {
  const { colors } = useTheme();
  const accent = guest ? colors.warningStrong : colors.primary;

  return (
    <Pressable
      testID={testID}
      accessibilityRole="checkbox"
      accessibilityLabel={label}
      accessibilityState={{ checked: selected, disabled }}
      disabled={disabled}
      onPress={onPress}
      hitSlop={4}
      style={({ pressed }) => [
        styles.chip,
        selected
          ? { backgroundColor: accent, borderColor: accent }
          : { backgroundColor: guest ? colors.warningSoft : colors.surfaceSunken, borderColor: guest ? colors.warningSoft : colors.surfaceSunken },
        (pressed || disabled) && styles.dimmed,
      ]}>
      <Text variant="caption" tone={selected ? 'onPrimary' : guest ? 'warning' : 'default'} style={styles.label}>
        {label}
      </Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  chip: {
    minHeight: 40,
    justifyContent: 'center',
    borderRadius: Radius.pill,
    borderWidth: 1,
    paddingHorizontal: Spacing.three,
  },
  label: { fontSize: 14, fontWeight: '600' },
  dimmed: { opacity: 0.6 },
});
