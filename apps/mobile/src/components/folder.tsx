// A folder in the app: list of its notes, sub-folders and databases (cached page list).
import { sortChildren, type PageSummary } from '@novio/shared';
import { router } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { FlatList, Pressable, RefreshControl, StyleSheet, Text } from 'react-native';
import { RowIcon } from '@/components/cards';
import { t } from '@/lib/i18n';
import { useTrashPage, useVisiblePages } from '@/lib/page-actions';
import { useAuthed } from '@/lib/session';
import { usePalette } from '@/lib/theme';

export function FolderContents({
  folderId,
  workspaceId,
}: {
  folderId: string;
  workspaceId: string;
}) {
  const { api, cache, online } = useAuthed();
  const c = usePalette();
  const [pages, setPages] = useState<PageSummary[]>(() => cache.pages.get(workspaceId) ?? []);
  const [refreshing, setRefreshing] = useState(false);
  const load = useCallback(async () => {
    if (!online) return;
    setRefreshing(true);
    try {
      const list = await api.pages.list(workspaceId);
      cache.pages.set(workspaceId, list);
      setPages(list);
    } catch {
      /* keep the cached list */
    } finally {
      setRefreshing(false);
    }
  }, [api, cache, online, workspaceId]);
  useEffect(() => {
    void load();
  }, [load]);
  const trash = useTrashPage();
  const items = sortChildren(
    useVisiblePages(pages).filter((p) => p.parentId === folderId && !p.isTemplate),
    pages.find((p) => p.id === folderId)?.childrenOrder,
  );
  return (
    <FlatList
      data={items}
      keyExtractor={(p) => p.id}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void load()} />}
      ListEmptyComponent={<Text style={[styles.empty, { color: c.muted }]}>{t.emptyFolder}</Text>}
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
        </Pressable>
      )}
    />
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  title: { flex: 1, fontSize: 16 },
  empty: { textAlign: 'center', marginTop: 48 },
});
