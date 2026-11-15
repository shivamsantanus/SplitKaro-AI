import { router } from 'expo-router';
import { useHeaderHeight } from 'expo-router/react-navigation';
import { useRef, useState, type ReactNode } from 'react';
import { Alert, KeyboardAvoidingView, Pressable, ScrollView, StyleSheet, View, type ScrollViewInstance } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { ApiError, apiRequest } from '@/api/client';
import { errorMessage } from '@/api/error-message';
import type { FindUserResponse, Friend } from '@/api/types';
import { Avatar } from '@/components/ui/avatar';
import { Button } from '@/components/ui/button';
import { Icon } from '@/components/ui/icon';
import { Input } from '@/components/ui/input';
import { LinkButton } from '@/components/ui/link-button';
import { Screen } from '@/components/ui/screen';
import { Text } from '@/components/ui/text';
import { useAddPeopleToNewGroup, useCreateGroup } from '@/hooks/mutations/use-ledger-mutations';
import { useFriends } from '@/hooks/queries/use-friends';
import { useLanguage } from '@/i18n/language-context';
import { NAME_MAX } from '@/lib/money';
import { useTheme } from '@/theme/theme-context';
import { Gutter, Radius, Spacing } from '@/theme/tokens';

// The server takes at most 25 emails and 25 guest names per request.
const MAX_PER_KIND = 25;
const SUGGESTIONS = 6;
// The picked-people line above Create: one chip (32) plus breathing room, empty or full.
const STRIP_HEIGHT = 40;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// Someone picked to join: a friend or a looked-up account (added by email), or a guest (by name).
type Pick = { key: string; name: string; email?: string; guest?: true };

const lower = (value: string) => value.trim().toLocaleLowerCase();

// /new-group: name the group and, optionally, add people in the same step. The group is created first, then
// everyone picked is added; if that second step fails the group still opens, with a note to finish in Members.
export default function NewGroupScreen() {
  const { t } = useLanguage();
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const headerHeight = useHeaderHeight();
  const create = useCreateGroup();
  const addPeople = useAddPeopleToNewGroup();
  const [name, setName] = useState('');
  const [error, setError] = useState<string | undefined>();
  const [picks, setPicks] = useState<Pick[]>([]);
  // Create and add are two requests; a second tap between them must not create a second group.
  const submitting = useRef(false);

  const submit = () => {
    if (submitting.current) return;
    const trimmed = name.trim();
    if (!trimmed) {
      setError(t('apiErrors.fieldRequired', { field: t('apiErrors.fields.groupName') }));
      return;
    }
    setError(undefined);
    submitting.current = true;
    create.mutate(trimmed, {
      onSuccess: async (group) => {
        const open = () => router.replace({ pathname: '/group/[groupId]', params: { groupId: group.id } });
        const emails = picks.flatMap((pick) => (pick.email ? [pick.email] : []));
        const guests = picks.flatMap((pick) => (pick.guest ? [pick.name] : []));
        if (emails.length === 0 && guests.length === 0) return open();
        const failures = await addPeople.mutateAsync({ groupId: group.id, emails, guests });
        open();
        if (failures.length > 0) {
          Alert.alert(t('mobile.newGroup.partialTitle'), t('mobile.newGroup.partialMessage', { reason: errorMessage(failures[0], t) }), [
            { text: t('common.ok') },
            { text: t('mobile.members.title'), onPress: () => router.push({ pathname: '/group-members', params: { groupId: group.id } }) },
          ]);
        }
      },
      onError: (failure) => {
        submitting.current = false;
        setError(
          failure instanceof ApiError && failure.code === 'IDEMPOTENCY_KEY_REUSED' ? t('common.alreadySubmitted') : errorMessage(failure, t),
        );
      },
    });
  };

  const busy = create.isPending || addPeople.isPending;

  // The button is pinned under the scrolling form (above the keyboard): the friends list can be long.
  return (
    <KeyboardAvoidingView style={styles.flex} behavior="padding" keyboardVerticalOffset={headerHeight}>
      <Screen testID="new-group-screen" edges={[]} dismissKeyboardOnScroll>
        <View style={styles.form}>
          <Text variant="caption" tone="secondary">
            {t('mobile.newGroup.description')}
          </Text>
          <Input
            testID="new-group-name"
            label={t('createGroup.groupName')}
            placeholder={t('createGroup.groupNamePlaceholder')}
            value={name}
            onChangeText={setName}
            maxLength={NAME_MAX}
            showCount
            autoFocus
            returnKeyType="next"
            error={error}
          />
          <PeoplePicker picks={picks} onChange={setPicks} />
        </View>
      </Screen>
      <View
        style={[
          styles.footer,
          { backgroundColor: colors.background, borderTopColor: colors.border, paddingBottom: insets.bottom + Spacing.two },
        ]}>
        <PickedStrip picks={picks} onRemove={(key) => setPicks(picks.filter((pick) => pick.key !== key))} />
        <Button
          testID="new-group-submit"
          title={busy ? t('createGroup.creating') : t('createGroup.submit')}
          loading={busy}
          onPress={submit}
        />
      </View>
    </KeyboardAvoidingView>
  );
}

