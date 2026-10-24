import { router, Stack, useLocalSearchParams } from 'expo-router';
import { useHeaderHeight } from 'expo-router/react-navigation';
import { useState } from 'react';
import { Alert, KeyboardAvoidingView, StyleSheet, View } from 'react-native';

import { ApiError } from '@/api/client';
import { errorMessage } from '@/api/error-message';
import type { GroupMember, MemberBalance } from '@/api/types';
import { AmountText } from '@/components/ui/amount-text';
import { Avatar } from '@/components/ui/avatar';
import { Badge } from '@/components/ui/badge';
import { Banner } from '@/components/ui/banner';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { ErrorState } from '@/components/ui/error-state';
import { Input } from '@/components/ui/input';
import { Screen } from '@/components/ui/screen';
import { Skeleton } from '@/components/ui/skeleton';
import { Text } from '@/components/ui/text';
import { useRemoveMember, useSetMemberRole } from '@/hooks/mutations/use-group-admin-mutations';
import { useAddGuest, useAddMember, useLeaveGroup, useRecordSettlement } from '@/hooks/mutations/use-ledger-mutations';
import { useGroupSummary } from '@/hooks/queries/use-group-detail';
import { useMe } from '@/hooks/queries/use-me';
import { useMemberBalances } from '@/hooks/queries/use-member-balances';
import { useLanguage } from '@/i18n/language-context';
import type { Translate } from '@/i18n/translations';
import { NAME_MAX } from '@/lib/money';
import { Spacing } from '@/theme/tokens';

const failureText = (error: unknown, t: Translate) =>
  error instanceof ApiError && error.code === 'IDEMPOTENCY_KEY_REUSED' ? t('common.alreadySubmitted') : errorMessage(error, t);

// /group-members?groupId=: members and guests, adding people, and leaving the group.
export default function GroupMembersScreen() {
  const params = useLocalSearchParams<{ groupId: string }>();
  const groupId = typeof params.groupId === 'string' ? params.groupId : '';
  const { t } = useLanguage();
  const headerHeight = useHeaderHeight();
  const me = useMe();
  const summary = useGroupSummary(groupId);
  const leave = useLeaveGroup(groupId);
  const [openGuest, setOpenGuest] = useState<string | null>(null);

  const confirmLeave = () =>
    Alert.alert(t('groupDetail.settingsModal.leaveGroup'), t('mobile.members.leaveMessage'), [
      { text: t('common.cancel'), style: 'cancel' },
      {
        text: t('groupDetail.settingsModal.leaveGroup'),
        style: 'destructive',
        onPress: () => leave.mutate(undefined, { onSuccess: () => router.dismissTo('/groups') }),
      },
    ]);

  if (!summary.data || summary.data.isSolo || !me.data) {
    return (
      <Screen>
        <Stack.Screen options={{ title: t('mobile.members.title') }} />
        {summary.isError || me.isError ? (
          <ErrorState error={summary.error ?? me.error} onRetry={() => Promise.all([summary.refetch(), me.refetch()])} />
        ) : (
          <Skeleton height={240} />
        )}
      </Screen>
    );
  }

  const viewerId = me.data.id;
  const isAdmin = summary.data.members.some((member) => member.userId === viewerId && member.role === 'ADMIN');
  const archived = summary.data.isArchived;
  const members = [...summary.data.members].sort((a, b) => {
    if (a.user.isPlaceholder !== b.user.isPlaceholder) return a.user.isPlaceholder ? 1 : -1;
    return (a.user.name ?? '').localeCompare(b.user.name ?? '');
  });

  // Android draws edge to edge (RN 0.88): pad for the keyboard, or the guest field sits under it.
  return (
    <KeyboardAvoidingView style={styles.flex} behavior="padding" keyboardVerticalOffset={headerHeight}>
      <Screen testID="members-screen" onRefresh={() => summary.refetch()}>
        <Stack.Screen options={{ title: t('mobile.members.title') }} />
        <View style={styles.stack}>
          {archived && <Banner text={t('mobile.groupDetail.archived')} />}
          <Card>
            <Text variant="label" tone="secondary">
              {t('groupDetail.settingsModal.membersLabel', { count: members.length })}
            </Text>
            {members.map((member) => (
              <MemberRow
                key={member.userId}
                groupId={groupId}
                member={member}
                viewerId={viewerId}
                viewerIsAdmin={isAdmin}
                canManageGuest={isAdmin && member.user.isPlaceholder}
                open={openGuest === member.userId}
                onToggle={() => setOpenGuest((current) => (current === member.userId ? null : member.userId))}
              />
            ))}
          </Card>

          {!archived && <AddMemberCard groupId={groupId} />}
          {!archived && isAdmin && <AddGuestCard groupId={groupId} />}

          <Button
            testID="members-leave"
            title={t('groupDetail.settingsModal.leaveGroup')}
            variant="danger"
            loading={leave.isPending}
            onPress={confirmLeave}
          />
          {leave.isError ? (
            <Text variant="caption" tone="danger" testID="members-leave-error">
              {errorMessage(leave.error, t)}
            </Text>
          ) : null}
        </View>
      </Screen>
    </KeyboardAvoidingView>
  );
}

