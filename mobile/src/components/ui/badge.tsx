import { StyleSheet, View } from 'react-native';

import { Text, type TextTone } from '@/components/ui/text';
import { useTheme } from '@/theme/theme-context';
import type { ThemeColors } from '@/theme/palette';
import { Radius, Spacing } from '@/theme/tokens';

export type BadgeTone = 'positive' | 'negative' | 'warning' | 'neutral' | 'primary';

const BACKGROUND: Record<BadgeTone, keyof ThemeColors> = {
  positive: 'positiveSoft',
  negative: 'negativeSoft',
  warning: 'warningSoft',
  neutral: 'neutralSoft',
  primary: 'primarySoft',
};

const TEXT: Record<BadgeTone, TextTone> = {
  positive: 'positive',
  negative: 'negative',
  warning: 'warning',
  neutral: 'secondary',
  primary: 'primary',
};

// Status pills: Owed / You owe / Settled, Guest, Admin, "(left)".
export function Badge({ label, tone = 'neutral', testID }: { label: string; tone?: BadgeTone; testID?: string }) {
  const { colors } = useTheme();
  return (
    <View testID={testID} style={[styles.badge, { backgroundColor: colors[BACKGROUND[tone]] }]}>
      <Text variant="label" tone={TEXT[tone]} numberOfLines={1}>
        {label}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  badge: {
    alignSelf: 'flex-start',
    borderRadius: Radius.pill,
    paddingHorizontal: Spacing.two,
    paddingVertical: Spacing.half,
  },
});
