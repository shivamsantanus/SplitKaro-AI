import { useState } from 'react';
import { StyleSheet, TextInput, View, type TextInputProps } from 'react-native';

import { Text } from '@/components/ui/text';
import { useTheme } from '@/theme/theme-context';
import { Radius, Spacing, Typography } from '@/theme/tokens';

type Props = Omit<TextInputProps, 'style' | 'placeholderTextColor'> & {
  label?: string;
  error?: string;
  hint?: string;
  // Shows "used/max" under the field; the server counts code points, so this does too.
  showCount?: boolean;
};

export function Input({
  label,
  error,
  hint,
  showCount,
  maxLength,
  value,
  onChangeText,
  onFocus,
  onBlur,
  editable = true,
  ...rest
}: Props) {
  const { colors, font } = useTheme();
  const [focused, setFocused] = useState(false);
  // Uncontrolled fields (no `value`) still need a live count.
  const [typed, setTyped] = useState(rest.defaultValue ?? '');
  const length = Array.from(value ?? typed).length;
  const borderColor = error ? colors.danger : focused ? colors.primary : colors.border;

  return (
    <View style={styles.field}>
      {label ? (
        <Text variant="label" tone="secondary">
          {label}
        </Text>
      ) : null}
      <TextInput
        {...rest}
        value={value}
        // Native maxLength counts UTF-16 units, so an emoji would use two; the server counts
        // code points, so the limit is applied here instead. An uncontrolled field can still
        // show more, and its counter turns red.
        onChangeText={(text) => {
          const chars = Array.from(text);
          const clipped = maxLength && chars.length > maxLength ? chars.slice(0, maxLength).join('') : text;
          setTyped(clipped);
          onChangeText?.(clipped);
        }}
        editable={editable}
        accessibilityLabel={rest.accessibilityLabel ?? label}
        accessibilityState={{ disabled: !editable }}
        placeholderTextColor={colors.placeholder}
        selectionColor={colors.primary}
        onFocus={(event) => {
          setFocused(true);
          onFocus?.(event);
        }}
        onBlur={(event) => {
          setFocused(false);
          onBlur?.(event);
        }}
        style={[
          styles.input,
          Typography.body,
          font,
          { color: colors.text, backgroundColor: focused ? colors.surface : colors.surfaceSunken, borderColor },
          !editable && styles.disabled,
        ]}
      />
      {error || hint || (showCount && maxLength) ? (
        <View style={styles.footer}>
          <Text variant="caption" tone={error ? 'danger' : 'secondary'} style={styles.message}>
            {error || hint || ''}
          </Text>
          {showCount && maxLength ? (
            <Text variant="caption" tone={length > maxLength ? 'danger' : 'muted'}>
              {`${length}/${maxLength}`}
            </Text>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  field: { gap: Spacing.two },
  input: {
    minHeight: 52,
    borderRadius: Radius.md,
    borderWidth: 1.5,
    paddingHorizontal: Spacing.three,
    paddingVertical: Spacing.two,
  },
  disabled: { opacity: 0.6 },
  footer: { flexDirection: 'row', gap: Spacing.two },
  message: { flex: 1 },
});
