import { Stack } from 'expo-router';
import { t } from '@/lib/i18n';
import { usePalette } from '@/lib/theme';

export default function AppLayout() {
  const c = usePalette();
  return (
    <Stack
      screenOptions={{
        headerStyle: { backgroundColor: c.background },
        headerTintColor: c.text,
        contentStyle: { backgroundColor: c.background },
        headerShadowVisible: false,
        // The previous screen is in the "(tabs)" group: do not show that name next to the arrow.
        headerBackButtonDisplayMode: 'minimal',
      }}
    >
      <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
      <Stack.Screen name="page/[id]" options={{ title: '' }} />
      <Stack.Screen name="new-note" options={{ title: t.newNote, presentation: 'modal' }} />
      <Stack.Screen name="page-share" options={{ title: t.share, presentation: 'modal' }} />
      <Stack.Screen name="page-info" options={{ title: t.pageInfo, presentation: 'modal' }} />
      <Stack.Screen name="settings" options={{ title: t.settings }} />
      <Stack.Screen name="pages" options={{ title: t.allPages }} />
    </Stack>
  );
}
