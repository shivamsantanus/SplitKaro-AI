import { Pressable, StyleSheet, Switch, View } from 'react-native';

import { Badge } from '@/components/ui/badge';
import { Card } from '@/components/ui/card';
import { Icon } from '@/components/ui/icon';
import { Text } from '@/components/ui/text';
import { useLanguage } from '@/i18n/language-context';
import { formatMonthYear } from '@/lib/dates';
import { useTheme } from '@/theme/theme-context';
import { Spacing } from '@/theme/tokens';

export type MonthValue = { month: number; year: number };

export function currentMonth(now: Date = new Date()): MonthValue {
  return { month: now.getMonth() + 1, year: now.getFullYear() };
}

export function stepMonth({ month, year }: MonthValue, by: 1 | -1): MonthValue {
  const date = new Date(year, month - 1 + by, 1);
  return { month: date.getMonth() + 1, year: date.getFullYear() };
}

// The web's month stepper: it can't go past the device's current month, which carries a "current" badge.
export function MonthStepper({ value, onChange }: { value: MonthValue; onChange: (value: MonthValue) => void }) {
  const { t } = useLanguage();
  const { colors } = useTheme();
  const now = currentMonth();
  const isCurrent = value.month === now.month && value.year === now.year;
  const label = formatMonthYear(value.month, value.year, t);

  return (
    <Card testID="month-stepper">
      <View style={styles.row}>
        <Pressable
          testID="month-prev"
          accessibilityRole="button"
          accessibilityLabel={t('mobile.personal.previousMonth')}
          hitSlop={8}
          onPress={() => onChange(stepMonth(value, -1))}>
          <Icon sf="chevron.left" md="chevron_left" size={22} color={colors.textSecondary} />
        </Pressable>
        <View style={styles.label}>
          <Text variant="bodyStrong" testID="month-label">
            {label}
          </Text>
          {isCurrent && <Badge label={t('common.current')} tone="primary" />}
        </View>
        <Pressable
          testID="month-next"
          accessibilityRole="button"
          accessibilityLabel={t('mobile.personal.nextMonth')}
          accessibilityState={{ disabled: isCurrent }}
          disabled={isCurrent}
          hitSlop={8}
          style={isCurrent && styles.disabled}
          onPress={() => onChange(stepMonth(value, 1))}>
          <Icon sf="chevron.right" md="chevron_right" size={22} color={colors.textSecondary} />
        </Pressable>
      </View>
    </Card>
  );
}

export function IncludeGroupSwitch({ value, onChange }: { value: boolean; onChange: (value: boolean) => void }) {
  const { t } = useLanguage();
  const { colors } = useTheme();
  return (
    <Card>
      <View style={styles.row}>
        <Icon sf="person.2" md="group" size={18} color={colors.primaryText} />
        <Text variant="bodyStrong" style={styles.flex}>
          {t('personal.includeGroup.label')}
        </Text>
        <Switch
          testID="include-group-switch"
          accessibilityLabel={t('personal.includeGroup.label')}
          value={value}
          onValueChange={onChange}
          trackColor={{ false: colors.borderStrong, true: colors.primary }}
          thumbColor={value ? colors.onPrimary : colors.textMuted}
        />
      </View>
    </Card>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  row: { flexDirection: 'row', alignItems: 'center', gap: Spacing.two },
  label: { flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: Spacing.two },
  disabled: { opacity: 0.3 },
});
