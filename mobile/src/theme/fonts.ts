import { Inter_400Regular } from '@expo-google-fonts/inter/400Regular';
import { Inter_500Medium } from '@expo-google-fonts/inter/500Medium';
import { Inter_600SemiBold } from '@expo-google-fonts/inter/600SemiBold';
import { Inter_700Bold } from '@expo-google-fonts/inter/700Bold';
import { Inter_800ExtraBold } from '@expo-google-fonts/inter/800ExtraBold';
import { Inter_900Black } from '@expo-google-fonts/inter/900Black';
import { SpaceGrotesk_500Medium } from '@expo-google-fonts/space-grotesk/500Medium';
import { SpaceGrotesk_600SemiBold } from '@expo-google-fonts/space-grotesk/600SemiBold';
import { SpaceGrotesk_700Bold } from '@expo-google-fonts/space-grotesk/700Bold';
import type { FontFamilyDefinition } from 'expo-font';
import materialSymbols from 'expo-symbols/androidWeights/regular';
import { Platform } from 'react-native';

import { DISPLAY_FONT_FAMILY, FONT_FAMILY } from '@/theme/tokens';

// Android icons are a font: each SymbolView loads it on first render and stays blank for good if that load
// fails, which left buttons without icons on a fresh start (Phase 12). Loading it with the app's fonts, under
// the splash, means every icon finds it ready.
const ANDROID_SYMBOLS: FontFamilyDefinition[] =
  Platform.OS === 'android'
    ? [{ fontFamily: materialSymbols.name, fontDefinitions: [{ path: materialSymbols.font }] }]
    : [];

// One family per typeface with every weight the app uses, so `fontWeight` picks the face (expo-font SDK 58).
export const APP_FONTS: FontFamilyDefinition[] = [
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
  {
    fontFamily: DISPLAY_FONT_FAMILY,
    fontDefinitions: [
      { path: SpaceGrotesk_500Medium, weight: 500 },
      { path: SpaceGrotesk_600SemiBold, weight: 600 },
      { path: SpaceGrotesk_700Bold, weight: 700 },
    ],
  },
  ...ANDROID_SYMBOLS,
];