function MemberRow({
  groupId,
  member,
  viewerId,
  viewerIsAdmin,
  canManageGuest,
  open,
  onToggle,
}: {
  groupId: string;
  member: GroupMember;
  viewerId: string;
  viewerIsAdmin: boolean;
  canManageGuest: boolean;
  open: boolean;
  onToggle: () => void;
}) {
  const { t } = useLanguage();
  const name = member.user.name || t('groupDetail.someone');
  return (
    <View style={styles.member} testID={`member-${member.userId}`}>
      <View style={styles.row}>
        <Avatar name={member.user.name} size={32} guest={member.user.isPlaceholder} />
        <Text variant="bodyStrong" style={styles.flex} numberOfLines={1}>
          {member.userId === viewerId ? `${name} (${t('groupDetail.addExpenseModal.you')})` : name}
        </Text>
        {member.user.isPlaceholder ? (
          <Badge label={t('mobile.members.guest')} tone="warning" />
        ) : member.role === 'ADMIN' ? (
          <Badge label={t('mobile.members.admin')} tone="primary" />
        ) : null}
        {canManageGuest && (
          <Button
            testID={`member-guest-toggle-${member.userId}`}
            title={open ? t('common.close') : t('mobile.members.balances')}
            variant="ghost"
            size="sm"
            onPress={onToggle}
          />
        )}
      </View>
      {viewerIsAdmin && member.userId !== viewerId && <AdminActions groupId={groupId} member={member} name={name} />}
      {open && <GuestBalances groupId={groupId} guest={member} />}
    </View>
  );
}

// The web's settings sheet: admins promote a member who isn't a guest, and remove anyone but themselves once
// that person's balances are settled (the server checks; 400 MEMBER_UNSETTLED otherwise).
function AdminActions({ groupId, member, name }: { groupId: string; member: GroupMember; name: string }) {
  const { t } = useLanguage();
  const setRole = useSetMemberRole(groupId);
  const remove = useRemoveMember(groupId);
  const canPromote = member.role !== 'ADMIN' && !member.user.isPlaceholder;

  const confirmPromote = () =>
    Alert.alert(t('groupDetail.settingsModal.makeAdmin'), t('mobile.members.makeAdminMessage', { name }), [
      { text: t('common.cancel'), style: 'cancel' },
      {
        text: t('groupDetail.settingsModal.makeAdmin'),
        onPress: () =>
          setRole.mutate(
            { memberId: member.userId, role: 'ADMIN' },
            { onError: (error) => Alert.alert(t('groupDetail.errors.updateRoleTitle'), errorMessage(error, t)) },
          ),
      },
    ]);
  const confirmRemove = () =>
    Alert.alert(t('groupDetail.settingsModal.removeMember'), t('mobile.members.removeMessage', { name }), [
      { text: t('common.cancel'), style: 'cancel' },
      {
        text: t('groupDetail.settingsModal.removeMemberButton'),
        style: 'destructive',
        onPress: () =>
          remove.mutate(member.userId, {
            onError: (error) => Alert.alert(t('groupDetail.errors.removeMemberTitle'), errorMessage(error, t)),
          }),
      },
    ]);

  return (
    <View style={styles.adminActions}>
      {canPromote && (
        <Button
          testID={`member-make-admin-${member.userId}`}
          title={t('groupDetail.settingsModal.makeAdmin')}
          size="sm"
          variant="ghost"
          loading={setRole.isPending}
          onPress={confirmPromote}
        />
      )}
      <Button
        testID={`member-remove-${member.userId}`}
        title={t('common.remove')}
        size="sm"
        variant="dangerGhost"
        loading={remove.isPending}
        onPress={confirmRemove}
      />
    </View>
  );
}

// The web's Manage Guest: a guest can't sign in, so an admin records the guest's side of each payment (Q29).
function GuestBalances({ groupId, guest }: { groupId: string; guest: GroupMember }) {
  const { t } = useLanguage();
  const balances = useMemberBalances(groupId, guest.userId);
  if (balances.isError) return <ErrorState error={balances.error} onRetry={() => balances.refetch()} />;
  if (!balances.data) return <Skeleton height={56} />;
  if (balances.data.balances.length === 0) {
    return (
      <Text variant="caption" tone="secondary">
        {t('groupDetail.insights.allClear')}
      </Text>
    );
  }
  return (
    <View style={styles.balances}>
      {balances.data.balances.map((balance) => (
        <GuestBalanceRow key={balance.userId} groupId={groupId} guest={guest} balance={balance} />
      ))}
    </View>
  );
}

