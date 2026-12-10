import { Ionicons } from '@expo/vector-icons';
import type { Favorite, PageSummary, Workspace } from '@novio/shared';
import { router, useFocusEffect } from 'expo-router';
import { useCallback, useMemo, useState } from 'react';
import {
  ActionSheetIOS,
  Alert,
  FlatList,
  Platform,
  Pressable,
  RefreshControl,
  SectionList,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { PageCard, RowIcon } from '@/components/cards';
import { OfflineBanner } from '@/components/ui';
import { useCreateNote } from '@/lib/create-note';
import { t } from '@/lib/i18n';
import { sectionOf, visibleRows, type PageSection, type TreeRow } from '@/lib/logic';
import { useTrashPage, useVisiblePages } from '@/lib/page-actions';
import { useAuthed } from '@/lib/session';
import { loadSettings, saveSettings } from '@/lib/storage';
import { usePalette } from '@/lib/theme';

const SECTION_TITLES: Record<PageSection, string> = {
  shared: t.shared,
  private: t.private,
  sharedWithMe: t.sharedWithMe,
};

const openPage = (page: Pick<PageSummary, 'id' | 'title'>) =>
  router.push({ pathname: '/page/[id]', params: { id: page.id, title: page.title } });

/** Home: workspace switcher, search, recent pages and the page tree (cached for offline use). */
export default function Home() {
  const { api, cache, user, online } = useAuthed();
  const c = usePalette();
  const createNote = useCreateNote();
  const [workspaces, setWorkspaces] = useState<Workspace[]>(() => cache.workspaces.get() ?? []);
  const [workspaceId, setWorkspaceId] = useState<string | null>(
    () => loadSettings().lastWorkspaceId,
  );
  const workspace = workspaces.find((w) => w.id === workspaceId) ?? workspaces[0] ?? null;
  const [allPages, setPages] = useState<PageSummary[]>(() =>
    workspace ? (cache.pages.get(workspace.id) ?? []) : [],
  );
  // Without the pages removed from the app (trash, empty new notes) until the list reloads.
  const pages = useVisiblePages(allPages);
  const trash = useTrashPage();
  const [favorites, setFavorites] = useState<Favorite[]>([]);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(
    async (manual = false) => {
      if (!online) return;
      if (manual) setRefreshing(true);
      try {
        const list = await api.workspaces.list();
        cache.workspaces.set(list);
        setWorkspaces(list);
        const ws = list.find((w) => w.id === workspaceId) ?? list[0];
        if (ws) {
          // The other screens (all pages, tags, journal) read the current workspace from the
          // settings: remember it even when it was only picked by default (first sign-in).
          if (loadSettings().lastWorkspaceId !== ws.id) saveSettings({ lastWorkspaceId: ws.id });
          const p = await api.pages.list(ws.id);
          cache.pages.set(ws.id, p);
          setPages(p);
          setFavorites(await api.pages.favorites(ws.id).catch(() => []));
        }
      } catch {
        /* keep the cached tree */
      } finally {
        setRefreshing(false);
      }
    },
    [api, cache, online, workspaceId],
  );

  useFocusEffect(
    useCallback(() => {
      void load();
    }, [load]),
  );

  const selectWorkspace = (ws: Workspace) => {
    saveSettings({ lastWorkspaceId: ws.id });
    setWorkspaceId(ws.id);
    setPages(cache.pages.get(ws.id) ?? []);
    setExpanded(new Set());
  };

  const chooseWorkspace = () => {
    const options = workspaces.map((w) => `${w.icon ?? ''} ${w.name}`.trim());
    if (Platform.OS === 'ios') {
      ActionSheetIOS.showActionSheetWithOptions(
        { options: [...options, t.cancel], cancelButtonIndex: options.length, title: t.workspaces },
        (i) => i < workspaces.length && selectWorkspace(workspaces[i]!),
      );
    } else {
      Alert.alert(t.workspaces, undefined, [
        ...workspaces.map((w, i) => ({ text: options[i]!, onPress: () => selectWorkspace(w) })),
        { text: t.cancel, style: 'cancel' as const },
      ]);
    }
  };

  const recent = useMemo(
    () =>
      pages
        .filter((p) => p.kind !== 'folder' && p.kind !== 'db_row' && !p.isTemplate)
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
        .slice(0, 8),
    [pages],
  );

  // Favorites minus the pages removed from the app (trash) in the meantime.
  const favoritePages = useVisiblePages(favorites);

  const sections = useMemo(() => {
    const isGuest = workspace?.role === 'guest';
    return (['shared', 'private', 'sharedWithMe'] as const)
      .map((key) => ({
        key,
        title: SECTION_TITLES[key],
        data: visibleRows(pages, expanded, (root) => sectionOf(root, user.id, isGuest) === key),
      }))
      .filter((s) => s.data.length > 0);
  }, [pages, expanded, user.id, workspace?.role]);

  const toggle = (id: string) =>
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const renderRow = ({ item }: { item: TreeRow }) => (
    <Pressable
      accessibilityRole="link"
      onPress={() => openPage(item.page)}
      onLongPress={() => trash(item.page)}
      style={({ pressed }) => [
        styles.row,
        { paddingLeft: 16 + item.depth * 22, borderColor: c.border },
        pressed && { backgroundColor: c.surface },
      ]}
    >
      <RowIcon page={item.page} />
      <Text numberOfLines={1} style={[styles.title, { color: c.text }]}>
        {item.page.title || t.untitled}
      </Text>
      {item.hasChildren && (
        <Pressable hitSlop={10} onPress={() => toggle(item.page.id)} accessibilityLabel="toggle">
          <Ionicons
            name={item.expanded ? 'chevron-down' : 'chevron-forward'}
            size={18}
            color={c.text}
          />
        </Pressable>
      )}
    </Pressable>
  );

  const initial = (workspace?.name ?? t.appName).trim().charAt(0).toUpperCase();

  return (
    <SafeAreaView edges={['top']} style={[styles.screen, { backgroundColor: c.background }]}>
      <View style={styles.top}>
        <Pressable
          onPress={chooseWorkspace}
          disabled={workspaces.length < 2}
          style={styles.workspace}
          accessibilityRole="button"
          accessibilityLabel={t.workspaces}
        >
          <View style={[styles.avatar, { backgroundColor: c.primary }]}>
            <Text style={styles.avatarText}>{workspace?.icon ?? initial}</Text>
          </View>
          <Text style={[styles.name, { color: c.text }]} numberOfLines={1}>
            {workspace?.name ?? t.appName}
          </Text>
          {workspaces.length > 1 && <Ionicons name="chevron-down" size={18} color={c.text} />}
        </Pressable>
        <Pressable
          hitSlop={10}
          onPress={() => router.push('/settings')}
          accessibilityLabel={t.settings}
        >
          <Ionicons name="settings-outline" size={26} color={c.text} />
        </Pressable>
      </View>
      {!online && <OfflineBanner />}
      <SectionList
        sections={sections}
        keyExtractor={(row) => row.page.id}
        renderItem={renderRow}
        stickySectionHeadersEnabled={false}
        renderSectionHeader={({ section }) => (
          <Text style={[styles.section, { color: c.text }]}>
            {section.key === 'shared' ? t.organize : section.title}
          </Text>
        )}
        refreshControl={
          <RefreshControl refreshing={refreshing} onRefresh={() => void load(true)} />
        }
        ListEmptyComponent={<Text style={[styles.empty, { color: c.muted }]}>{t.noPages}</Text>}
        ListHeaderComponent={
          <View>
            <Pressable
              accessibilityRole="search"
              onPress={() => router.push('/pages')}
              style={[styles.search, { backgroundColor: c.surface }]}
            >
              <Ionicons name="search-outline" size={20} color={c.muted} />
              <Text style={[styles.searchText, { color: c.muted }]}>{t.search}</Text>
            </Pressable>
            {favoritePages.length > 0 && (
              <View>
                <Text style={[styles.section, { color: c.text }]}>{t.favorites}</Text>
                <FlatList
                  horizontal
                  showsHorizontalScrollIndicator={false}
                  data={favoritePages}
                  keyExtractor={(p) => p.id}
                  contentContainerStyle={styles.recent}
                  renderItem={({ item }) => (
                    <PageCard
                      page={item}
                      width={190}
                      onPress={() => openPage(item)}
                      onLongPress={() => trash(item)}
                    />
                  )}
                />
              </View>
            )}
            {recent.length > 0 && (
              <View>
                <Text style={[styles.section, { color: c.text }]}>{t.recent}</Text>
                <FlatList
                  horizontal
                  showsHorizontalScrollIndicator={false}
                  data={recent}
                  keyExtractor={(p) => p.id}
                  contentContainerStyle={styles.recent}
                  renderItem={({ item }) => (
                    <PageCard
                      page={item}
                      width={190}
                      onPress={() => openPage(item)}
                      onLongPress={() => trash(item)}
                    />
                  )}
                />
              </View>
            )}
          </View>
        }
        ListFooterComponent={
          <View>
            <Pressable
              accessibilityRole="button"
              onPress={() => void createNote()}
              style={styles.newDoc}
            >
              <Ionicons name="add" size={22} color={c.muted} />
              <Text style={{ color: c.muted, fontSize: 17 }}>{t.newDoc}</Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              onPress={() => void createNote(undefined, 'whiteboard')}
              style={styles.newDoc}
            >
              <Ionicons name="shapes-outline" size={22} color={c.muted} />
              <Text style={{ color: c.muted, fontSize: 17 }}>{t.newWhiteboard}</Text>
            </Pressable>
          </View>
        }
      />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  top: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 10,
  },
  workspace: { flexDirection: 'row', alignItems: 'center', gap: 10, flexShrink: 1 },
  avatar: {
    width: 40,
    height: 40,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  avatarText: { color: '#fff', fontSize: 18, fontWeight: '700' },
  name: { fontSize: 20, fontWeight: '700', flexShrink: 1 },
  search: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    marginHorizontal: 16,
    marginTop: 6,
    paddingHorizontal: 14,
    paddingVertical: 12,
    borderRadius: 12,
  },
  searchText: { fontSize: 17 },
  section: {
    fontSize: 20,
    fontWeight: '700',
    paddingHorizontal: 16,
    paddingTop: 22,
    paddingBottom: 10,
  },
  recent: { paddingHorizontal: 16, gap: 12 },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingVertical: 14,
    paddingRight: 16,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  title: { flex: 1, fontSize: 18 },
  empty: { textAlign: 'center', marginTop: 48 },
  newDoc: { flexDirection: 'row', alignItems: 'center', gap: 12, padding: 16, paddingLeft: 20 },
});
