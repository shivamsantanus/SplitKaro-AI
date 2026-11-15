import { StyleSheet, View } from 'react-native';

import { Text } from '@/components/ui/text';
import { useTheme } from '@/theme/theme-context';
import { Radius, Spacing } from '@/theme/tokens';

// An inline notice: offline, a failed background refresh, a server rule explained.
export function Banner({ text, tone = 'warning', testID }: { text: string; tone?: 'warning' | 'danger'; testID?: string }) {
  const { colors } = useTheme();
  return (
    <View
      testID={testID}
      accessibilityRole="alert"
      style={[styles.banner, { backgroundColor: tone === 'warning' ? colors.warningSoft : colors.negativeSoft }]}>
      <Text variant="caption" tone={tone === 'warning' ? 'warning' : 'negative'}>
        {text}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  banner: { borderRadius: Radius.lg, paddingHorizontal: Spacing.three, paddingVertical: 12 },
});
