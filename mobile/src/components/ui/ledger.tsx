import type { ReactNode } from 'react';
import { Pressable, StyleSheet, View, type AccessibilityState } from 'react-native';

import { Text, type TextTone } from '@/components/ui/text';
import type { LedgerDate } from '@/lib/dates';
import { useTheme } from '@/theme/theme-context';
import { Gutter, Spacing } from '@/theme/tokens';

type Props = {
  date: LedgerDate | null;
  // False when the row above is on the same day: the column stays, the day isn't repeated.
  showDate: boolean;
  title: string;
  // Activity sentences wrap; names and descriptions stay on one line.
  titleLines?: number;
  titleAccessory?: ReactNode;
  subtitle?: string;
  amount: ReactNode;
  note?: string;
  noteTone?: TextTone;
  // A payment between people: a light green band across the full width.
  payment?: boolean;
  onPress?: () => void;
  accessibilityLabel?: string;
  accessibilityHint?: string;
  accessibilityState?: AccessibilityState;
  // Shown under the row, aligned with the title (an expense's split details).
  children?: ReactNode;
  testID?: string;
  pressTestID?: string;
};

// One line of a ledger: date column, what and who, and the amount on the right with a short note.
export function LedgerRow({
  date,
  showDate,
  title,
  titleLines = 1,
  titleAccessory,
  subtitle,
  amount,
  note,
  noteTone = 'muted',
  payment = false,
  onPress,
  accessibilityLabel,
  accessibilityHint,
  accessibilityState,
  children,
  testID,
  pressTestID,
}: Props) {
  const { colors } = useTheme();
  const body = (
    <>
      <View style={styles.day} importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
        {date ? (
          <View style={!showDate && styles.hidden}>
            <Text variant="heading" align="center" style={styles.dayNumber}>
              {date.day}
            </Text>
            <Text variant="label" tone="muted" align="center" style={styles.dayMonth} numberOfLines={1}>
              {date.month}
            </Text>
          </View>
        ) : null}
      </View>
      <View style={styles.main}>
        <View style={styles.titleRow}>
          <Text variant="bodyStrong" tone={payment ? 'positive' : 'default'} numberOfLines={titleLines} style={styles.shrink}>
            {title}
          </Text>
          {titleAccessory}
        </View>
        {subtitle ? (
          <Text variant="caption" tone="secondary" numberOfLines={1}>
            {subtitle}
          </Text>
        ) : null}
      </View>
      <View style={styles.trailing}>
        {amount}
        {note ? (
          <Text variant="caption" tone={noteTone} numberOfLines={1}>
            {note}
          </Text>
        ) : null}
      </View>
    </>
  );

  return (
    <View
      testID={testID}
      style={[
        styles.container,
        { borderBottomColor: colors.border },
        payment && [styles.payment, { backgroundColor: colors.positiveSoft }],
      ]}>
      {onPress ? (
        <Pressable
          testID={pressTestID}
          accessibilityRole="button"
          accessibilityLabel={accessibilityLabel}
          accessibilityHint={accessibilityHint}
          accessibilityState={accessibilityState}
          onPress={onPress}
          android_ripple={{ color: colors.border }}
          style={styles.row}>
          {body}
        </Pressable>
      ) : (
        <View accessible accessibilityLabel={accessibilityLabel} style={styles.row}>
          {body}
        </View>
      )}
      {children ? <View style={styles.extra}>{children}</View> : null}
    </View>
  );
}

// Pairs each item with its date column: the day shows on the first row of a day only, and `newMonth`
// marks where a month heading goes. Rows without a readable date always show their (empty) column.
export function withLedgerDates<T>(items: readonly T[], getDate: (item: T) => LedgerDate | null) {
  let previous: LedgerDate | null = null;
  return items.map((item) => {
    const date = getDate(item);
    const showDate = !date || !previous || previous.dayKey !== date.dayKey;
    const newMonth = !!date && (!previous || previous.monthKey !== date.monthKey);
    previous = date ?? previous;
    return { item, date, showDate, newMonth };
  });
}

// A month heading inside a ledger ("November 2026").
export function LedgerMonth({ label }: { label: string }) {
  const { colors } = useTheme();
  return (
    <View accessibilityRole="header" style={[styles.month, { borderBottomColor: colors.border }]}>
      <Text variant="label" tone="muted">
        {label}
      </Text>
    </View>
  );
}

const DAY_WIDTH = 40;

const styles = StyleSheet.create({
  container: { borderBottomWidth: StyleSheet.hairlineWidth * 2 },
  payment: { marginHorizontal: -Gutter, paddingHorizontal: Gutter },
  row: { flexDirection: 'row', alignItems: 'flex-start', gap: 14, paddingVertical: 13 },
  day: { width: DAY_WIDTH },
  hidden: { opacity: 0 },
  dayNumber: { fontSize: 20, lineHeight: 22 },
  dayMonth: { fontSize: 10, lineHeight: 14 },
  main: { flex: 1, gap: 2 },
  titleRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  shrink: { flexShrink: 1 },
  trailing: { alignItems: 'flex-end', gap: 2, maxWidth: '45%' },
  extra: { marginLeft: DAY_WIDTH + 14, paddingBottom: 13, gap: Spacing.two },
  month: { paddingTop: Spacing.three, paddingBottom: Spacing.two, borderBottomWidth: StyleSheet.hairlineWidth * 2 },
});
