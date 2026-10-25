import { Stack } from 'expo-router';

import { useLanguage } from '@/i18n/language-context';
import { useNotificationTaps, usePushRegistration } from '@/notifications/push';
import { useResumePendingUpi } from '@/payments/pending-upi';
import { RealtimeConnection } from '@/realtime/realtime-connection';
import { useIncomingShare } from '@/sharing/incoming-share';
import { useTheme } from '@/theme/theme-context';

export default function AppLayout() {
  const { t } = useLanguage();
  const { font } = useTheme();
  usePushRegistration();
  useNotificationTaps();
  useIncomingShare();
  useResumePendingUpi();

  return (
    <>
      <RealtimeConnection />
      <Stack screenOptions={{ headerTitleStyle: { ...font, fontWeight: '800' } }}>
        <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
        {/* Above the tabs, so the tab bar is hidden on a group. */}
        <Stack.Screen name="group/[groupId]" options={{ title: '' }} />
        <Stack.Screen name="new-group" options={{ title: t('createGroup.title'), presentation: 'modal' }} />
        <Stack.Screen name="expense" options={{ title: '', presentation: 'modal' }} />
        <Stack.Screen name="settle" options={{ title: t('groupDetail.settleModal.title'), presentation: 'modal' }} />
        <Stack.Screen name="group-members" options={{ title: '' }} />
        <Stack.Screen name="group-settings" options={{ title: '' }} />
        <Stack.Screen name="transactions" options={{ title: '' }} />
        <Stack.Screen name="transaction" options={{ title: '', presentation: 'modal' }} />
        <Stack.Screen name="personal-parse" options={{ title: '', presentation: 'modal' }} />
        {/* Dev builds only: every UI primitive in both themes and all languages. */}
        <Stack.Protected guard={__DEV__}>
          <Stack.Screen name="kitchen-sink" options={{ title: t('mobile.dev.kitchenSink') }} />
        </Stack.Protected>
      </Stack>
    </>
  );
}
