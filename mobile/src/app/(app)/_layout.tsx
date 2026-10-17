import { Stack } from 'expo-router';

import { strings } from '@/constants/strings';

export default function AppLayout() {
  return (
    <Stack>
      <Stack.Screen name="index" options={{ title: strings.appName }} />
    </Stack>
  );
}
