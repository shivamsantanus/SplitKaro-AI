import { StyleSheet, View } from 'react-native';

import { Button } from '@/components/ui/button';
import { Icon } from '@/components/ui/icon';
import { Text } from '@/components/ui/text';
import type { useVoiceInput } from '@/hooks/use-voice-input';
import { useLanguage } from '@/i18n/language-context';
import { useTheme } from '@/theme/theme-context';
import { Spacing } from '@/theme/tokens';

type Props = {
  voice: ReturnType<typeof useVoiceInput>;
  disabled?: boolean;
  testID: string;
};

// The mic for a text field that feeds the AI parser: tap to talk, tap again (or go quiet) to finish.
export function VoiceButton({ voice, disabled, testID }: Props) {
  const { t } = useLanguage();
  const { colors } = useTheme();

  return (
    <View style={styles.stack}>
      <Button
        testID={testID}
        title={voice.listening ? t('mobile.voice.stop') : t('mobile.voice.speak')}
        variant={voice.listening ? 'danger' : 'secondary'}
        size="sm"
        disabled={disabled && !voice.listening}
        icon={
          <Icon
            sf={voice.listening ? 'stop.fill' : 'mic.fill'}
            md={voice.listening ? 'stop' : 'mic'}
            size={16}
            color={voice.listening ? colors.onPrimary : colors.primaryText}
          />
        }
        onPress={voice.toggle}
      />
      {voice.listening ? (
        <Text variant="caption" tone="secondary" testID={`${testID}-listening`}>
          {t('groupDetail.input.listening')}
        </Text>
      ) : null}
      {voice.problem ? (
        <View style={styles.stack}>
          <Text variant="caption" tone="danger" testID={`${testID}-problem`}>
            {voice.problem.message}
          </Text>
          {voice.problem.openSettings ? (
            <Button title={t('mobile.notifications.openSettings')} variant="ghost" size="sm" onPress={voice.openSettings} />
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  stack: { gap: Spacing.one },
});
