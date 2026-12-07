import { Ionicons } from '@expo/vector-icons';
import { router } from 'expo-router';
import { useMemo, useState } from 'react';
import { FlatList, Pressable, RefreshControl, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { OptionChip } from '@/components/database';
import { PageCard } from '@/components/cards';
import { OfflineBanner } from '@/components/ui';
import { t } from '@/lib/i18n';
import { listView, pagesForView } from '@/lib/logic';
import { useTrashPage } from '@/lib/page-actions';
import { useAuthed } from '@/lib/session';
import { loadSettings } from '@/lib/storage';
import { usePalette } from '@/lib/theme';
import { useWorkspaceData } from '@/lib/workspace-data';

type Tab = 'docs' | 'collections' | 'tags';

/** Docs tab: cards of every page, with the saved collections and the tags as segments. */
export default function Docs() {
  const c = usePalette();
  const { online } = useAuthed();
  const data = useWorkspaceData(loadSettings().lastWorkspaceId);
  const [tab, setTab] = useState<Tab>('docs');
  const trash = useTrashPage();
  const pages = useMemo(
    () => pagesForView(data.pages, data.properties, listView()),
    [data.pages, data.properties],
  );
  const refresh = (
    <RefreshControl refreshing={data.refreshing} onRefresh={() => void data.load()} />
  );
  const open = (id: string, title: string) =>
    router.push({ pathname: '/page/[id]', params: { id, title } });

  return (
    <SafeAreaView edges={['top']} style={[styles.screen, { backgroundColor: c.background }]}>
      <View style={styles.tabs}>
        {(['docs', 'collections', 'tags'] as const).map((key) => (
          <Pressable key={key} onPress={() => setTab(key)} accessibilityRole="tab">
            <Text style={[styles.tab, { color: tab === key ? c.text : c.muted }]}>
              {key === 'docs' ? t.docs : key === 'collections' ? t.collections : t.tags}
            </Text>
          </Pressable>
        ))}
      </View>
      {!online && <OfflineBanner text={t.offlineCached} />}
      {tab === 'docs' && (
        <FlatList
          key="grid"
          data={pages}
          numColumns={2}
          keyExtractor={(p) => p.id}
          refreshControl={refresh}
          columnWrapperStyle={styles.gridRow}
          contentContainerStyle={styles.grid}
          ListEmptyComponent={<Text style={[styles.empty, { color: c.muted }]}>{t.noPages}</Text>}
          renderItem={({ item }) => (
            <View style={styles.cell}>
              <PageCard
                page={item}
                onPress={() => open(item.id, item.title)}
                onLongPress={() => trash(item)}
              />
            </View>
          )}
        />
      )}
      {tab === 'collections' && (
        <FlatList
          key="collections"
          data={data.collections}
          keyExtractor={(x) => x.id}
          refreshControl={refresh}
          ListEmptyComponent={
            <Text style={[styles.empty, { color: c.muted }]}>{t.noCollections}</Text>
          }
          renderItem={({ item }) => (
            <Pressable
              accessibilityRole="link"
              onPress={() => router.push({ pathname: '/pages', params: { collection: item.id } })}
              style={[styles.row, { borderColor: c.border }]}
            >
              <Ionicons name="albums-outline" size={24} color={c.text} />
              <Text style={[styles.rowText, { color: c.text }]}>{item.name}</Text>
            </Pressable>
          )}
        />
      )}
      {tab === 'tags' && (
        <FlatList
          key="tags"
          data={data.tags}
          keyExtractor={(x) => x.id}
          refreshControl={refresh}
          ListEmptyComponent={<Text style={[styles.empty, { color: c.muted }]}>{t.noTags}</Text>}
          renderItem={({ item }) => (
            <View style={[styles.row, { borderColor: c.border }]}>
              <OptionChip
                name={item.name}
                color={item.color}
                onPress={() => router.push({ pathname: '/pages', params: { tag: item.id } })}
              />
            </View>
          )}
        />
      )}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  tabs: { flexDirection: 'row', gap: 20, paddingHorizontal: 16, paddingVertical: 12 },
  tab: { fontSize: 24, fontWeight: '700' },
  grid: { padding: 16, paddingTop: 8 },
  gridRow: { gap: 12 },
  cell: { flex: 1, marginBottom: 12 },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 16,
    paddingVertical: 14,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  rowText: { fontSize: 18 },
  empty: { textAlign: 'center', marginTop: 48 },
});
