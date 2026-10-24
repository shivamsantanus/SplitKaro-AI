import { useQueryClient, type InfiniteData } from '@tanstack/react-query';
import { Stack, useLocalSearchParams } from 'expo-router';
import { useHeaderHeight } from 'expo-router/react-navigation';
import { useState } from 'react';
import { KeyboardAvoidingView, StyleSheet } from 'react-native';

import type { GroupFeedItem, GroupFeedPage, SoloFeedItem } from '@/api/types';
import { GroupExpenseForm } from '@/components/expense/group-expense-form';
import { SoloExpenseForm } from '@/components/expense/solo-expense-form';
import { Banner } from '@/components/ui/banner';
import { ErrorState } from '@/components/ui/error-state';
import { Screen } from '@/components/ui/screen';
import { Skeleton } from '@/components/ui/skeleton';
import { SOLO_GROUP_ID } from '@/hooks/mutations/use-ledger-mutations';
import { useGroupSummary } from '@/hooks/queries/use-group-detail';
import { useMe } from '@/hooks/queries/use-me';
import { useLanguage } from '@/i18n/language-context';
import { queryKeys } from '@/query/query-keys';

// /expense?groupId=<id|solo-transactions>[&expenseId=<id>][&friendId&friendName]: add, or edit a row already loaded in
// the group's feed; friendId preselects who an individual payment is with.
export default function ExpenseScreen() {
  const params = useLocalSearchParams<{ groupId: string; expenseId?: string; friendId?: string; friendName?: string }>();
  const groupId = typeof params.groupId === 'string' ? params.groupId : '';
  const expenseId = typeof params.expenseId === 'string' ? params.expenseId : undefined;
  const initialPerson =
    typeof params.friendId === 'string' && params.friendId
      ? { id: params.friendId, name: typeof params.friendName === 'string' ? params.friendName || null : null, guest: false }
      : undefined;
  const { t } = useLanguage();
  const headerHeight = useHeaderHeight();
  const queryClient = useQueryClient();
  const me = useMe();
  const solo = groupId === SOLO_GROUP_ID;

  // Read once: a background refetch must not swap the row under a form the user is editing.
  const [existing] = useState(() => {
    if (!expenseId) return undefined;
    const feed = queryClient.getQueryData<InfiniteData<GroupFeedPage>>(queryKeys.groupFeed(groupId));
    const item = feed?.pages.flatMap((page) => page.items).find((row) => row.kind === 'expense' && row.id === expenseId);
    return item as Extract<GroupFeedItem | SoloFeedItem, { kind: 'expense' }> | undefined;
  });

  const title = expenseId
    ? t('mobile.expenseForm.editTitle')
    : solo
      ? t('soloExpenseModal.title')
      : t('groupDetail.addExpenseModal.title');

  // Android draws edge to edge (RN 0.88), so the window no longer shrinks for the keyboard: pad on both platforms,
  // offset by the stack header the view sits under.
  return (
    <KeyboardAvoidingView style={styles.flex} behavior="padding" keyboardVerticalOffset={headerHeight}>
      <Stack.Screen options={{ title }} />
      <Screen testID="expense-screen">
        {expenseId && !existing ? (
          <Banner text={t('apiErrors.expenseNotFound')} testID="expense-not-found" />
        ) : existing && !existing.canManage ? (
          <Banner text={t('apiErrors.expenseNotYours')} testID="expense-not-editable" />
        ) : !me.data ? (
          me.isError ? <ErrorState error={me.error} onRetry={() => me.refetch()} /> : <Skeleton height={240} />
        ) : solo ? (
          <SoloExpenseForm
            viewerId={me.data.id}
            existing={existing as Extract<SoloFeedItem, { kind: 'expense' }> | undefined}
            initialPerson={initialPerson}
          />
        ) : (
          <GroupForm groupId={groupId} viewerId={me.data.id} existing={existing as Extract<GroupFeedItem, { kind: 'expense' }> | undefined} />
        )}
      </Screen>
    </KeyboardAvoidingView>
  );
}

function GroupForm({
  groupId,
  viewerId,
  existing,
}: {
  groupId: string;
  viewerId: string;
  existing?: Extract<GroupFeedItem, { kind: 'expense' }>;
}) {
  const summary = useGroupSummary(groupId);
  if (!summary.data || summary.data.isSolo) {
    return summary.isError ? <ErrorState error={summary.error} onRetry={() => summary.refetch()} /> : <Skeleton height={240} />;
  }
  return (
    <GroupExpenseForm
      groupId={groupId}
      viewerId={viewerId}
      members={summary.data.members}
      existing={existing}
      onMembersStale={() => void summary.refetch()}
    />
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
});
