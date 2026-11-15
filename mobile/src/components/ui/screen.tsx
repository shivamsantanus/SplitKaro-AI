import { useState, type ReactNode } from 'react';
import { RefreshControl, ScrollView, StyleSheet, View } from 'react-native';
import { SafeAreaView, type Edge } from 'react-native-safe-area-context';

import { useOnline } from '@/hooks/use-online';
import { useTheme } from '@/theme/theme-context';
import { Gutter, Spacing } from '@/theme/tokens';

type Props = {
  children: ReactNode;
  // Long lists should pass false and render a FlatList themselves (virtualised).
  scroll?: boolean;
  // Pull to refresh; ignored offline, where a refetch would pause and the spinner never stop.
  onRefresh?: () => Promise<unknown>;
  padded?: boolean;
  // A stack header already covers the top inset.
  edges?: Edge[];
  // The screen starts with an ink header: the status-bar strip is ink and its icons light.
  ink?: boolean;
  // Scrolling closes the keyboard, for a form whose list (New Group's friends) the keyboard leaves no room for.
  dismissKeyboardOnScroll?: boolean;
  testID?: string;
};

export function Screen({
  children,
  scroll = true,
  onRefresh,
  padded = true,
  edges = ['bottom'],
  ink = false,
  dismissKeyboardOnScroll = false,
  testID,
}: Props) {
  const { colors } = useTheme();
  const online = useOnline();
  const [refreshing, setRefreshing] = useState(false);

  const refresh = async () => {
    if (!online || !onRefresh) return;
    setRefreshing(true);
    try {
      await onRefresh();
    } finally {
      setRefreshing(false);
    }
  };

  const content = padded ? styles.padded : undefined;

  return (
    // Only the strip under the status bar is ink; a bottom inset (gesture bar) stays the page colour.
    <SafeAreaView
      testID={testID}
      edges={edges}
      style={[styles.flex, { backgroundColor: ink && edges.includes('top') ? colors.ink : colors.background }]}>
      {scroll ? (
        <ScrollView
          style={{ backgroundColor: colors.background }}
          contentContainerStyle={[styles.grow, content]}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode={dismissKeyboardOnScroll ? 'on-drag' : 'none'}
          refreshControl={
            onRefresh ? (
              <RefreshControl
                // A refetch pauses when the network drops mid-pull; don't spin until it returns.
                refreshing={refreshing && online}
                onRefresh={refresh}
                tintColor={colors.primary}
                colors={[colors.primary]}
                progressBackgroundColor={colors.surface}
              />
            ) : undefined
          }>
          {children}
        </ScrollView>
      ) : (
        <View style={[styles.flex, { backgroundColor: colors.background }, content]}>{children}</View>
      )}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  grow: { flexGrow: 1 },
  padded: { paddingHorizontal: Gutter, paddingVertical: Spacing.three, gap: Spacing.three },
});
