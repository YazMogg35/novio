// Optional Face ID / fingerprint lock: asked at launch and when the app comes back from background.
import * as LocalAuthentication from 'expo-local-authentication';
import {
  createContext,
  use,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { AppState, Image, StyleSheet, Text, View } from 'react-native';
import { Button } from '@/components/ui';
import { t } from './i18n';
import { loadSettings, saveSettings } from './storage';
import { usePalette } from './theme';

interface LockState {
  enabled: boolean;
  setEnabled: (enabled: boolean) => Promise<boolean>;
}

const LockContext = createContext<LockState | null>(null);

export async function biometricsAvailable(): Promise<boolean> {
  return (
    (await LocalAuthentication.hasHardwareAsync()) && (await LocalAuthentication.isEnrolledAsync())
  );
}

const authenticate = async () =>
  (
    await LocalAuthentication.authenticateAsync({
      promptMessage: t.unlockPrompt,
      cancelLabel: t.cancel,
    })
  ).success;

export function LockProvider({ active, children }: { active: boolean; children: ReactNode }) {
  const [enabled, setEnabledState] = useState(() => loadSettings().biometricLock);
  const [locked, setLocked] = useState(enabled);
  const prompting = useRef(false);
  const c = usePalette();

  const unlock = useCallback(async () => {
    if (prompting.current) return;
    prompting.current = true;
    try {
      if (await authenticate()) setLocked(false);
    } finally {
      prompting.current = false;
    }
  }, []);

  useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'background' && enabled) setLocked(true);
      if (state === 'active' && locked && active) void unlock();
    });
    return () => sub.remove();
  }, [enabled, locked, active, unlock]);

  useEffect(() => {
    if (locked && active && AppState.currentState === 'active') void unlock();
  }, [locked, active, unlock]);

  const value = useMemo<LockState>(
    () => ({
      enabled,
      setEnabled: async (next) => {
        // Turning the lock on requires a successful authentication first.
        if (next && !(await authenticate())) return false;
        saveSettings({ biometricLock: next });
        setEnabledState(next);
        return true;
      },
    }),
    [enabled],
  );

  return (
    <LockContext value={value}>
      {children}
      {locked && active && (
        <View style={[StyleSheet.absoluteFill, styles.overlay, { backgroundColor: c.background }]}>
          <Image source={require('../../assets/icon.png')} style={styles.logo} />
          <Text style={[styles.title, { color: c.text }]}>{t.locked}</Text>
          <Button title={t.unlock} onPress={() => void unlock()} />
        </View>
      )}
    </LockContext>
  );
}

export function useLock(): LockState {
  const ctx = use(LockContext);
  if (!ctx) throw new Error('useLock must be used inside LockProvider');
  return ctx;
}

const styles = StyleSheet.create({
  overlay: { alignItems: 'center', justifyContent: 'center', padding: 32, zIndex: 100 },
  logo: { width: 72, height: 72, borderRadius: 16, marginBottom: 16 },
  title: { fontSize: 18, fontWeight: '600', marginBottom: 16 },
});
