import { Inter_400Regular } from '@expo-google-fonts/inter/400Regular';
import { Inter_500Medium } from '@expo-google-fonts/inter/500Medium';
import { Inter_600SemiBold } from '@expo-google-fonts/inter/600SemiBold';
import { Inter_700Bold } from '@expo-google-fonts/inter/700Bold';
import { Inter_800ExtraBold } from '@expo-google-fonts/inter/800ExtraBold';
import { Inter_900Black } from '@expo-google-fonts/inter/900Black';
import type { FontFamilyDefinition } from 'expo-font';

import { FONT_FAMILY } from '@/theme/tokens';

// One family with every weight the app uses, so `fontWeight` picks the face (expo-font SDK 58).
export const INTER_FAMILY: FontFamilyDefinition[] = [
  {
    fontFamily: FONT_FAMILY,
    fontDefinitions: [
      { path: Inter_400Regular, weight: 400 },
      { path: Inter_500Medium, weight: 500 },
      { path: Inter_600SemiBold, weight: 600 },
      { path: Inter_700Bold, weight: 700 },
      { path: Inter_800ExtraBold, weight: 800 },
      { path: Inter_900Black, weight: 900 },
    ],
  },
];
