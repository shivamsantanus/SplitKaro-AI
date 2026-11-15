import { useState } from 'react';
import { KeyboardAvoidingView, Platform, ScrollView, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { googleSignInErrorMessage, signInErrorMessage } from '@/api/error-message';
import { useAuth } from '@/auth/auth-context';
import { googleSignInSupport } from '@/auth/google-sign-in';
import { GoogleSignInButton } from '@/components/google-sign-in-button';
import { Banner } from '@/components/ui/banner';
import { Button } from '@/components/ui/button';
import { InkHeader, InkSheet } from '@/components/ui/ink';
import { Input } from '@/components/ui/input';
import { Text } from '@/components/ui/text';
import { API_URL } from '@/constants/config';
import { useLanguage } from '@/i18n/language-context';
import { useTheme } from '@/theme/theme-context';
import { Spacing } from '@/theme/tokens';

type Method = 'google' | 'dev';

// Both sign-in methods share one lock, so a dev login can't race a Google sign-in.
type LockProps = { busy: Method | null; setBusy: (method: Method | null) => void };

export default function LoginScreen() {
  const { colors } = useTheme();
  const { t } = useLanguage();
  const { notice } = useAuth();
  const [busy, setBusy] = useState<Method | null>(null);

  return (
    <SafeAreaView edges={['top']} style={[styles.flex, { backgroundColor: colors.ink }]}>
      <KeyboardAvoidingView style={styles.flex} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <ScrollView style={{ backgroundColor: colors.background }} contentContainerStyle={styles.grow} keyboardShouldPersistTaps="handled">
          <InkHeader style={styles.header}>
            <Text variant="display" tone="onInk">
              {t('mobile.login.title')}
            </Text>
            <Text tone="onInkSecondary">{t('auth.tagline')}</Text>
          </InkHeader>
          <InkSheet style={styles.content}>
          {/* Set by the sign-out that followed the deletion; it clears at the next sign-in. */}
          {notice === 'accountDeleted' && <Banner testID="login-account-deleted" text={t('mobile.account.deleted')} />}
          {API_URL ? (
            <>
              <GoogleSignIn busy={busy} setBusy={setBusy} />
              {/* Dev login is for local test servers only; release builds never show it. */}
              {__DEV__ && <DevLoginForm busy={busy} setBusy={setBusy} />}
            </>
          ) : (
            <Banner testID="login-config-error" text={t('mobile.dev.missingApiUrl')} tone="danger" />
          )}
          </InkSheet>
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

function GoogleSignIn({ busy, setBusy }: LockProps) {
  const { t } = useLanguage();
  const { signInWithGoogle } = useAuth();
  const [error, setError] = useState('');
  const support = googleSignInSupport();

  if (support === 'unsupportedPlatform') {
    return (
      <Text variant="caption" tone="secondary" align="center">
        {t('mobile.login.iosComingSoon')}
      </Text>
    );
  }
  // A release build always has the native module; only Expo Go lacks it.
  if (support === 'needsDevBuild') {
    return __DEV__ ? (
      <Text variant="caption" tone="secondary" align="center">
        {t('mobile.dev.googleNeedsDevBuild')}
      </Text>
    ) : null;
  }
  if (support === 'notConfigured') {
    return <Banner testID="login-google-config-error" text={t('mobile.dev.missingGoogleClientId')} tone="danger" />;
  }

  const submit = async () => {
    if (busy) return;
    setBusy('google');
    setError('');
    try {
      // On success the auth guard swaps this screen out, so there is nothing to reset.
      if ((await signInWithGoogle()) === 'cancelled') setBusy(null);
    } catch (e) {
      setError(googleSignInErrorMessage(e, t));
      setBusy(null);
    }
  };

  return (
    <View style={styles.form}>
      {/* Google's branding allows only its own labels, so the text stays put while busy (the button dims). */}
      <GoogleSignInButton
        testID="login-google"
        title={t('auth.continueWithGoogle')}
        onPress={submit}
        disabled={busy !== null}
        busy={busy === 'google'}
      />
      {error ? <Banner testID="login-google-error" text={error} tone="danger" /> : null}
    </View>
  );
}

function DevLoginForm({ busy, setBusy }: LockProps) {
  const { colors } = useTheme();
  const { t } = useLanguage();
  const { signInWithDev } = useAuth();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');

  const submitting = busy === 'dev';
  const canSubmit = email.trim().length > 0 && password.length > 0 && busy === null;

  const submit = async () => {
    if (!canSubmit) return;
    setBusy('dev');
    setError('');
    try {
      // On success the auth guard swaps this screen out, so there is nothing to reset.
      await signInWithDev(email.trim(), password);
    } catch (e) {
      setError(signInErrorMessage(e, t));
      setBusy(null);
    }
  };

  return (
    <View style={[styles.form, styles.devForm, { borderTopColor: colors.borderStrong }]}>
      <Text variant="caption" tone="secondary" align="center">
        {t('mobile.dev.devSubtitle')}
      </Text>
      <Input
        testID="login-email"
        placeholder={t('profile.email')}
        accessibilityLabel={t('profile.email')}
        value={email}
        onChangeText={setEmail}
        autoCapitalize="none"
        autoCorrect={false}
        autoComplete="email"
        keyboardType="email-address"
        textContentType="username"
        returnKeyType="next"
        editable={busy === null}
      />
      <Input
        testID="login-password"
        placeholder={t('mobile.login.password')}
        accessibilityLabel={t('mobile.login.password')}
        value={password}
        onChangeText={setPassword}
        secureTextEntry
        autoCapitalize="none"
        autoComplete="current-password"
        textContentType="password"
        returnKeyType="go"
        onSubmitEditing={submit}
        editable={busy === null}
      />
      {error ? <Banner testID="login-error" text={error} tone="danger" /> : null}
      <Button
        testID="login-submit"
        title={submitting ? t('auth.signingIn') : t('mobile.login.submit')}
        variant="secondary"
        onPress={submit}
        disabled={!canSubmit}
        loading={submitting}
      />
      <Text variant="caption" tone="secondary" align="center">
        {t('mobile.dev.server', { url: API_URL })}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  grow: { flexGrow: 1 },
  content: { paddingTop: Spacing.five, paddingBottom: Spacing.five, gap: Spacing.four },
  header: { gap: Spacing.two, paddingTop: Spacing.six * 2, paddingBottom: Spacing.six + 28 },
  form: { gap: Spacing.three },
  devForm: { borderTopWidth: StyleSheet.hairlineWidth, paddingTop: Spacing.four },
});
