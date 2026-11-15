import { StyleSheet, TextInput, View } from 'react-native';

import { Text } from '@/components/ui/text';
import { useTheme } from '@/theme/theme-context';
import { Spacing, Typography } from '@/theme/tokens';

type Props = {
  label: string;
  value: string;
  onChangeText: (text: string) => void;
  error?: string;
  placeholder?: string;
  testID?: string;
};

// The form's headline: the amount, big, with the rupee sign beside it and a rule under it that turns red on error.
export function AmountField({ label, value, onChangeText, error, placeholder = '0', testID }: Props) {
  const { colors, displayFont } = useTheme();
  return (
    <View style={styles.field}>
      <Text variant="label" tone="muted">
        {label}
      </Text>
      <View style={styles.row}>
        <Text variant="display" tone={value ? 'default' : 'muted'}>
          ₹
        </Text>
        <TextInput
          testID={testID}
          accessibilityLabel={label}
          keyboardType="decimal-pad"
          value={value}
          onChangeText={onChangeText}
          placeholder={placeholder}
          placeholderTextColor={colors.placeholder}
          selectionColor={colors.primary}
          style={[Typography.hero, displayFont, styles.input, { color: colors.text }]}
        />
      </View>
      <View style={[styles.rule, { backgroundColor: error ? colors.danger : colors.border }]} />
      {error ? (
        <Text variant="caption" tone="danger">
          {error}
        </Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  field: { gap: Spacing.one },
  row: { flexDirection: 'row', alignItems: 'center', gap: Spacing.two },
  input: { flex: 1, paddingVertical: 0, paddingHorizontal: 0 },
  rule: { height: 1.5 },
});
