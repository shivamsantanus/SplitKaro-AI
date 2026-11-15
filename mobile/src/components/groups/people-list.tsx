import { router } from 'expo-router';
import { useMemo, useState, type ReactElement } from 'react';
import { FlatList, Pressable, StyleSheet, View, type RefreshControlProps } from 'react-native';

import type { GroupSummary } from '@/api/types';
import { AmountText } from '@/components/ui/amount-text';
import { Avatar } from '@/components/ui/avatar';
import { EmptyState } from '@/components/ui/empty-state';
import { Icon } from '@/components/ui/icon';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { Text } from '@/components/ui/text';
import { SOLO_GROUP_ID } from '@/hooks/mutations/use-ledger-mutations';
import { useFriends } from '@/hooks/queries/use-friends';
import { useLanguage } from '@/i18n/language-context';
import { formatCurrency, isSettled, roundCurrencyAmount } from '@/lib/currency';
import { useTheme } from '@/theme/theme-context';
import { Gutter, Radius, Spacing } from '@/theme/tokens';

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

// The web's People segment: every group's `debts` summed per person, with each place the balance lives.
// Biggest balances (either direction) first.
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
    .filter((person) => !isSettled(person.total))
    .sort((a, b) => Math.abs(b.total) - Math.abs(a.total));
}

export function PeopleList({ groups, viewerId, viewerName, header, refreshControl }: Props) {
  const { t } = useLanguage();
  const { colors } = useTheme();
  const people = useMemo(() => buildPeople(groups ?? [], t('groupDetail.someone')), [groups, t]);
  const newPayment = () => router.push({ pathname: '/expense', params: { groupId: SOLO_GROUP_ID } });

  const empty = (
    <View style={styles.gutter}>
      {groups ? (
        <EmptyState
          icon={<Icon sf="person" md="person" size={32} color={colors.textMuted} />}
          title={t('groups.people.allSettled')}
          description={t('groups.people.allSettledDescription')}
          action={{ label: t('groups.people.inviteFriend'), onPress: newPayment }}
          testID="people-empty"
        />
      ) : (
        <Skeleton height={120} radius={Radius.card} />
      )}
    </View>
  );

  return (
    <FlatList
      data={people}
      keyExtractor={(person) => person.userId}
      renderItem={({ item }) => (
        <View style={styles.gutter}>
          <PersonRow person={item} viewerId={viewerId} viewerName={viewerName} />
        </View>
      )}
      ListHeaderComponent={header}
      ListEmptyComponent={empty}
      ListFooterComponent={
        <View style={styles.gutter}>
          <FriendsSection />
        </View>
      }
      contentContainerStyle={styles.content}
      keyboardShouldPersistTaps="handled"
      refreshControl={refreshControl}
      testID="people-list"
    />
  );
}

// One line per person (net across everything you share, where it comes from); tap for the per-place
// breakdown, each line of which opens its group or settles the individual balance.
function PersonRow({ person, viewerId, viewerName }: { person: Person; viewerId: string; viewerName: string }) {
  const { t } = useLanguage();
  const { colors } = useTheme();
  const [open, setOpen] = useState(false);
  const owesYou = person.total > 0;
  const note = owesYou ? t('groups.people.owesYou') : t('groups.people.youOwe');
  const soloLabel = t('groups.activity.individualPayment');
  const places = person.groups.filter((entry) => !isSettled(entry.amount));
  const hasSolo = !isSettled(person.solo);
  const placeNames = [...(hasSolo ? [soloLabel] : []), ...places.map((entry) => entry.groupName)];
  const where = placeNames.join(', ');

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
    <View testID={`person-${person.userId}`} style={[styles.person, { borderBottomColor: colors.border }]}>
      <Pressable
        testID={`person-toggle-${person.userId}`}
        accessibilityRole="button"
        accessibilityLabel={`${person.name}, ${note}, ${formatCurrency(Math.abs(person.total))}, ${where}`}
        accessibilityState={{ expanded: open }}
        onPress={() => setOpen((value) => !value)}
        style={styles.row}>
        <Avatar name={person.name} size={40} />
        <View style={styles.flex}>
          <Text variant="bodyStrong" numberOfLines={1}>
            {person.name}
          </Text>
          {/* The first place, cut if long, and "+2" for the rest, which is never cut. */}
          <View style={styles.whereRow}>
            <Text variant="caption" tone="secondary" numberOfLines={1} style={styles.shrink}>
              {placeNames[0]}
            </Text>
            {placeNames.length > 1 && (
              <Text variant="caption" tone="secondary" style={styles.bold}>
                {`+${placeNames.length - 1}`}
              </Text>
            )}
          </View>
        </View>
        <View style={styles.trailing}>
          <AmountText amount={person.total} tone="balance" signed variant="bodyStrong" style={styles.bold} />
          <Text variant="caption" tone="muted">
            {note}
          </Text>
        </View>
        <Icon sf={open ? 'chevron.up' : 'chevron.down'} md={open ? 'expand_less' : 'expand_more'} size={20} color={colors.textMuted} />
      </Pressable>
      {open && (
        <View style={styles.places}>
          {hasSolo && (
            <PlaceRow label={soloLabel} amount={person.solo} action={t('groups.people.settle')} onPress={settleSolo} testID={`person-solo-${person.userId}`} />
          )}
          {places.map((entry) => (
            <PlaceRow
              key={entry.groupId}
              label={entry.groupName}
              amount={entry.amount}
              onPress={() => router.push({ pathname: '/group/[groupId]', params: { groupId: entry.groupId } })}
              testID={`person-group-${person.userId}-${entry.groupId}`}
            />
          ))}
        </View>
      )}
    </View>
  );
}