// Each row is its own submission, with its own idempotency key.
function GuestBalanceRow({ groupId, guest, balance }: { groupId: string; guest: GroupMember; balance: MemberBalance }) {
  const { t } = useLanguage();
  const record = useRecordSettlement(groupId);
  const guestName = guest.user.name || t('groupDetail.someone');
  const otherName = `${balance.name}${balance.isFormerMember ? ` ${t('groupDetail.formerMember')}` : ''}`;
  // amount > 0: the other person owes the guest, so they pay the guest.
  const owesGuest = balance.amount > 0;

  return (
    <View style={styles.balance} testID={`guest-balance-${balance.userId}`}>
      <View style={styles.row}>
        <Text variant="caption" style={styles.flex}>
          {owesGuest
            ? t('mobile.groupDetail.owesName', { from: otherName, to: guestName })
            : t('mobile.groupDetail.owesName', { from: guestName, to: otherName })}
        </Text>
        <AmountText amount={Math.abs(balance.amount)} variant="caption" />
        <Button
          testID={`guest-settle-${balance.userId}`}
          title={t('mobile.members.markSettled')}
          size="sm"
          variant="secondary"
          loading={record.isPending}
          onPress={() => {
            if (record.isPending) return;
            record.mutate({
              payerId: owesGuest ? balance.userId : guest.userId,
              receiverId: owesGuest ? guest.userId : balance.userId,
              amount: Math.abs(balance.amount),
            });
          }}
        />
      </View>
      {record.isError ? (
        <Text variant="caption" tone="danger">
          {failureText(record.error, t)}
        </Text>
      ) : null}
    </View>
  );
}

function AddMemberCard({ groupId }: { groupId: string }) {
  const { t } = useLanguage();
  const add = useAddMember(groupId);
  const [email, setEmail] = useState('');
  const [done, setDone] = useState(false);

  const submit = () => {
    const address = email.trim();
    if (!address || add.isPending) return;
    setDone(false);
    add.mutate(address, {
      onSuccess: () => {
        setEmail('');
        setDone(true);
      },
    });
  };

  return (
    <Card>
      <Text variant="bodyStrong">{t('groupDetail.addMemberModal.addByEmail')}</Text>
      <Input
        testID="members-add-email"
        placeholder={t('groupDetail.addMemberModal.emailPlaceholder')}
        keyboardType="email-address"
        autoCapitalize="none"
        autoCorrect={false}
        value={email}
        onChangeText={(text) => {
          setEmail(text);
          setDone(false);
        }}
        onSubmitEditing={submit}
        error={add.isError ? failureText(add.error, t) : undefined}
        hint={done ? t('mobile.members.added') : t('mobile.members.emailHint')}
      />
      <Button testID="members-add-submit" title={t('groupDetail.addMember')} size="sm" loading={add.isPending} onPress={submit} />
    </Card>
  );
}

function AddGuestCard({ groupId }: { groupId: string }) {
  const { t } = useLanguage();
  const add = useAddGuest(groupId);
  const [name, setName] = useState('');

  const submit = () => {
    const trimmed = name.trim();
    if (!trimmed || add.isPending) return;
    add.mutate(trimmed, { onSuccess: () => setName('') });
  };

  return (
    <Card>
      <Text variant="bodyStrong">{t('mobile.members.addGuest')}</Text>
      <Text variant="caption" tone="secondary">
        {t('mobile.members.guestHint')}
      </Text>
      <Input
        testID="members-add-guest"
        placeholder={t('mobile.expenseForm.guestPlaceholder')}
        value={name}
        onChangeText={setName}
        maxLength={NAME_MAX}
        onSubmitEditing={submit}
        error={add.isError ? failureText(add.error, t) : undefined}
      />
      <Button testID="members-add-guest-submit" title={t('mobile.members.addGuest')} size="sm" loading={add.isPending} onPress={submit} />
    </Card>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  stack: { gap: Spacing.three },
  member: { gap: Spacing.two, paddingVertical: Spacing.one },
  row: { flexDirection: 'row', alignItems: 'center', gap: Spacing.two },
  balances: { gap: Spacing.two, paddingLeft: Spacing.six },
  balance: { gap: Spacing.one },
  adminActions: { flexDirection: 'row', justifyContent: 'flex-end', gap: Spacing.two },
});
