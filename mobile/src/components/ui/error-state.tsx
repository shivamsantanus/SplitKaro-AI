import { StyleSheet, View } from 'react-native';

import { errorMessage } from '@/api/error-message';
import { Button } from '@/components/ui/button';
import { Text } from '@/components/ui/text';
import { useLanguage } from '@/i18n/language-context';
import { Spacing } from '@/theme/tokens';

type Props = {
  error: unknown;
  onRetry?: () => void;
  // Shown above the reason, e.g. "Couldn't load this."
  title?: string;
  testID?: string;
};

// A query that failed with nothing cached to show. The reason is always localised (never raw server text).
export function ErrorState({ error, onRetry, title, testID }: Props) {
  const { t } = useLanguage();
  return (
    <View testID={testID} accessibilityRole="alert" style={styles.container}>
      <Text variant="heading" align="center">
        {title ?? t('mobile.states.loadFailed')}
      </Text>
      <Text variant="caption" tone="danger" align="center">
        {errorMessage(error, t)}
      </Text>
      {onRetry ? <Button title={t('common.retry')} onPress={onRetry} variant="secondary" size="sm" /> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  container: { alignItems: 'center', justifyContent: 'center', gap: Spacing.two, paddingVertical: Spacing.five, paddingHorizontal: Spacing.four },
});
