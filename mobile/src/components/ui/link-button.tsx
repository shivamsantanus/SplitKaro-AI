import { Pressable, StyleSheet } from 'react-native';

import { Text } from '@/components/ui/text';

// "View all" and other text-only actions next to a section title; 44 pt tall for the touch target.
export function LinkButton({ title, onPress, testID }: { title: string; onPress: () => void; testID?: string }) {
  return (
    <Pressable testID={testID} accessibilityRole="link" accessibilityLabel={title} onPress={onPress} hitSlop={8} style={styles.link}>
      {({ pressed }) => (
        <Text variant="caption" tone="primary" style={[styles.label, pressed && styles.pressed]}>
          {title}
        </Text>
      )}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  link: { minHeight: 44, justifyContent: 'center' },
  label: { fontSize: 14, fontWeight: '700' },
  pressed: { opacity: 0.6 },
});
