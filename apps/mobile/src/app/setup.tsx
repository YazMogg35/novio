import { ApiClient } from '@novio/shared';
import { useState } from 'react';
import { KeyboardAvoidingView, Platform, StyleSheet, Text, View } from 'react-native';
import { Button, ErrorText, Field, Screen } from '@/components/ui';
import { t } from '@/lib/i18n';
import { normalizeServerUrl } from '@/lib/logic';
import { useSession } from '@/lib/session';
import { usePalette } from '@/lib/theme';

/** First launch: address of the self-hosted server. */
export default function Setup() {
  const { setServer } = useSession();
  const c = usePalette();
  const [value, setValue] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const url = normalizeServerUrl(value);

  const submit = async () => {
    if (!url) return setError(t.invalidUrl);
    setBusy(true);
    setError('');
    try {
      const config = await new ApiClient({ baseUrl: url }).auth.config();
      if (config.needsSetup) setError(t.serverNeedsSetup);
      else setServer(url);
    } catch {
      setError(t.serverUnreachable);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Screen>
      <KeyboardAvoidingView
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        style={styles.wrap}
      >
        <View>
          <Text style={[styles.title, { color: c.text }]}>{t.setupTitle}</Text>
          <Text style={[styles.hint, { color: c.muted }]}>{t.setupHint}</Text>
          <Field
            label={t.serverUrl}
            value={value}
            onChangeText={setValue}
            placeholder="notes.example.com"
            autoCapitalize="none"
            autoCorrect={false}
            keyboardType="url"
            returnKeyType="go"
            onSubmitEditing={() => void submit()}
          />
          {url?.startsWith('http://') && (
            <Text style={[styles.hint, { color: c.warningText }]}>{t.httpWarning}</Text>
          )}
          <Button
            title={t.continue}
            onPress={() => void submit()}
            busy={busy}
            disabled={!value.trim()}
          />
          <ErrorText>{error}</ErrorText>
        </View>
      </KeyboardAvoidingView>
    </Screen>
  );
}

const styles = StyleSheet.create({
  wrap: { flex: 1, justifyContent: 'center', padding: 24 },
  title: { fontSize: 26, fontWeight: '700', marginBottom: 8 },
  hint: { fontSize: 14, marginBottom: 20 },
});
