import { useMutation, useQueryClient } from '@tanstack/react-query';
import { router, Stack, useLocalSearchParams } from 'expo-router';
import { useHeaderHeight } from 'expo-router/react-navigation';
import { useState } from 'react';
import { Alert, KeyboardAvoidingView, StyleSheet, View } from 'react-native';

import { apiRequest } from '@/api/client';
import { errorMessage } from '@/api/error-message';
import type { GroupSummaryView, UpdateGroupResponse } from '@/api/types';
import { Banner } from '@/components/ui/banner';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { ErrorState } from '@/components/ui/error-state';
import { Input } from '@/components/ui/input';
import { Screen } from '@/components/ui/screen';
import { Skeleton } from '@/components/ui/skeleton';
import { Text } from '@/components/ui/text';
import { Toggle } from '@/components/ui/toggle';
import { useDeleteGroup, useUpdateGroup } from '@/hooks/mutations/use-group-admin-mutations';
import { useGroupSummary } from '@/hooks/queries/use-group-detail';
import { useMe } from '@/hooks/queries/use-me';
import { useOnline } from '@/hooks/use-online';
import { useLanguage } from '@/i18n/language-context';
import { NAME_MAX } from '@/lib/money';
import { invalidateAfter } from '@/query/invalidate';
import { Spacing } from '@/theme/tokens';

