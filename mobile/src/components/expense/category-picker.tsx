import { ScrollView, StyleSheet, View } from 'react-native';

import type { ExpenseCategory } from '@/api/types';
import { Chip } from '@/components/ui/chip';
import { Text } from '@/components/ui/text';
import { useLanguage } from '@/i18n/language-context';
import { EXPENSE_CATEGORIES } from '@/lib/categories';
import { Spacing } from '@/theme/tokens';

type Props = {
  value: ExpenseCategory;
  onChange: (category: ExpenseCategory) => void;
  error?: string;
};

export function CategoryPicker({ value, onChange, error }: Props) {
  const { t } = useLanguage();
  return (
    <View style={styles.field}>
      <Text variant="label" tone="secondary">
        {t('groupDetail.addExpenseModal.category')}
      </Text>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.row} keyboardShouldPersistTaps="handled">
        {EXPENSE_CATEGORIES.map((category) => (
          <Chip
            key={category.value}
            testID={`expense-category-${category.value}`}
            label={t(category.labelKey)}
            selected={category.value === value}
            onPress={() => onChange(category.value)}
          />
        ))}
      </ScrollView>
      {error ? (
        <Text variant="caption" tone="danger">
          {error}
        </Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  field: { gap: Spacing.one },
  row: { gap: Spacing.two },
});
