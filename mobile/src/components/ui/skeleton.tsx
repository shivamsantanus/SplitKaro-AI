import { useEffect } from 'react';
import { type DimensionValue } from 'react-native';
import Animated, {
  cancelAnimation,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withRepeat,
  withTiming,
} from 'react-native-reanimated';

import { useLanguage } from '@/i18n/language-context';
import { useTheme } from '@/theme/theme-context';
import { Radius } from '@/theme/tokens';

type Props = {
  width?: DimensionValue;
  height?: number;
  radius?: number;
  // On the ink header, pass colors.inkTile.
  color?: string;
  testID?: string;
};

// A loading placeholder that pulses, or holds still when the system asks for reduced motion.
export function Skeleton({ width = '100%', height = 16, radius = Radius.sm, color, testID }: Props) {
  const { colors } = useTheme();
  const { t } = useLanguage();
  const reduceMotion = useReducedMotion();
  const opacity = useSharedValue(1);

  useEffect(() => {
    if (reduceMotion) return;
    opacity.value = withRepeat(withTiming(0.45, { duration: 800 }), -1, true);
    return () => cancelAnimation(opacity);
  }, [opacity, reduceMotion]);

  const animated = useAnimatedStyle(() => ({ opacity: opacity.value }));

  return (
    <Animated.View
      testID={testID}
      accessibilityRole="progressbar"
      accessibilityLabel={t('mobile.a11y.loading')}
      style={[{ width, height, borderRadius: radius, backgroundColor: color ?? colors.skeleton }, animated]}
    />
  );
}
