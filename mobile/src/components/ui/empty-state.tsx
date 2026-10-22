import type { ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';

import { Button } from '@/components/ui/button';
import { Text } from '@/components/ui/text';
import { Spacing } from '@/theme/tokens';

type Props = {
  title: string;
  description?: string;
  icon?: ReactNode;
  action?: { label: string; onPress: () => void };
  testID?: string;
};

export function EmptyState({ title, description, icon, action, testID }: Props) {
  return (
    <View testID={testID} style={styles.container}>
      {icon}
      <Text variant="heading" align="center">
        {title}
      </Text>
      {description ? (
        <Text variant="caption" tone="secondary" align="center">
          {description}
        </Text>
      ) : null}
      {action ? <Button title={action.label} onPress={action.onPress} variant="secondary" size="sm" /> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  container: { alignItems: 'center', justifyContent: 'center', gap: Spacing.two, paddingVertical: Spacing.five, paddingHorizontal: Spacing.four },
});
