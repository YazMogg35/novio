import { useEffect, useState } from 'react';
import { Alert, ScrollView, StyleSheet, Switch, Text, View } from 'react-native';
import { Button, Screen } from '@/components/ui';
import { t } from '@/lib/i18n';
import { biometricsAvailable, useLock } from '@/lib/lock';
import { useAuthed } from '@/lib/session';
import { usePalette } from '@/lib/theme';

export default function Settings() {
  const { user, serverUrl, logout, setServer } = useAuthed();
  const lock = useLock();
  const c = usePalette();
  const [canLock, setCanLock] = useState<boolean | null>(null);

  useEffect(() => {
    void biometricsAvailable().then(setCanLock);
  }, []);

  const confirmLogout = (then?: () => void) =>
    Alert.alert(t.logout, t.logoutConfirm, [
      { text: t.cancel, style: 'cancel' },
      {
        text: t.logout,
        style: 'destructive',
        onPress: () => void logout().then(then),
      },
    ]);

  const Row = ({ label, value }: { label: string; value: string }) => (
    <View style={[styles.row, { borderColor: c.border }]}>
      <Text style={[styles.label, { color: c.muted }]}>{label}</Text>
      <Text style={[styles.value, { color: c.text }]} numberOfLines={1}>
        {value}
      </Text>
    </View>
  );

  return (
    <Screen>
      <ScrollView contentContainerStyle={styles.wrap}>
        <Row label={t.account} value={`${user.name} · ${user.email}`} />
        <Row label={t.server} value={serverUrl} />
        <View style={[styles.row, styles.switchRow, { borderColor: c.border }]}>
          <View style={styles.flex}>
            <Text style={[styles.value, { color: c.text }]}>{t.biometricLock}</Text>
            {canLock === false && (
              <Text style={[styles.label, { color: c.muted }]}>{t.biometricUnavailable}</Text>
            )}
          </View>
          <Switch
            accessibilityLabel={t.biometricLock}
            value={lock.enabled}
            disabled={!canLock}
            onValueChange={(v) => void lock.setEnabled(v)}
          />
        </View>
        <View style={styles.buttons}>
          <Button
            title={t.changeServer}
            variant="secondary"
            onPress={() => confirmLogout(() => setServer(null))}
          />
          <Button title={t.logout} variant="danger" onPress={() => confirmLogout()} />
        </View>
      </ScrollView>
    </Screen>
  );
}

const styles = StyleSheet.create({
  wrap: { padding: 16 },
  row: { borderBottomWidth: StyleSheet.hairlineWidth, paddingVertical: 12 },
  switchRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  flex: { flex: 1 },
  label: { fontSize: 13, marginBottom: 2 },
  value: { fontSize: 16 },
  buttons: { marginTop: 24, gap: 8 },
});
