import { SymbolView, type AndroidSymbol, type SFSymbol } from 'expo-symbols';

import { useTheme } from '@/theme/theme-context';

type Props = {
  // SF Symbol on iOS, Material Symbol on Android.
  sf: SFSymbol;
  md: AndroidSymbol;
  size?: number;
  color?: string;
  testID?: string;
};

// Decorative: whatever the icon means is always also said in text next to it.
export function Icon({ sf, md, size = 20, color, testID }: Props) {
  const { colors } = useTheme();
  return (
    <SymbolView
      testID={testID}
      name={{ ios: sf, android: md }}
      size={size}
      tintColor={color ?? colors.textSecondary}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    />
  );
}
