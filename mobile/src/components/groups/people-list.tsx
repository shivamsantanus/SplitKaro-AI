import { router } from 'expo-router';
import { useMemo, useState, type ReactElement } from 'react';
import { FlatList, Pressable, StyleSheet, View, type RefreshControlProps } from 'react-native';

import type { GroupSummary } from '@/api/types';
import { Avatar } from '@/components/ui/avatar';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { Icon } from '@/components/ui/icon';
import { Input } from '@/components/ui/input';
import { ListItem } from '@/components/ui/list-item';
import { Skeleton } from '@/components/ui/skeleton';
import { Text } from '@/components/ui/text';
import { SOLO_GROUP_ID } from '@/hooks/mutations/use-ledger-mutations';
import { useFriends } from '@/hooks/queries/use-friends';
import { useLanguage } from '@/i18n/language-context';
import { formatCurrency, isSettled, roundCurrencyAmount } from '@/lib/currency';
import { useTheme } from '@/theme/theme-context';
import { Radius, Spacing } from '@/theme/tokens';

type Person = {
  userId: string;
  name: string;
  total: number;
  solo: number;
  groups: { groupId: string; groupName: string; amount: number }[];
};

type Props = {
  // The list the Groups segment shows (archived ones when that toggle is on), as the web does.
  groups: GroupSummary[] | undefined;
  viewerId: string;
  viewerName: string;
  header: ReactElement;
  refreshControl: ReactElement<RefreshControlProps>;
};

// The web's People segment: every group's `debts` summed per person, with a chip per place the balance lives.
function buildPeople(groups: GroupSummary[], someone: string): Person[] {
  const people = new Map<string, Person>();
  for (const group of groups) {
    for (const debt of group.debts) {
      const person = people.get(debt.userId) ?? { userId: debt.userId, name: debt.name || someone, total: 0, solo: 0, groups: [] };
      person.total += debt.amount;
      if (group.isSolo) person.solo += debt.amount;
      else person.groups.push({ groupId: group.id, groupName: group.name, amount: debt.amount });
      people.set(debt.userId, person);
    }
  }
  return [...people.values()]
    .map((person) => ({ ...person, total: roundCurrencyAmount(person.total), solo: roundCurrencyAmount(person.solo) }))
    .filter((person) => !isSettled(person.total));
}

const signed = (amount: number) => `${amount > 0 ? '+' : '−'}${formatCurrency(Math.abs(amount))}`;

export function PeopleList({ groups, viewerId, viewerName, header, refreshControl }: Props) {
  const { t } = useLanguage();
  const { colors } = useTheme();
  const people = useMemo(() => buildPeople(groups ?? [], t('groupDetail.someone')), [groups, t]);
  const newPayment = () => router.push({ pathname: '/expense', params: { groupId: SOLO_GROUP_ID } });

  const empty = groups ? (
    <EmptyState
      icon={<Icon sf="person" md="person" size={32} color={colors.textMuted} />}
      title={t('groups.people.allSettled')}
      description={t('groups.people.allSettledDescription')}
      action={{ label: t('groups.people.inviteFriend'), onPress: newPayment }}
      testID="people-empty"
    />
  ) : (
    <Skeleton height={120} radius={Radius.card} />
  );

  return (
    <FlatList
      data={people}
      keyExtractor={(person) => person.userId}
      renderItem={({ item }) => <PersonCard person={item} viewerId={viewerId} viewerName={viewerName} />}
      ListHeaderComponent={header}
      ListEmptyComponent={empty}
      ListFooterComponent={<FriendsSection />}
      ItemSeparatorComponent={Separator}
      contentContainerStyle={styles.content}
      keyboardShouldPersistTaps="handled"
      refreshControl={refreshControl}
      testID="people-list"
    />
  );
}

function Separator() {
  return <View style={styles.separator} />;
}

