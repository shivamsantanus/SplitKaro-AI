import { EmptyState } from '@/components/ui/empty-state';
import { Icon } from '@/components/ui/icon';
import { Screen } from '@/components/ui/screen';
import { Text } from '@/components/ui/text';
import { useLanguage } from '@/i18n/language-context';
import { useTheme } from '@/theme/theme-context';

// Personal finance arrives in Phase 8 (docs/native-app/PHASES.md); the tab exists now so the shell is final.
export default function PersonalScreen() {
  const { t } = useLanguage();
  const { colors } = useTheme();
  return (
    <Screen edges={['top']} testID="personal-screen">
      <Text variant="title">{t('nav.personal')}</Text>
      <EmptyState
        icon={<Icon sf="wallet.bifold" md="account_balance_wallet" size={32} color={colors.textMuted} />}
        title={t('mobile.comingSoon.title')}
        description={t('mobile.comingSoon.personal')}
      />
    </Screen>
  );
}
