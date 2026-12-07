import { useState } from 'react';
import { KeyboardAvoidingView, Platform, StyleSheet, Text, View } from 'react-native';
import { Button, ErrorText, Field, Screen } from '@/components/ui';
import { t } from '@/lib/i18n';
import { errorText, useSession } from '@/lib/session';
import { usePalette } from '@/lib/theme';

export default function Login() {
  const { login, loginTotp, setServer, serverUrl } = useSession();
  const c = usePalette();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [mfaToken, setMfaToken] = useState<string | null>(null);
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError('');
    try {
      await fn();
    } catch (err) {
      setError(errorText(err, t.loginFailed));
    } finally {
      setBusy(false);
    }
  };

  const submitPassword = () =>
    run(async () => {
      const res = await login(email.trim(), password);
      if ('mfaRequired' in res) setMfaToken(res.mfaToken);
    });
  const submitCode = () => run(() => loginTotp(mfaToken!, code.trim()));

  return (
    <Screen>
      <KeyboardAvoidingView
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        style={styles.wrap}
      >
        <View>
          <Text style={[styles.title, { color: c.text }]}>
            {mfaToken ? t.totpTitle : t.loginTitle}
          </Text>
          <Text style={[styles.server, { color: c.muted }]}>
            {mfaToken ? t.totpHint : serverUrl}
          </Text>
          {mfaToken ? (
            <>
              <Field
                label={t.totpTitle}
                value={code}
                onChangeText={setCode}
                // Letters too: recovery codes look like "a1b2c-3d4e5".
                keyboardType="default"
                autoCapitalize="none"
                autoCorrect={false}
                textContentType="oneTimeCode"
                autoComplete="one-time-code"
                autoFocus
                onSubmitEditing={() => void submitCode()}
              />
              <Button
                title={t.verify}
                onPress={() => void submitCode()}
                busy={busy}
                disabled={code.trim().length < 6}
              />
            </>
          ) : (
            <>
              <Field
                label={t.email}
                value={email}
                onChangeText={setEmail}
                autoCapitalize="none"
                autoCorrect={false}
                keyboardType="email-address"
                textContentType="username"
                autoComplete="email"
              />
              <Field
                label={t.password}
                value={password}
                onChangeText={setPassword}
                secureTextEntry
                textContentType="password"
                autoComplete="current-password"
                onSubmitEditing={() => void submitPassword()}
              />
              <Button
                title={t.signIn}
                onPress={() => void submitPassword()}
                busy={busy}
                disabled={!email || !password}
              />
            </>
          )}
          <ErrorText>{error}</ErrorText>
          <Button title={t.changeServer} variant="secondary" onPress={() => setServer(null)} />
        </View>
      </KeyboardAvoidingView>
    </Screen>
  );
}

const styles = StyleSheet.create({
  wrap: { flex: 1, justifyContent: 'center', padding: 24 },
  title: { fontSize: 26, fontWeight: '700', marginBottom: 6 },
  server: { fontSize: 14, marginBottom: 20 },
});
