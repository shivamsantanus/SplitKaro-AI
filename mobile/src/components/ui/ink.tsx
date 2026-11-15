import type { ReactNode } from 'react';
import { StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';

import { PressableScale } from '@/components/ui/pressable-scale';
import { Text, type TextTone } from '@/components/ui/text';
import { useTheme } from '@/theme/theme-context';
import { Gutter, Radius, Spacing } from '@/theme/tokens';

// The ink header: the screen's key number, big, on a deep block. The sheet below slides up over its
// bottom edge, so the header pads its bottom by the overlap.
export function InkHeader({ children, style, testID }: { children: ReactNode; style?: StyleProp<ViewStyle>; testID?: string }) {
  const { colors } = useTheme();
  return (
    <View testID={testID} style={[styles.ink, { backgroundColor: colors.ink }, style]}>
      {children}
    </View>
  );
}

export function InkSheet({ children, style, testID }: { children: ReactNode; style?: StyleProp<ViewStyle>; testID?: string }) {
  const { colors } = useTheme();
  return (
    <View testID={testID} style={[styles.sheet, { backgroundColor: colors.background }, style]}>
      {children}
    </View>
  );
}

type TileProps = {
  label: string;
  value: string;
  note?: string;
  tone?: TextTone;
  onPress?: () => void;
  testID?: string;
};

// A translucent box inside the ink header: "Group Total ₹18,650".
export function InkTile({ label, value, note, tone = 'onInk', onPress, testID }: TileProps) {
  const { colors } = useTheme();
  const content = (
    <>
      <Text variant="label" tone="onInkSecondary" numberOfLines={1}>
        {label}
      </Text>
      <Text variant="heading" tone={tone} numberOfLines={1} adjustsFontSizeToFit>
        {value}
      </Text>
      {note ? (
        <Text variant="caption" tone="onInkSecondary" numberOfLines={1}>
          {note}
        </Text>
      ) : null}
    </>
  );
  const a11y = [label, value, note].filter(Boolean).join(', ');

  if (onPress) {
    return (
      <PressableScale
        testID={testID}
        accessibilityRole="button"
        accessibilityLabel={a11y}
        onPress={onPress}
        scaleTo={0.98}
        style={[styles.tile, { backgroundColor: colors.inkTile }]}>
        {content}
      </PressableScale>
    );
  }
  return (
    <View testID={testID} accessible accessibilityLabel={a11y} style={[styles.tile, { backgroundColor: colors.inkTile }]}>
      {content}
    </View>
  );
}

// A small rounded label on ink ("31% · Savings Rate").
export function InkChip({ text, tone = 'onInkSecondary' }: { text: string; tone?: TextTone }) {
  const { colors } = useTheme();
  return (
    <View style={[styles.chip, { backgroundColor: colors.inkTile }]}>
      <Text variant="caption" tone={tone} style={styles.chipText}>
        {text}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  ink: {
    paddingHorizontal: Gutter,
    paddingTop: Spacing.three,
    paddingBottom: Radius.sheet + Spacing.three,
    gap: 14,
  },
  sheet: {
    marginTop: -Radius.sheet,
    borderTopLeftRadius: Radius.sheet,
    borderTopRightRadius: Radius.sheet,
    paddingHorizontal: Gutter,
    paddingTop: Gutter,
    gap: Spacing.three,
    flexGrow: 1,
  },
  tile: { flex: 1, borderRadius: Radius.lg, paddingHorizontal: 14, paddingVertical: 12, gap: 2 },
  chip: { alignSelf: 'flex-start', borderRadius: Radius.pill, paddingHorizontal: 10, paddingVertical: 4 },
  chipText: { fontWeight: '600' },
});