// Who's picked, in the pinned bar above Create: one line, newest first, that scrolls sideways. It is
// always there at a fixed height (a note while empty): a bar that grew on the first pick and shrank on the last
// resized the list above, hiding rows or leaving a gap at the bottom until the user scrolled.
function PickedStrip({ picks, onRemove }: { picks: Pick[]; onRemove: (key: string) => void }) {
  const { t } = useLanguage();
  const { colors } = useTheme();
  const scroller = useRef<ScrollViewInstance>(null);
  const count = useRef(picks.length);

  if (picks.length === 0) {
    return (
      <View style={[styles.strip, styles.stripEmpty]} testID="new-group-picked">
        <Text variant="caption" tone="muted" numberOfLines={1}>
          {t('mobile.newGroup.noneYet')}
        </Text>
      </View>
    );
  }
  return (
    <ScrollView
      ref={scroller}
      horizontal
      keyboardShouldPersistTaps="handled"
      showsHorizontalScrollIndicator={false}
      style={styles.strip}
      contentContainerStyle={styles.chips}
      onContentSizeChange={() => {
        // An add (always at the front) brings a scrolled line back to its start; a removal leaves it where it is.
        if (picks.length > count.current) scroller.current?.scrollTo({ x: 0, animated: true });
        count.current = picks.length;
      }}
      testID="new-group-picked">
      {picks.map((pick) => (
        <Pressable
          key={pick.key}
          testID={`new-group-pick-${pick.key}`}
          accessibilityRole="button"
          accessibilityLabel={`${t('common.remove')}: ${pick.name}${pick.guest ? `, ${t('mobile.members.guest')}` : ''}`}
          hitSlop={6}
          onPress={() => onRemove(pick.key)}
          style={[styles.chip, { backgroundColor: pick.guest ? colors.warningSoft : colors.primarySoft }]}>
          <Text variant="caption" tone={pick.guest ? 'warning' : 'primary'} numberOfLines={1} style={styles.chipLabel}>
            {pick.name}
          </Text>
          <Icon sf="xmark" md="close" size={14} color={pick.guest ? colors.warningStrong : colors.primaryText} />
        </Pressable>
      ))}
    </ScrollView>
  );
}

