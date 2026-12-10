import { Ionicons } from '@expo/vector-icons';
import { Tabs } from 'expo-router';
import { Alert, Pressable, type ColorValue } from 'react-native';
import { useCreateNote } from '@/lib/create-note';
import { t } from '@/lib/i18n';
import { usePalette } from '@/lib/theme';

type IconName = keyof typeof Ionicons.glyphMap;

/** Bottom tab bar: home, docs, journal and a "new doc" action (long press: doc or whiteboard). */
export default function TabsLayout() {
  const c = usePalette();
  const createNote = useCreateNote();
  const icon =
    (name: IconName, focused: IconName) =>
    ({ color, focused: on }: { color: ColorValue; focused: boolean }) => (
      <Ionicons name={on ? focused : name} size={26} color={color as string} />
    );
  return (
    <Tabs
      screenOptions={{
        headerShown: false,
        tabBarShowLabel: false,
        tabBarActiveTintColor: c.primary,
        tabBarInactiveTintColor: c.text,
        tabBarStyle: { backgroundColor: c.background, borderTopColor: c.border },
        sceneStyle: { backgroundColor: c.background },
      }}
    >
      <Tabs.Screen
        name="index"
        options={{ title: t.home, tabBarIcon: icon('home-outline', 'home') }}
      />
      <Tabs.Screen
        name="docs"
        options={{ title: t.docs, tabBarIcon: icon('documents-outline', 'documents') }}
      />
      <Tabs.Screen
        name="journal"
        options={{ title: t.journal, tabBarIcon: icon('calendar-outline', 'calendar') }}
      />
      <Tabs.Screen
        name="new"
        options={{
          title: t.newDoc,
          tabBarIcon: icon('create-outline', 'create'),
          tabBarButton: (props) => (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t.newDoc}
              onPress={() => void createNote()}
              onLongPress={() =>
                Alert.alert(t.newDoc, undefined, [
                  { text: t.newDoc, onPress: () => void createNote() },
                  {
                    text: t.newWhiteboard,
                    onPress: () => void createNote(undefined, 'whiteboard'),
                  },
                  { text: t.cancel, style: 'cancel' },
                ])
              }
              style={props.style}
            >
              {props.children}
            </Pressable>
          ),
        }}
      />
    </Tabs>
  );
}