function PersonCard({ person, viewerId, viewerName }: { person: Person; viewerId: string; viewerName: string }) {
  const { t } = useLanguage();
  const owesYou = person.total > 0;

  // Payments are recorded by their payer or receiver (Q29), which is always you here: they pay you when they owe.
  const settleSolo = () =>
    router.push({
      pathname: '/settle',
      params: {
        groupId: SOLO_GROUP_ID,
        payerId: person.solo > 0 ? person.userId : viewerId,
        receiverId: person.solo > 0 ? viewerId : person.userId,
        payerName: person.solo > 0 ? person.name : viewerName,
        receiverName: person.solo > 0 ? viewerName : person.name,
        amount: String(Math.abs(person.solo)),
      },
    });

  return (
    <Card testID={`person-${person.userId}`}>
      <View style={styles.row}>
        <Avatar name={person.name} size={40} />
        <View style={styles.flex}>
          <Text variant="bodyStrong" numberOfLines={1}>
            {person.name}
          </Text>
          <Text variant="heading" tone={owesYou ? 'positive' : 'negative'}>
            {signed(person.total)}
          </Text>
          <Text variant="caption" tone="secondary">
            {`${owesYou ? t('groups.people.owesYou') : t('groups.people.youOwe')} · ${t('mobile.people.total')}`}
          </Text>
        </View>
      </View>
      <View style={styles.chips}>
        {!isSettled(person.solo) && (
          <BalanceChip
            amount={person.solo}
            label={t('mobile.people.individualSettle')}
            onPress={settleSolo}
            testID={`person-solo-${person.userId}`}
          />
        )}
        {person.groups
          .filter((entry) => !isSettled(entry.amount))
          .map((entry) => (
            <BalanceChip
              key={entry.groupId}
              amount={entry.amount}
              label={t('mobile.people.goToGroup', { group: entry.groupName })}
              onPress={() => router.push({ pathname: '/group/[groupId]', params: { groupId: entry.groupId } })}
              testID={`person-group-${person.userId}-${entry.groupId}`}
            />
          ))}
      </View>
    </Card>
  );
}

function BalanceChip({ amount, label, onPress, testID }: { amount: number; label: string; onPress: () => void; testID: string }) {
  const { colors } = useTheme();
  const positive = amount > 0;
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={`${signed(amount)}, ${label}`}
      onPress={onPress}
      style={[styles.chip, { backgroundColor: positive ? colors.positiveSoft : colors.negativeSoft }]}>
      <Text variant="caption" tone={positive ? 'positive' : 'negative'} style={styles.chipAmount}>
        {signed(amount)}
      </Text>
      <Text variant="caption" tone={positive ? 'positive' : 'negative'} numberOfLines={1} style={styles.chipLabel}>
        {label}
      </Text>
    </Pressable>
  );
}

// Everyone you share a group or a payment with (/api/friends), filtered by name on the device.
function FriendsSection() {
  const { t } = useLanguage();
  const friends = useFriends();
  const [query, setQuery] = useState('');
  const needle = query.trim().toLocaleLowerCase();
  const shown = (friends.data ?? []).filter((friend) => !needle || (friend.name ?? '').toLocaleLowerCase().includes(needle));

  if (!friends.data || friends.data.length === 0) return null;
  return (
    <View style={styles.friends} testID="friends-section">
      <Text variant="label" tone="secondary">
        {t('mobile.people.friends', { count: friends.data.length })}
      </Text>
      <Input
        testID="friends-search"
        placeholder={t('mobile.people.searchPlaceholder')}
        value={query}
        onChangeText={setQuery}
        autoCorrect={false}
      />
      {shown.length === 0 ? (
        <Text variant="caption" tone="secondary">
          {t('mobile.people.noMatch')}
        </Text>
      ) : (
        shown.map((friend) => (
          <ListItem
            key={friend.id}
            testID={`friend-${friend.id}`}
            title={friend.name || t('groupDetail.someone')}
            leading={<Avatar name={friend.name} size={32} />}
            trailing={
              <Button
                title={t('mobile.people.addPayment')}
                size="sm"
                variant="ghost"
                onPress={() =>
                  router.push({
                    pathname: '/expense',
                    params: { groupId: SOLO_GROUP_ID, friendId: friend.id, friendName: friend.name ?? '' },
                  })
                }
              />
            }
          />
        ))
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  content: { padding: Spacing.three, paddingBottom: Spacing.six, flexGrow: 1 },
  separator: { height: Spacing.two },
  row: { flexDirection: 'row', alignItems: 'center', gap: Spacing.three },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.two },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.one,
    paddingHorizontal: Spacing.two,
    paddingVertical: Spacing.one,
    borderRadius: Radius.md,
    maxWidth: '100%',
  },
  chipAmount: { fontWeight: '800' },
  chipLabel: { flexShrink: 1 },
  friends: { marginTop: Spacing.four, gap: Spacing.two },
});
