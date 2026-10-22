import { useState, type ReactNode } from 'react';
import { RefreshControl, ScrollView, StyleSheet, View } from 'react-native';
import { SafeAreaView, type Edge } from 'react-native-safe-area-context';

import { useOnline } from '@/hooks/use-online';
import { useTheme } from '@/theme/theme-context';
import { Spacing } from '@/theme/tokens';

type Props = {
  children: ReactNode;
  // Long lists should pass false and render a FlatList themselves (virtualised).
  scroll?: boolean;
  // Pull to refresh; ignored offline, where a refetch would pause and the spinner never stop.
  onRefresh?: () => Promise<unknown>;
  padded?: boolean;
  // A stack header already covers the top inset.
  edges?: Edge[];
  testID?: string;
};

export function Screen({ children, scroll = true, onRefresh, padded = true, edges = ['bottom'], testID }: Props) {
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
    <SafeAreaView testID={testID} edges={edges} style={[styles.flex, { backgroundColor: colors.background }]}>
      {scroll ? (
        <ScrollView
          contentContainerStyle={[styles.grow, content]}
          keyboardShouldPersistTaps="handled"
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
        <View style={[styles.flex, content]}>{children}</View>
      )}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  grow: { flexGrow: 1 },
  padded: { padding: Spacing.three, gap: Spacing.three },
});
