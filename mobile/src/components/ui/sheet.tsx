import { BottomSheet, RNHostView } from '@expo/ui';
import type { ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';

import { Text } from '@/components/ui/text';
import { useTheme } from '@/theme/theme-context';
import { Spacing } from '@/theme/tokens';

type Props = {
  visible: boolean;
  // Called when the user swipes the sheet down, taps outside it, or presses back. Set
  // `visible` to false here; closing it yourself (after a save) needs no callback.
  onClose: () => void;
  title?: string;
  children: ReactNode;
  // Omit to size to the content. Android only rests at 'half' or 'full'.
  snapPoints?: ('half' | 'full')[];
  testID?: string;
};

// Expo UI's native bottom sheet (SDK 58 docs recommend it), hosting React Native content.
export function Sheet({ visible, onClose, title, children, snapPoints, testID }: Props) {
  const { colors } = useTheme();
  return (
    <BottomSheet
      testID={testID}
      isPresented={visible}
      onDismiss={onClose}
      snapPoints={snapPoints}
      containerColor={colors.surface}
      scrimColor={colors.scrim}
      contentPadding={0}>
      <RNHostView matchContents={snapPoints ? false : { vertical: true }}>
        <View style={[styles.content, snapPoints && styles.fill]}>
          {title ? <Text variant="heading">{title}</Text> : null}
          {children}
        </View>
      </RNHostView>
    </BottomSheet>
  );
}

const styles = StyleSheet.create({
  content: { paddingHorizontal: Spacing.four, paddingTop: Spacing.two, paddingBottom: Spacing.five, gap: Spacing.three },
  fill: { flex: 1 },
});
