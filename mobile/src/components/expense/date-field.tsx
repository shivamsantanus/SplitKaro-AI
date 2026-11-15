import DatePickerDialog from '@expo/ui/community/datetime-picker';
import { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { Icon } from '@/components/ui/icon';
import { Text } from '@/components/ui/text';
import { useLanguage } from '@/i18n/language-context';
import { formatDate, localDateString, transactionDateBounds } from '@/lib/dates';
import { useTheme } from '@/theme/theme-context';
import { Radius, Spacing } from '@/theme/tokens';

type Props = {
  // A local calendar day; only its year, month and day are sent (API_CONTRACT §1.5).
  value: Date;
  onChange: (date: Date) => void;
  error?: string;
};

export function DateField({ value, onChange, error }: Props) {
  const { t } = useLanguage();
  const { colors } = useTheme();
  const [open, setOpen] = useState(false);
  const bounds = transactionDateBounds();
  const label = t('groupDetail.addExpenseModal.date');
  // Built from the local day, so the shown date is the one that will be sent.
  const shown = formatDate(`${localDateString(value)}T00:00:00Z`, t, { utc: true });

  return (
    <View style={styles.field}>
      <Text variant="label" tone="secondary">
        {label}
      </Text>
      <Pressable
        testID="expense-date"
        accessibilityRole="button"
        accessibilityLabel={`${label}, ${shown}`}
        onPress={() => setOpen(true)}
        style={[styles.button, { borderColor: error ? colors.danger : colors.border, backgroundColor: colors.surfaceSunken }]}>
        <Icon sf="calendar" md="calendar_today" size={18} />
        <Text>{shown}</Text>
      </Pressable>
      {error ? (
        <Text variant="caption" tone="danger">
          {error}
        </Text>
      ) : null}
      {open && (
        <DatePickerDialog
          value={value}
          mode="date"
          presentation="dialog"
          minimumDate={bounds.min}
          maximumDate={bounds.max}
          onValueChange={(_event, date) => {
            setOpen(false);
            onChange(date);
          }}
          onDismiss={() => setOpen(false)}
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  field: { gap: Spacing.two },
  button: {
    minHeight: 52,
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
    borderRadius: Radius.md,
    borderWidth: 1.5,
    paddingHorizontal: Spacing.three,
  },
});