// A place a balance lives: a group (opens it) or individual payments (settles them, `action` says so).
function PlaceRow({ label, amount, action, onPress, testID }: { label: string; amount: number; action?: string; onPress: () => void; testID: string }) {
  const { colors } = useTheme();
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={`${label}, ${formatCurrency(Math.abs(amount))}${action ? `, ${action}` : ''}`}
      onPress={onPress}
      style={styles.place}>
      <Text variant="caption" tone="secondary" numberOfLines={1} style={styles.flex}>
        {label}
      </Text>
      <AmountText amount={amount} tone="balance" signed variant="caption" style={styles.bold} />
      {action ? (
        <Text variant="caption" tone="primary" style={styles.bold}>
          {action}
        </Text>
      ) : (
        <Icon sf="chevron.right" md="chevron_right" size={16} color={colors.textMuted} />
      )}
    </Pressable>
  );
}

// Everyone you share a group or a payment with (/api/friends), filtered by name on the device. Folded by
// default: it repeats people from the balances above and is only needed to start an individual payment.
function FriendsSection() {
  const { t } = useLanguage();
  const { colors } = useTheme();
  const friends = useFriends();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const needle = query.trim().toLocaleLowerCase();
  const shown = (friends.data ?? []).filter((friend) => !needle || (friend.name ?? '').toLocaleLowerCase().includes(needle));

  if (!friends.data || friends.data.length === 0) return null;
  const title = t('mobile.people.friends', { count: friends.data.length });
  return (
    <View style={styles.friends} testID="friends-section">
      <Pressable
        testID="friends-toggle"
        accessibilityRole="button"
        accessibilityLabel={title}
        accessibilityState={{ expanded: open }}
        onPress={() => setOpen((value) => !value)}
        style={styles.friendsHead}>
        <Text variant="label" tone="secondary" style={styles.flex}>
          {title}
        </Text>
        <Icon sf={open ? 'chevron.up' : 'chevron.down'} md={open ? 'expand_less' : 'expand_more'} size={20} color={colors.textMuted} />
      </Pressable>
      {open && (
        <>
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
            shown.map((friend) => {
              const name = friend.name || t('groupDetail.someone');
              return (
                <Pressable
                  key={friend.id}
                  testID={`friend-${friend.id}`}
                  accessibilityRole="button"
                  accessibilityLabel={`${t('mobile.people.addPayment')}: ${name}`}
                  onPress={() =>
                    router.push({
                      pathname: '/expense',
                      params: { groupId: SOLO_GROUP_ID, friendId: friend.id, friendName: friend.name ?? '' },
                    })
                  }
                  style={[styles.friend, { borderBottomColor: colors.border }]}>
                  <Avatar name={friend.name} size={32} />
                  <Text variant="body" numberOfLines={1} style={styles.flex}>
                    {name}
                  </Text>
                  <Icon sf="plus.circle" md="add_circle" size={22} color={colors.primaryText} />
                </Pressable>
              );
            })
          )}
        </>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  content: { paddingBottom: Spacing.six, flexGrow: 1 },
  gutter: { paddingHorizontal: Gutter },
  person: { gap: Spacing.two, paddingVertical: 12, borderBottomWidth: StyleSheet.hairlineWidth * 2 },
  row: { flexDirection: 'row', alignItems: 'center', gap: Spacing.three, minHeight: 48 },
  trailing: { alignItems: 'flex-end' },
  bold: { fontWeight: '700' },
  // Indented under the name (avatar 40 + gap 16).
  places: { marginLeft: 56 },
  place: { flexDirection: 'row', alignItems: 'center', gap: Spacing.two, minHeight: 40 },
  whereRow: { flexDirection: 'row', alignItems: 'center', gap: Spacing.one },
  shrink: { flexShrink: 1 },
  friends: { marginTop: Spacing.three, gap: Spacing.two },
  friendsHead: { flexDirection: 'row', alignItems: 'center', minHeight: 48 },
  friend: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.three,
    minHeight: 52,
    borderBottomWidth: StyleSheet.hairlineWidth * 2,
  },
});
