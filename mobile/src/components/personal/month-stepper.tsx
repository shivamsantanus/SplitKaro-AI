import { Pressable, StyleSheet, View } from 'react-native';

import { Badge } from '@/components/ui/badge';
import { Card } from '@/components/ui/card';
import { Icon } from '@/components/ui/icon';
import { Text } from '@/components/ui/text';
import { Toggle } from '@/components/ui/toggle';
import { useLanguage } from '@/i18n/language-context';
import { formatMonthYear } from '@/lib/dates';
import { useTheme } from '@/theme/theme-context';
import { Radius, Spacing } from '@/theme/tokens';

export type MonthValue = { month: number; year: number };

export function currentMonth(now: Date = new Date()): MonthValue {
  return { month: now.getMonth() + 1, year: now.getFullYear() };
}

export function stepMonth({ month, year }: MonthValue, by: 1 | -1): MonthValue {
  const date = new Date(year, month - 1 + by, 1);
  return { month: date.getMonth() + 1, year: date.getFullYear() };
}

type StepperProps = {
  value: MonthValue;
  onChange: (value: MonthValue) => void;
  // On the ink header: no card, round translucent arrows, the month as the title.
  onInk?: boolean;
};

// The web's month stepper: it can't go past the device's current month, which carries a "current" badge.
export function MonthStepper({ value, onChange, onInk = false }: StepperProps) {
  const { t } = useLanguage();
  const { colors } = useTheme();
  const now = currentMonth();
  const isCurrent = value.month === now.month && value.year === now.year;
  const label = formatMonthYear(value.month, value.year, t);
  const iconColor = onInk ? colors.onInk : colors.textSecondary;
  const arrow = [styles.arrow, onInk && { backgroundColor: colors.inkTile }];

  const row = (
    <View style={styles.row}>
      <Pressable
        testID="month-prev"
        accessibilityRole="button"
        accessibilityLabel={t('mobile.personal.previousMonth')}
        hitSlop={8}
        style={arrow}
        onPress={() => onChange(stepMonth(value, -1))}>
        <Icon sf="chevron.left" md="chevron_left" size={22} color={iconColor} />
      </Pressable>
      <View style={styles.label}>
        <Text variant={onInk ? 'title' : 'bodyStrong'} tone={onInk ? 'onInk' : 'default'} testID="month-label" numberOfLines={1} adjustsFontSizeToFit>
          {label}
        </Text>
        {isCurrent && !onInk && <Badge label={t('common.current')} tone="primary" />}
      </View>
      <Pressable
        testID="month-next"
        accessibilityRole="button"
        accessibilityLabel={t('mobile.personal.nextMonth')}
        accessibilityState={{ disabled: isCurrent }}
        disabled={isCurrent}
        hitSlop={8}
        style={[arrow, isCurrent && styles.disabled]}
        onPress={() => onChange(stepMonth(value, 1))}>
        <Icon sf="chevron.right" md="chevron_right" size={22} color={iconColor} />
      </Pressable>
    </View>
  );

  return onInk ? row : <Card testID="month-stepper">{row}</Card>;
}

export function IncludeGroupSwitch({ value, onChange, onInk = false }: { value: boolean; onChange: (value: boolean) => void; onInk?: boolean }) {
  const { t } = useLanguage();
  const { colors } = useTheme();
  const row = (
    <View style={styles.row}>
      <Icon sf="person.2" md="group" size={18} color={onInk ? colors.onInkSecondary : colors.primaryText} />
      <Text variant="bodyStrong" tone={onInk ? 'onInk' : 'default'} style={styles.flex}>
        {t('personal.includeGroup.label')}
      </Text>
      <Toggle
        testID="include-group-switch"
        accessibilityLabel={t('personal.includeGroup.label')}
        value={value}
        onValueChange={onChange}
        onInk={onInk}
      />
    </View>
  );
  return onInk ? row : <Card>{row}</Card>;
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  row: { flexDirection: 'row', alignItems: 'center', gap: Spacing.two },
  arrow: { width: 44, height: 44, borderRadius: Radius.pill, alignItems: 'center', justifyContent: 'center' },
  label: { flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: Spacing.two },
  disabled: { opacity: 0.3 },
});
