import { useState } from 'react';
import { KeyboardAvoidingView, Platform, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { signInErrorMessage } from '@/api/error-message';
import { useAuth } from '@/auth/auth-context';
import { Button } from '@/components/button';
import { API_URL } from '@/constants/config';
import { strings } from '@/constants/strings';
import { Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';

export default function LoginScreen() {
  const colors = useTheme();

  return (
    <SafeAreaView style={[styles.flex, { backgroundColor: colors.background }]}>
      <KeyboardAvoidingView style={styles.flex} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
          <Text style={[styles.title, { color: colors.text }]}>{strings.login.title}</Text>
          {/* Dev login is for local test servers only; release builds wait for Google sign-in (Phase 2). */}
          {__DEV__ ? (
            <DevLoginForm />
          ) : (
            <Text style={[styles.note, { color: colors.textSecondary }]}>{strings.login.comingSoon}</Text>
          )}
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

function DevLoginForm() {
  const colors = useTheme();
  const { signInWithDev } = useAuth();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  if (!API_URL) {
    return (
      <Text testID="login-config-error" style={[styles.error, { color: colors.danger, backgroundColor: colors.dangerBackground }]}>
        {strings.login.missingApiUrl}
      </Text>
    );
  }

  const canSubmit = email.trim().length > 0 && password.length > 0 && !submitting;

  const submit = async () => {
    if (!canSubmit) return;
    setSubmitting(true);
    setError('');
    try {
      // On success the auth guard swaps this screen out, so there is nothing to reset.
      await signInWithDev(email.trim(), password);
    } catch (e) {
      setError(signInErrorMessage(e));
      setSubmitting(false);
    }
  };

  const inputStyle = [styles.input, { color: colors.text, backgroundColor: colors.card, borderColor: colors.border }];

  return (
    <View style={styles.form}>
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
        editable={!submitting}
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
        editable={!submitting}
        style={inputStyle}
      />
      {error ? (
        <Text testID="login-error" style={[styles.error, { color: colors.danger, backgroundColor: colors.dangerBackground }]}>
          {error}
        </Text>
      ) : null}
      <Button
        testID="login-submit"
        title={submitting ? strings.login.submitting : strings.login.submit}
        onPress={submit}
        disabled={!canSubmit}
        loading={submitting}
      />
      <Text style={[styles.server, { color: colors.textSecondary }]}>{strings.login.server(API_URL)}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  content: { flexGrow: 1, justifyContent: 'center', padding: Spacing.four, gap: Spacing.four },
  title: { fontSize: 28, fontWeight: '700', textAlign: 'center' },
  note: { fontSize: 14, textAlign: 'center' },
  form: { gap: Spacing.three },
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