// /group-settings?groupId=: the web's settings sheet minus what lives elsewhere in the app (members, roles and
// leaving are on /group-members). Admins only for every change here. Simplify payments moved here in Phase 12.
export default function GroupSettingsScreen() {
  const params = useLocalSearchParams<{ groupId: string }>();
  const groupId = typeof params.groupId === 'string' ? params.groupId : '';
  const { t } = useLanguage();
  const headerHeight = useHeaderHeight();
  const me = useMe();
  const summary = useGroupSummary(groupId);

  if (!summary.data || summary.data.isSolo || !me.data) {
    return (
      <Screen>
        <Stack.Screen options={{ title: t('groupDetail.settingsModal.title') }} />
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

  return (
    <KeyboardAvoidingView style={styles.flex} behavior="padding" keyboardVerticalOffset={headerHeight}>
      <Screen testID="settings-screen" onRefresh={() => summary.refetch()}>
        <Stack.Screen options={{ title: t('groupDetail.settingsModal.title') }} />
        {!isAdmin && <Banner text={t('mobile.groupDetail.adminOnly')} testID="settings-admin-only" />}
        <RenameCard groupId={groupId} name={summary.data.name} isAdmin={isAdmin} />
        <SimplifyCard groupId={groupId} simplifyDebts={summary.data.simplifyDebts} isAdmin={isAdmin} />
        {isAdmin && <DangerCard groupId={groupId} summary={summary.data} onRefetch={() => void summary.refetch()} />}
      </Screen>
    </KeyboardAvoidingView>
  );
}

function RenameCard({ groupId, name, isAdmin }: { groupId: string; name: string; isAdmin: boolean }) {
  const { t } = useLanguage();
  const update = useUpdateGroup(groupId);
  const [value, setValue] = useState(name);
  const [saved, setSaved] = useState(false);
  // Android opens a long name scrolled to its end ("…re Flatmates"); pin the start until the field is used.
  const [touched, setTouched] = useState(false);
  const trimmed = value.trim();
  // The server ignores a blank name rather than refusing it, so the button is simply off for one.
  const unchanged = !trimmed || trimmed === name.trim();

  return (
    <Card>
      <Input
        testID="settings-name"
        label={t('groupDetail.settingsModal.groupName')}
        placeholder={t('groupDetail.settingsModal.groupNamePlaceholder')}
        value={value}
        selection={touched ? undefined : { start: 0 }}
        onFocus={() => setTouched(true)}
        onChangeText={(text) => {
          setValue(text);
          setSaved(false);
        }}
        maxLength={NAME_MAX}
        editable={isAdmin}
        error={update.isError ? errorMessage(update.error, t) : undefined}
        hint={saved ? t('mobile.settings.saved') : undefined}
      />
      {isAdmin && (
        <Button
          testID="settings-save-name"
          title={update.isPending ? t('groupDetail.settingsModal.saving') : t('groupDetail.settingsModal.save')}
          size="sm"
          loading={update.isPending}
          disabled={unchanged}
          onPress={() => {
            if (unchanged || update.isPending) return;
            update.mutate({ name: trimmed }, { onSuccess: () => setSaved(true) });
          }}
        />
      )}
    </Card>
  );
}

function SimplifyCard({ groupId, simplifyDebts, isAdmin }: { groupId: string; simplifyDebts: boolean; isAdmin: boolean }) {
  const { t } = useLanguage();
  const online = useOnline();
  const queryClient = useQueryClient();
  const update = useMutation({
    mutationFn: (next: boolean) =>
      apiRequest<UpdateGroupResponse>(`/api/groups/${encodeURIComponent(groupId)}`, { method: 'PUT', body: { simplifyDebts: next } }),
    // A refusal (409 FORMER_MEMBER_BALANCES) can mean the shown state is stale, so refetch either way.
    onSettled: () => invalidateAfter(queryClient, { type: 'groupUpdated', groupId }),
  });
  const value = update.isPending && update.variables !== undefined ? update.variables : simplifyDebts;

  return (
    <Card testID="group-simplify">
      <View style={styles.row}>
        <Text variant="bodyStrong" style={styles.flex}>
          {t('groupDetail.settingsModal.simplifyPayments')}
        </Text>
        <Toggle
          testID="group-simplify-switch"
          accessibilityLabel={t('groupDetail.settingsModal.simplifyPayments')}
          value={value}
          disabled={!isAdmin || !online}
          // Not disabled while saving, so it doesn't flash grey; a second tap mid-save is ignored instead.
          onValueChange={(next) => {
            if (!update.isPending) update.mutate(next);
          }}
        />
      </View>
      <Text variant="caption" tone="secondary">
        {t('groupDetail.settingsModal.simplifyDescription')}
      </Text>
      {update.isError && (
        <Text variant="caption" tone="danger" testID="group-simplify-error">
          {errorMessage(update.error, t)}
        </Text>
      )}
    </Card>
  );
}

function DangerCard({ groupId, summary, onRefetch }: { groupId: string; summary: GroupSummaryView; onRefetch: () => void }) {
  const { t } = useLanguage();
  const archive = useUpdateGroup(groupId);
  const remove = useDeleteGroup(groupId);
  const archived = summary.isArchived;

  const toggleArchive = () =>
    archive.mutate(
      { isArchived: !archived },
      { onError: (error) => Alert.alert(t('groupDetail.errors.archiveGroupTitle'), errorMessage(error, t)) },
    );

  const confirmDelete = () =>
    Alert.alert(t('groupDetail.settingsModal.deleteGroup'), t('mobile.settings.deleteMessage', { name: summary.name }), [
      { text: t('common.cancel'), style: 'cancel' },
      {
        text: t('common.delete'),
        style: 'destructive',
        onPress: () =>
          remove.mutate(undefined, {
            onSuccess: () => router.dismissTo('/groups'),
            onError: (error) => {
              // GROUP_UNSETTLED: the balances shown may be stale, so refresh them behind the message.
              onRefetch();
              Alert.alert(t('groupDetail.errors.deleteGroupTitle'), errorMessage(error, t));
            },
          }),
      },
    ]);

  return (
    <Card>
      <Text variant="label" tone="secondary">
        {t('groupDetail.settingsModal.heading')}
      </Text>
      <Text variant="caption" tone="secondary">
        {archived ? t('mobile.settings.unarchiveHint') : t('mobile.settings.archiveHint')}
      </Text>
      <Button
        testID="settings-archive"
        title={archived ? t('mobile.settings.unarchive') : t('groupDetail.settingsModal.archiveGroup')}
        variant="secondary"
        loading={archive.isPending}
        onPress={toggleArchive}
      />
      <View style={styles.gap} />
      <Text variant="caption" tone="secondary">
        {t('mobile.settings.deleteHint')}
      </Text>
      <Button
        testID="settings-delete"
        title={t('groupDetail.settingsModal.deleteGroup')}
        variant="danger"
        loading={remove.isPending}
        onPress={confirmDelete}
      />
    </Card>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  gap: { height: Spacing.two },
  row: { flexDirection: 'row', alignItems: 'center', gap: Spacing.three },
});
