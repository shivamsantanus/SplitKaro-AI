import { useState } from 'react';
import { KeyboardAvoidingView, Platform, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { googleSignInErrorMessage, signInErrorMessage } from '@/api/error-message';
import { useAuth } from '@/auth/auth-context';
import { googleSignInSupport } from '@/auth/google-sign-in';
import { Button } from '@/components/button';
import { API_URL } from '@/constants/config';
import { strings } from '@/constants/strings';
import { Spacing, type ThemeColors } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';

type Method = 'google' | 'dev';

// Both sign-in methods share one lock, so a dev login can't race a Google sign-in.
type LockProps = { busy: Method | null; setBusy: (method: Method | null) => void };

export default function LoginScreen() {
  const colors = useTheme();
  const [busy, setBusy] = useState<Method | null>(null);

  return (
    <SafeAreaView style={[styles.flex, { backgroundColor: colors.background }]}>
      <KeyboardAvoidingView style={styles.flex} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
          <Text style={[styles.title, { color: colors.text }]}>{strings.login.title}</Text>
          {API_URL ? (
            <>
              <GoogleSignIn busy={busy} setBusy={setBusy} />
              {/* Dev login is for local test servers only; release builds never show it. */}
              {__DEV__ && <DevLoginForm busy={busy} setBusy={setBusy} />}
            </>
          ) : (
            <ErrorText testID="login-config-error" text={strings.login.missingApiUrl} colors={colors} />
          )}
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

function GoogleSignIn({ busy, setBusy }: LockProps) {
  const colors = useTheme();
  const { signInWithGoogle } = useAuth();
  const [error, setError] = useState('');
  const support = googleSignInSupport();

  if (support === 'unsupportedPlatform') {
    return <Text style={[styles.note, { color: colors.textSecondary }]}>{strings.login.iosComingSoon}</Text>;
  }
  // A release build always has the native module; only Expo Go lacks it.
  if (support === 'needsDevBuild') {
    return __DEV__ ? <Text style={[styles.note, { color: colors.textSecondary }]}>{strings.login.googleNeedsDevBuild}</Text> : null;
  }
  if (support === 'notConfigured') {
    return <ErrorText testID="login-google-config-error" text={strings.login.missingGoogleClientId} colors={colors} />;
  }

  const submit = async () => {
    if (busy) return;
    setBusy('google');
    setError('');
    try {
      // On success the auth guard swaps this screen out, so there is nothing to reset.
      if ((await signInWithGoogle()) === 'cancelled') setBusy(null);
    } catch (e) {
      setError(googleSignInErrorMessage(e));
      setBusy(null);
    }
  };

  return (
    <View style={styles.form}>
      <Button
        testID="login-google"
        title={busy === 'google' ? strings.login.googleSigningIn : strings.login.google}
        onPress={submit}
        disabled={busy !== null}
        loading={busy === 'google'}
      />
      {error ? <ErrorText testID="login-google-error" text={error} colors={colors} /> : null}
    </View>
  );
}

function DevLoginForm({ busy, setBusy }: LockProps) {
  const colors = useTheme();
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
      setError(signInErrorMessage(e));
      setBusy(null);
    }
  };

  const inputStyle = [styles.input, { color: colors.text, backgroundColor: colors.card, borderColor: colors.border }];

  return (
    <View style={[styles.form, styles.devForm, { borderTopColor: colors.border }]}>
      <Text style={[styles.note, { color: colors.textSecondary }]}>{strings.login.devSubtitle}</Text>
      <TextInput
        testID="login-email"
        accessibilityLabel={strings.login.email}
        placeholder={strings.login.email}
        placeholderTextColor={colors.textSecondary}
        value={email}
        onChangeText={setEmail}
        autoCapitalize="none"
        autoCorrect={false}
        autoComplete="email"
        keyboardType="email-address"
        textContentType="username"
        returnKeyType="next"
        editable={busy === null}
        style={inputStyle}
      />
      <TextInput
        testID="login-password"
        accessibilityLabel={strings.login.password}
        placeholder={strings.login.password}
        placeholderTextColor={colors.textSecondary}
        value={password}
        onChangeText={setPassword}
        secureTextEntry
        autoCapitalize="none"
        autoComplete="current-password"
        textContentType="password"
        returnKeyType="go"
        onSubmitEditing={submit}
        editable={busy === null}
        style={inputStyle}
      />
      {error ? <ErrorText testID="login-error" text={error} colors={colors} /> : null}
      <Button
        testID="login-submit"
        title={submitting ? strings.login.submitting : strings.login.submit}
        variant="secondary"
        onPress={submit}
        disabled={!canSubmit}
        loading={submitting}
      />
      <Text style={[styles.server, { color: colors.textSecondary }]}>{strings.login.server(API_URL)}</Text>
    </View>
  );
}

function ErrorText({ text, colors, testID }: { text: string; colors: ThemeColors; testID: string }) {
  return (
    <Text testID={testID} style={[styles.error, { color: colors.danger, backgroundColor: colors.dangerBackground }]}>
      {text}
    </Text>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  content: { flexGrow: 1, justifyContent: 'center', padding: Spacing.four, gap: Spacing.four },
  title: { fontSize: 28, fontWeight: '700', textAlign: 'center' },
  note: { fontSize: 14, textAlign: 'center' },
  form: { gap: Spacing.three },
  devForm: { borderTopWidth: StyleSheet.hairlineWidth, paddingTop: Spacing.four },
  input: {
    minHeight: 48,
    borderRadius: 14,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: Spacing.three,
    fontSize: 16,
  },
  error: { borderRadius: 12, padding: Spacing.three, fontSize: 14 },
  server: { fontSize: 12, textAlign: 'center' },
});
