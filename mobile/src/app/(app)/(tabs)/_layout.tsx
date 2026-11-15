import { NativeTabs } from 'expo-router/native-tabs';

import { useLanguage } from '@/i18n/language-context';
import { useTheme } from '@/theme/theme-context';

export default function TabsLayout() {
  const { t } = useLanguage();
  const { colors } = useTheme();

  return (
    <NativeTabs
      backgroundColor={colors.background}
      tintColor={colors.primaryText}
      iconColor={{ default: colors.textMuted, selected: colors.primaryText }}
      indicatorColor={colors.primarySoft}
      rippleColor={colors.border}
      labelVisibilityMode="labeled"
      labelStyle={{ default: { color: colors.textMuted }, selected: { color: colors.text, fontWeight: '700' } }}>
      <NativeTabs.Trigger name="index">
        <NativeTabs.Trigger.Icon sf={{ default: 'house', selected: 'house.fill' }} md="home" />
        <NativeTabs.Trigger.Label>{t('nav.home')}</NativeTabs.Trigger.Label>
      </NativeTabs.Trigger>
      <NativeTabs.Trigger name="groups">
        <NativeTabs.Trigger.Icon sf={{ default: 'person.3', selected: 'person.3.fill' }} md="groups" />
        <NativeTabs.Trigger.Label>{t('nav.groups')}</NativeTabs.Trigger.Label>
      </NativeTabs.Trigger>
      <NativeTabs.Trigger name="personal">
        <NativeTabs.Trigger.Icon sf={{ default: 'wallet.bifold', selected: 'wallet.bifold.fill' }} md="account_balance_wallet" />
        <NativeTabs.Trigger.Label>{t('nav.personal')}</NativeTabs.Trigger.Label>
      </NativeTabs.Trigger>
      <NativeTabs.Trigger name="me">
        <NativeTabs.Trigger.Icon sf={{ default: 'person.crop.circle', selected: 'person.crop.circle.fill' }} md="person" />
        <NativeTabs.Trigger.Label>{t('nav.me')}</NativeTabs.Trigger.Label>
      </NativeTabs.Trigger>
    </NativeTabs>
  );
}
