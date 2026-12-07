import { DarkTheme, DefaultTheme, Stack, ThemeProvider, router, type Theme } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import * as SystemUI from 'expo-system-ui';
import { ShareIntentProvider, useShareIntentContext } from 'expo-share-intent';
import { useEffect, useMemo } from 'react';
import { ActivityIndicator } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { Centered, Screen } from '@/components/ui';
import { LockProvider } from '@/lib/lock';
import { SessionProvider, useSession } from '@/lib/session';
import { usePalette } from '@/lib/theme';

export default function RootLayout() {
  return (
    <ShareIntentProvider options={{ resetOnBackground: false }}>
      <SafeAreaProvider>
        <SessionProvider>
          <Navigation />
        </SessionProvider>
      </SafeAreaProvider>
    </ShareIntentProvider>
  );
}

function Navigation() {
  const { status } = useSession();
  const c = usePalette();
  const { hasShareIntent } = useShareIntentContext();

  // Navigation theme from the app palette: without it, React Navigation uses its light default
  // (near-white containers behind the screens, visible in the corners during iOS transitions,
  // and a light header).
  const navTheme = useMemo<Theme>(() => {
    const base = c.scheme === 'light' ? DefaultTheme : DarkTheme;
    return {
      ...base,
      colors: {
        ...base.colors,
        primary: c.primary,
        background: c.background,
        card: c.background,
        text: c.text,
        border: c.border,
      },
    };
  }, [c]);

  // The window behind the screens is white by default and shows through during transitions.
  useEffect(() => {
    void SystemUI.setBackgroundColorAsync(c.background);
  }, [c.background]);

  // Something shared from another app: open the new note screen once signed in.
  useEffect(() => {
    if (hasShareIntent && status === 'authenticated') router.push('/new-note');
  }, [hasShareIntent, status]);

  if (status === 'loading') {
    return (
      <Screen>
        <Centered>
          <ActivityIndicator color={c.primary} />
        </Centered>
      </Screen>
    );
  }
  return (
    <ThemeProvider value={navTheme}>
      <LockProvider active={status === 'authenticated'}>
        <StatusBar style={c.scheme === 'light' ? 'dark' : 'light'} />
        <Stack
          screenOptions={{
            headerStyle: { backgroundColor: c.background },
            headerTintColor: c.text,
            contentStyle: { backgroundColor: c.background },
            headerShadowVisible: false,
          }}
        >
          <Stack.Protected guard={status === 'needs-server'}>
            <Stack.Screen name="setup" options={{ headerShown: false }} />
          </Stack.Protected>
          <Stack.Protected guard={status === 'anonymous'}>
            <Stack.Screen name="login" options={{ headerShown: false }} />
          </Stack.Protected>
          <Stack.Protected guard={status === 'authenticated'}>
            <Stack.Screen name="(app)" options={{ headerShown: false }} />
          </Stack.Protected>
        </Stack>
      </LockProvider>
    </ThemeProvider>
  );
}
