import { Pressable, ScrollView, StyleSheet, View } from 'react-native';

import { Avatar } from '@/components/ui/avatar';
import { Text } from '@/components/ui/text';
import { useTheme } from '@/theme/theme-context';
import { Radius, Spacing } from '@/theme/tokens';

export type PickerPerson = {
  id: string;
  // What the row says ("You" for the viewer).
  label: string;
  // Whose initials the avatar shows (the viewer's real name rather than "You").
  avatarName?: string | null;
  guest?: boolean;
};

type Props = {
  label: string;
  people: PickerPerson[];
  value: string | null | undefined;
  onChange: (id: string) => void;
  testIDPrefix: string;
  error?: string;
};

// Pick one person by avatar: who paid, who an individual payment is with. Scrolls sideways for big groups.
export function PersonPicker({ label, people, value, onChange, testIDPrefix, error }: Props) {
  const { colors } = useTheme();
  return (
    <View style={styles.field}>
      <Text variant="label" tone="muted">
        {label}
      </Text>
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        accessibilityRole="radiogroup"
        contentContainerStyle={styles.row}>
        {people.map((person) => {
          const checked = person.id === value;
          return (
            <Pressable
              key={person.id}
              testID={`${testIDPrefix}${person.id}`}
              accessibilityRole="radio"
              accessibilityLabel={person.label}
              accessibilityState={{ checked }}
              onPress={() => onChange(person.id)}
              style={styles.person}>
              <View style={[styles.ring, { borderColor: checked ? colors.primary : 'transparent' }]}>
                <Avatar name={person.avatarName ?? person.label} size={48} guest={person.guest} />
              </View>
              <Text variant="caption" tone={checked ? 'default' : 'secondary'} numberOfLines={1} style={checked && styles.bold}>
                {person.label}
              </Text>
            </Pressable>
          );
        })}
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
  field: { gap: Spacing.two },
  row: { gap: Spacing.three, paddingVertical: Spacing.one },
  person: { width: 64, alignItems: 'center', gap: Spacing.one },
  ring: { borderWidth: 2.5, borderRadius: Radius.pill, padding: 2 },
  bold: { fontWeight: '700' },
});
