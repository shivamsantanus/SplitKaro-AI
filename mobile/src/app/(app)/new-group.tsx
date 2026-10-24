import { router } from 'expo-router';
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { ApiError } from '@/api/client';
import { errorMessage } from '@/api/error-message';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Screen } from '@/components/ui/screen';
import { Text } from '@/components/ui/text';
import { useCreateGroup } from '@/hooks/mutations/use-ledger-mutations';
import { useLanguage } from '@/i18n/language-context';
import { NAME_MAX } from '@/lib/money';
import { Spacing } from '@/theme/tokens';

export default function NewGroupScreen() {
  const { t } = useLanguage();
  const create = useCreateGroup();
  const [name, setName] = useState('');
  const [error, setError] = useState<string | undefined>();

  const submit = () => {
    const trimmed = name.trim();
    if (!trimmed) {
      setError(t('apiErrors.fieldRequired', { field: t('apiErrors.fields.groupName') }));
      return;
    }
    setError(undefined);
    create.mutate(trimmed, {
      onSuccess: (group) => router.replace({ pathname: '/group/[groupId]', params: { groupId: group.id } }),
      onError: (failure) =>
        setError(
          failure instanceof ApiError && failure.code === 'IDEMPOTENCY_KEY_REUSED'
            ? t('common.alreadySubmitted')
            : errorMessage(failure, t),
        ),
    });
  };

  return (
    <Screen testID="new-group-screen">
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
          returnKeyType="done"
          onSubmitEditing={submit}
          error={error}
        />
        <Button
          testID="new-group-submit"
          title={create.isPending ? t('createGroup.creating') : t('createGroup.submit')}
          loading={create.isPending}
          onPress={submit}
        />
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  form: { gap: Spacing.three },
});
