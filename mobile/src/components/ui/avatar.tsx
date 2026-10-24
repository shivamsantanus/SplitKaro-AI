import { StyleSheet, View } from 'react-native';

import { Text } from '@/components/ui/text';
import { useTheme } from '@/theme/theme-context';

type Props = {
  name: string | null | undefined;
  size?: number;
  // Guests (placeholders) are amber everywhere, as on the web.
  guest?: boolean;
  testID?: string;
};

// A letter with its vowel signs ("शि"), minus a trailing virama, which would leave a half
// letter ("प्" from "प्रिया"). Code points alone would split Indic syllables.
function firstLetter(word: string) {
  const cluster = /^\P{M}\p{M}*/u.exec(word)?.[0] ?? word.charAt(0);
  return cluster.replace(/[्্੍્୍்్್്]$/, '');
}

// Initials of the first two words. A single Latin word gives its first two letters, as the
// web's group list does ("Ravi" -> "RA"); a single word in another script gives one letter.
export function initials(name: string | null | undefined) {
  // Punctuation is not a letter: "Vikram (guest)" is "VG", not "V(".
  const words = (name ?? '')
    .trim()
    .split(/\s+/)
    .map((word) => word.replace(/^[^\p{L}\p{N}]+/u, ''))
    .filter(Boolean);
  if (words.length === 0) return '?';
  if (words.length > 1) return (firstLetter(words[0]) + firstLetter(words[1])).toUpperCase();
  return /^[A-Za-z]{2}/.test(words[0]) ? words[0].slice(0, 2).toUpperCase() : firstLetter(words[0]);
}

export function Avatar({ name, size = 40, guest = false, testID }: Props) {
  const { colors } = useTheme();
  return (
    <View
      testID={testID}
      accessible={false}
      importantForAccessibility="no-hide-descendants"
      style={[
        styles.circle,
        {
          width: size,
          height: size,
          borderRadius: size / 2,
          backgroundColor: guest ? colors.warningSoft : colors.primarySoft,
        },
      ]}>
      <Text
        variant="caption"
        tone={guest ? 'warning' : 'primary'}
        style={{ fontSize: size * 0.38, lineHeight: size * 0.5, fontWeight: '800' }}
        numberOfLines={1}>
        {initials(name)}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  circle: { alignItems: 'center', justifyContent: 'center', overflow: 'hidden' },
});