// One field for everything: it filters your friends, and offers "Add <email>" for an address (checked to belong to
// an account first, as the individual-payment form does) or "Add <name> as a guest" for someone without the app.
function PeoplePicker({ picks, onChange }: { picks: Pick[]; onChange: (next: Pick[]) => void }) {
  const { t } = useLanguage();
  const { colors } = useTheme();
  const friends = useFriends();
  const [query, setQuery] = useState('');
  const [showAll, setShowAll] = useState(false);
  const [lookingUp, setLookingUp] = useState(false);
  const [problem, setProblem] = useState<string | undefined>();

  const typed = query.trim();
  const needle = lower(typed);
  const list = friends.data ?? [];
  const matches = needle
    ? list.filter((friend) => lower(friend.name ?? '').includes(needle) || lower(friend.email).includes(needle))
    : list;
  const shown = needle || showAll ? matches : matches.slice(0, SUGGESTIONS);
  const accounts = picks.filter((pick) => pick.email).length;
  const guests = picks.filter((pick) => pick.guest).length;
  const isEmail = EMAIL.test(typed);
  // An address that is already a friend is picked through the friend's row, not looked up again.
  const friendWithEmail = isEmail ? list.find((friend) => lower(friend.email) === needle) : undefined;
  const offerEmail = isEmail && !friendWithEmail && !picks.some((pick) => pick.email === needle);
  const offerGuest = !!typed && !typed.includes('@') && !picks.some((pick) => pick.guest && lower(pick.name) === needle);

  const has = (key: string) => picks.some((pick) => pick.key === key);
  const remove = (key: string) => onChange(picks.filter((pick) => pick.key !== key));
  const add = (pick: Pick) => {
    if (pick.guest ? guests >= MAX_PER_KIND : accounts >= MAX_PER_KIND) {
      setProblem(t('mobile.newGroup.tooMany'));
      return;
    }
    setProblem(undefined);
    // Newest first: it lands at the start of the picked line, where the eye already is, with no scrolling.
    onChange([pick, ...picks]);
  };
  const toggleFriend = (friend: Friend) => {
    const key = `u:${friend.id}`;
    if (has(key)) remove(key);
    else {
      add({ key, name: friend.name || friend.email, email: lower(friend.email) });
      // A search has done its job once its person is picked; back to the suggestions for the next one.
      setQuery('');
    }
  };

  const addEmail = async () => {
    if (lookingUp) return;
    setLookingUp(true);
    setProblem(undefined);
    try {
      const user = await apiRequest<FindUserResponse>(`/api/users/find?email=${encodeURIComponent(needle)}`);
      // The lookup answers with the account, so someone already picked under another address isn't added twice.
      if (!has(`u:${user.id}`)) add({ key: `u:${user.id}`, name: user.name || needle, email: needle });
      setQuery('');
    } catch (failure) {
      setProblem(errorMessage(failure, t, { userLookup: true }));
    } finally {
      setLookingUp(false);
    }
  };

  const addGuest = () => {
    add({ key: `g:${needle}`, name: typed, guest: true });
    setQuery('');
  };

  return (
    <View style={styles.picker} testID="new-group-people">
      <View style={styles.headRow}>
        <Text variant="label" tone="secondary" style={styles.flex}>
          {t('mobile.newGroup.addPeople')}
        </Text>
        {picks.length > 0 && (
          <Text variant="caption" tone="secondary">
            {t('mobile.newGroup.selected', { count: picks.length })}
          </Text>
        )}
      </View>
      <Text variant="caption" tone="muted">
        {t('mobile.newGroup.addPeopleHint')}
      </Text>

      <Input
        testID="new-group-search"
        placeholder={t('mobile.newGroup.search')}
        value={query}
        onChangeText={(text) => {
          setQuery(text);
          setProblem(undefined);
        }}
        autoCapitalize="none"
        autoCorrect={false}
        onSubmitEditing={() => {
          if (offerEmail) void addEmail();
          else if (offerGuest && matches.length === 0) addGuest();
        }}
        error={problem}
      />

      {offerEmail && (
        <ActionRow
          testID="new-group-add-email"
          icon={<Icon sf="envelope" md="mail" size={20} color={colors.primaryText} />}
          label={t('mobile.newGroup.addEmail', { email: typed })}
          busy={lookingUp}
          onPress={() => void addEmail()}
        />
      )}
      {shown.map((friend) => {
        const picked = has(`u:${friend.id}`);
        const label = friend.name || friend.email;
        return (
          <Pressable
            key={friend.id}
            testID={`new-group-friend-${friend.id}`}
            accessibilityRole="checkbox"
            accessibilityLabel={label}
            accessibilityState={{ checked: picked }}
            onPress={() => toggleFriend(friend)}
            style={[styles.friend, { borderBottomColor: colors.border }]}>
            <Avatar name={friend.name} size={32} />
            <Text variant="body" numberOfLines={1} style={styles.flex}>
              {label}
            </Text>
            <Icon
              sf={picked ? 'checkmark.circle.fill' : 'circle'}
              md={picked ? 'check_circle' : 'radio_button_unchecked'}
              size={22}
              color={picked ? colors.primaryText : colors.textMuted}
            />
          </Pressable>
        );
      })}
      {/* After the friends: a search is usually for one of them. */}
      {offerGuest && (
        <ActionRow
          testID="new-group-add-guest"
          icon={<Icon sf="person.badge.plus" md="person_add" size={20} color={colors.warningStrong} />}
          label={t('mobile.newGroup.addGuest', { name: typed })}
          onPress={addGuest}
        />
      )}
      {!needle && !showAll && matches.length > SUGGESTIONS && (
        <LinkButton
          testID="new-group-show-all"
          title={t('mobile.newGroup.showAll', { count: matches.length })}
          onPress={() => setShowAll(true)}
        />
      )}
    </View>
  );
}

function ActionRow({
  icon,
  label,
  onPress,
  busy = false,
  testID,
}: {
  icon: ReactNode;
  label: string;
  onPress: () => void;
  busy?: boolean;
  testID: string;
}) {
  const { colors } = useTheme();
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ busy }}
      disabled={busy}
      onPress={onPress}
      style={[styles.friend, { borderBottomColor: colors.border }, busy && styles.dimmed]}>
      <View style={[styles.actionIcon, { backgroundColor: colors.surfaceSunken }]}>{icon}</View>
      <Text variant="bodyStrong" numberOfLines={2} style={styles.flex}>
        {label}
      </Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  form: { gap: Spacing.three },
  footer: { paddingHorizontal: Gutter, paddingTop: Spacing.two, borderTopWidth: StyleSheet.hairlineWidth * 2 },
  picker: { gap: Spacing.two },
  // Tall enough for the "3 selected" caption, so it appearing doesn't nudge the form down.
  headRow: { flexDirection: 'row', alignItems: 'center', minHeight: 22 },
  strip: { flexGrow: 0, height: STRIP_HEIGHT, marginHorizontal: -Gutter, marginBottom: Spacing.two },
  stripEmpty: { justifyContent: 'center', paddingHorizontal: Gutter },
  chips: { flexDirection: 'row', alignItems: 'center', gap: Spacing.two, paddingHorizontal: Gutter },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.one,
    paddingLeft: Spacing.three,
    paddingRight: Spacing.two,
    minHeight: 32,
    borderRadius: Radius.pill,
    maxWidth: 200,
  },
  chipLabel: { flexShrink: 1, fontWeight: '600' },
  friend: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.three,
    minHeight: 52,
    borderBottomWidth: StyleSheet.hairlineWidth * 2,
  },
  actionIcon: { width: 32, height: 32, borderRadius: Radius.pill, alignItems: 'center', justifyContent: 'center' },
  dimmed: { opacity: 0.5 },
});
