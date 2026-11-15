import { Pressable, StyleSheet, View } from 'react-native';

import { Text } from '@/components/ui/text';
import { useTheme } from '@/theme/theme-context';
import { Radius, Spacing } from '@/theme/tokens';

type Props<T extends string> = {
  options: { value: T; label: string }[];
  value: T;
  onChange: (value: T) => void;
  // 'underline' switches what a list shows (tabs over a ledger); 'pill' is a form choice (Equal / Custom).
  look?: 'pill' | 'underline';
  testID?: string;
};

export function Segmented<T extends string>({ options, value, onChange, look = 'pill', testID }: Props<T>) {
  const { colors } = useTheme();

  if (look === 'underline') {
    return (
      <View testID={testID} accessibilityRole="tablist" style={[styles.underlineTrack, { borderBottomColor: colors.border }]}>
        {options.map((option) => {
          const selected = option.value === value;
          return (
            <Pressable
              key={option.value}
              testID={testID ? `${testID}-${option.value}` : undefined}
              accessibilityRole="tab"
              accessibilityLabel={option.label}
              accessibilityState={{ selected }}
              onPress={() => onChange(option.value)}
              style={[styles.underlineTab, { borderBottomColor: selected ? colors.text : 'transparent' }]}>
              <Text variant="bodyStrong" tone={selected ? 'default' : 'muted'} numberOfLines={1}>
                {option.label}
              </Text>
            </Pressable>
          );
        })}
      </View>
    );
  }

  return (
    <View testID={testID} accessibilityRole="tablist" style={[styles.track, { backgroundColor: colors.surfaceSunken }]}>
      {options.map((option) => {
        const selected = option.value === value;
        return (
          <Pressable
            key={option.value}
            testID={testID ? `${testID}-${option.value}` : undefined}
            accessibilityRole="tab"
            accessibilityLabel={option.label}
            accessibilityState={{ selected }}
            onPress={() => onChange(option.value)}
            style={[styles.segment, selected && [styles.selected, { backgroundColor: colors.surface }]]}>
            <Text variant="caption" tone={selected ? 'default' : 'secondary'} style={styles.label} numberOfLines={1}>
              {option.label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  track: { flexDirection: 'row', borderRadius: Radius.md, padding: 3, gap: Spacing.one },
  segment: { flex: 1, minHeight: 40, alignItems: 'center', justifyContent: 'center', borderRadius: 9 },
  selected: { elevation: 1, shadowColor: '#000', shadowOpacity: 0.1, shadowRadius: 3, shadowOffset: { width: 0, height: 1 } },
  label: { fontSize: 14, fontWeight: '600' },
  underlineTrack: { flexDirection: 'row', gap: Spacing.four, borderBottomWidth: 1 },
  underlineTab: { minHeight: 44, justifyContent: 'center', borderBottomWidth: 2, marginBottom: -1 },
});
