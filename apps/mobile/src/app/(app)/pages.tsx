import { TAGS_PROPERTY } from '@novio/shared';
import { Stack, router, useLocalSearchParams } from 'expo-router';
import { useMemo, useState } from 'react';
import {
  FlatList,
  Pressable,
  RefreshControl,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { RowIcon } from '@/components/cards';
import { OfflineBanner, Screen } from '@/components/ui';
import { t } from '@/lib/i18n';
import { listView, pagesForView } from '@/lib/logic';
import { useTrashPage } from '@/lib/page-actions';
import { useAuthed } from '@/lib/session';
import { loadSettings } from '@/lib/storage';
import { usePalette } from '@/lib/theme';
import { useWorkspaceData } from '@/lib/workspace-data';

/** All pages, the pages of a tag, or a collection (the collection's own filters and sorts). */
export default function PagesList() {
  const { tag, collection } = useLocalSearchParams<{ tag?: string; collection?: string }>();
  const { online } = useAuthed();
  const c = usePalette();
  const workspaceId = loadSettings().lastWorkspaceId;
  const data = useWorkspaceData(workspaceId);
  const [search, setSearch] = useState('');
  const trash = useTrashPage();

  const saved = data.collections.find((x) => x.id === collection);
  const tagOption = data.tags.find((x) => x.id === tag);
  const view = useMemo(
    () =>
      saved
        ? saved.view
        : listView(tag ? [{ propertyId: TAGS_PROPERTY, op: 'contains', value: tag }] : []),
    [saved, tag],
  );
  const title = saved?.name ?? (tagOption ? `# ${tagOption.name}` : t.allPages);
  const pages = useMemo(
    () => pagesForView(data.pages, data.properties, view, search),
    [data.pages, data.properties, view, search],
  );
  const date = (iso: string) => new Date(iso).toLocaleDateString();

  return (
    <Screen>
      <Stack.Screen options={{ title }} />
      {!online && <OfflineBanner text={t.offlineCached} />}
      <View style={styles.searchWrap}>
        <TextInput
          value={search}
          onChangeText={setSearch}
          placeholder={t.search}
          placeholderTextColor={c.muted}
          accessibilityLabel={t.search}
          style={[
            styles.search,
            { color: c.text, backgroundColor: c.surface, borderColor: c.border },
          ]}
          autoCapitalize="none"
          autoCorrect={false}
          clearButtonMode="while-editing"
        />
      </View>
      <FlatList
        data={pages}
        keyExtractor={(p) => p.id}
        refreshControl={
          <RefreshControl refreshing={data.refreshing} onRefresh={() => void data.load()} />
        }
        ListEmptyComponent={<Text style={[styles.empty, { color: c.muted }]}>{t.noPages}</Text>}
        renderItem={({ item }) => (
          <Pressable
            accessibilityRole="link"
            onPress={() =>
              router.push({ pathname: '/page/[id]', params: { id: item.id, title: item.title } })
            }
            onLongPress={() => trash(item)}
            style={({ pressed }) => [
              styles.row,
              { borderColor: c.border },
              pressed && { backgroundColor: c.surface },
            ]}
          >
            <RowIcon page={item} />
            <Text style={[styles.title, { color: c.text }]} numberOfLines={1}>
              {item.title || t.untitled}
            </Text>
            <Text style={[styles.date, { color: c.muted }]}>{date(item.updatedAt)}</Text>
          </Pressable>
        )}
      />
    </Screen>
  );
}

const styles = StyleSheet.create({
  searchWrap: { paddingHorizontal: 16, paddingVertical: 8 },
  search: {
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 8,
    fontSize: 16,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  title: { flex: 1, fontSize: 16 },
  date: { fontSize: 12 },
  empty: { textAlign: 'center', marginTop: 48 },
});
