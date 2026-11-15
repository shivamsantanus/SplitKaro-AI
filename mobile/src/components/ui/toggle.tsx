import { useEffect } from 'react';
import { Pressable, StyleSheet } from 'react-native';
import Animated, { interpolateColor, useAnimatedStyle, useReducedMotion, useSharedValue, withTiming } from 'react-native-reanimated';

import { useTheme } from '@/theme/theme-context';
import { Radius } from '@/theme/tokens';

type Props = {
  value: boolean;
  onValueChange: (next: boolean) => void;
  accessibilityLabel: string;
  disabled?: boolean;
  // On the ink header the off track needs the ink border colour to be visible.
  onInk?: boolean;
  testID?: string;
};

const TRACK_WIDTH = 52;
const TRACK_HEIGHT = 32;
const THUMB = 26;
const INSET = (TRACK_HEIGHT - THUMB) / 2;

// Drawn by the app rather than Android's Switch, which MIUI and other skins restyle (a distorted thumb and
// track with custom colours), so it looks the same on every phone.
export function Toggle({ value, onValueChange, accessibilityLabel, disabled = false, onInk = false, testID }: Props) {
  const { colors } = useTheme();
  const reduceMotion = useReducedMotion();
  const progress = useSharedValue(value ? 1 : 0);
  const off = onInk ? colors.inkBorder : colors.borderStrong;
  const on = colors.primary;

  useEffect(() => {
    progress.set(reduceMotion ? (value ? 1 : 0) : withTiming(value ? 1 : 0, { duration: 160 }));
  }, [value, reduceMotion, progress]);

  const track = useAnimatedStyle(() => ({ backgroundColor: interpolateColor(progress.get(), [0, 1], [off, on]) }));
  const thumb = useAnimatedStyle(() => ({ transform: [{ translateX: progress.get() * (TRACK_WIDTH - THUMB - INSET * 2) }] }));

  return (
    <Pressable
      testID={testID}
      accessibilityRole="switch"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ checked: value, disabled }}
      disabled={disabled}
      hitSlop={8}
      onPress={() => onValueChange(!value)}
      style={disabled && styles.disabled}>
      <Animated.View style={[styles.track, track]}>
        <Animated.View style={[styles.thumb, { backgroundColor: colors.onPrimary, borderColor: colors.border }, thumb]} />
      </Animated.View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  track: { width: TRACK_WIDTH, height: TRACK_HEIGHT, borderRadius: Radius.pill, padding: INSET },
  thumb: {
    width: THUMB,
    height: THUMB,
    borderRadius: THUMB / 2,
    // An outline, not a shadow: Android draws an elevation shadow as a polygon under the disabled opacity.
    borderWidth: StyleSheet.hairlineWidth,
  },
  // Disabled must read as read-only at a glance (Android barely dims its own Switch).
  disabled: { opacity: 0.45 },
});
