import { Image, Pressable, Text as RNText, StyleSheet } from 'react-native';

import { useTheme } from '@/theme/theme-context';
import { Radius } from '@/theme/tokens';

const GOOGLE_G = require('@/assets/images/google-g.png');

// Google's sign-in branding: the standard colour "G" at 20 dp, unchanged, Google's own light/dark button
// colours (not the app accent), 12 dp before the logo, 10 dp after it and 12 dp after the text, and the
// label in a medium-weight system font (Roboto on Android) at 14/20.
const THEMES = {
  light: { background: '#FFFFFF', border: '#747775', text: '#1F1F1F' },
  dark: { background: '#131314', border: '#8E918F', text: '#E3E3E3' },
} as const;

type Props = {
  title: string;
  onPress: () => void;
  disabled?: boolean;
  busy?: boolean;
  testID?: string;
};

export function GoogleSignInButton({ title, onPress, disabled = false, busy = false, testID }: Props) {
  const { scheme } = useTheme();
  const colors = THEMES[scheme === 'dark' ? 'dark' : 'light'];
  const inactive = disabled || busy;

  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={title}
      accessibilityState={{ disabled: inactive, busy }}
      disabled={inactive}
      onPress={onPress}
      style={({ pressed }) => [
        styles.button,
        { backgroundColor: colors.background, borderColor: colors.border },
        (pressed || inactive) && styles.dimmed,
      ]}>
      <Image source={GOOGLE_G} style={styles.logo} accessibilityIgnoresInvertColors />
      <RNText style={[styles.label, { color: colors.text }]} numberOfLines={1}>
        {title}
      </RNText>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  button: {
    minHeight: 48,
    borderWidth: 1,
    borderRadius: Radius.pill,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingLeft: 12,
    paddingRight: 12,
  },
  logo: { width: 20, height: 20, marginRight: 10 },
  label: { fontSize: 14, lineHeight: 20, fontWeight: '500', flexShrink: 1 },
  dimmed: { opacity: 0.6 },
});
