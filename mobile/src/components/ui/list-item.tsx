import type { ReactNode } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { Text } from '@/components/ui/text';
import { useTheme } from '@/theme/theme-context';
import { Spacing } from '@/theme/tokens';

type Props = {
  title: string;
  subtitle?: string;
  leading?: ReactNode;
  trailing?: ReactNode;
  onPress?: () => void;
  accessibilityLabel?: string;
  testID?: string;
};

// One row of a list. Long lists render these from a FlatList, never a ScrollView map.
export function ListItem({ title, subtitle, leading, trailing, onPress, accessibilityLabel, testID }: Props) {
  const { colors } = useTheme();
  const body = (
    <>
      {leading ? <View>{leading}</View> : null}
      <View style={styles.body}>
        <Text variant="bodyStrong" numberOfLines={1}>
          {title}
        </Text>
        {subtitle ? (
          <Text variant="caption" tone="secondary" numberOfLines={2}>
            {subtitle}
          </Text>
        ) : null}
      </View>
      {trailing ? <View style={styles.trailing}>{trailing}</View> : null}
    </>
  );

  const divider = { borderBottomColor: colors.border };
  if (!onPress) {
    return (
      <View testID={testID} style={[styles.row, divider]}>
        {body}
      </View>
    );
  }
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? (subtitle ? `${title}, ${subtitle}` : title)}
      onPress={onPress}
      android_ripple={{ color: colors.border }}
      style={({ pressed }) => [styles.row, divider, pressed && styles.pressed]}>
      {body}
    </Pressable>
  );
}

// A divider row, flush with its container's padding, like a ledger line.
const styles = StyleSheet.create({
  row: {
    minHeight: 56,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    paddingVertical: 12,
    borderBottomWidth: StyleSheet.hairlineWidth * 2,
  },
  pressed: { opacity: 0.7 },
  body: { flex: 1, gap: Spacing.half },
  trailing: { alignItems: 'flex-end' },
});
