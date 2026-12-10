// Information about a page: dates, authors, visibility, lock and the pages that mention it.
import type { Backlink, Member, Page } from '@novio/shared';
import { router, useLocalSearchParams } from 'expo-router';
import { useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { RowIcon } from '@/components/cards';
import { Centered, ErrorText, Screen } from '@/components/ui';
import { locale, t } from '@/lib/i18n';
import { errorText, useAuthed } from '@/lib/session';
import { usePalette } from '@/lib/theme';
import { withPageId } from '@/lib/route-guard';

const dateTime = (iso: string) =>
  new Date(iso).toLocaleString(locale, { dateStyle: 'medium', timeStyle: 'short' });

export default withPageId(PageInfo);

function PageInfo() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { api, online } = useAuthed();
  const c = usePalette();
  const [page, setPage] = useState<Page | null>(null);
  const [members, setMembers] = useState<Member[]>([]);
  const [backlinks, setBacklinks] = useState<Backlink[]>([]);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!online) return;
    let cancelled = false;
    void (async () => {
      try {
        const p = await api.pages.get(id);
        const [m, b] = await Promise.all([
          // Guests cannot list the members: the authors are then left out.
          api.workspaces.members(p.workspaceId).catch(() => [] as Member[]),
          api.pages.backlinks(id).catch(() => [] as Backlink[]),
        ]);
        if (cancelled) return;
        setPage(p);
        setMembers(m);
        setBacklinks(b);
      } catch (err) {
        if (!cancelled) setError(errorText(err, t.error));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [api, id, online]);

  if (!online) {
    return (
      <Screen>
        <Centered>
          <Text style={{ color: c.muted }}>{t.needsConnection}</Text>
        </Centered>
      </Screen>
    );
  }
  if (!page) {
    return (
      <Screen>
        <Centered>
          {error ? <ErrorText>{error}</ErrorText> : <ActivityIndicator color={c.primary} />}
        </Centered>
      </Screen>
    );
  }

  const nameOf = (userId: string | null) =>
    userId ? (members.find((m) => m.userId === userId)?.name ?? null) : null;
  const rows: [string, string | null][] = [
    [t.createdAt, dateTime(page.createdAt)],
    [t.createdBy, nameOf(page.createdBy)],
    [t.updatedAt, dateTime(page.updatedAt)],
    [t.lastEditedBy, nameOf(page.lastEditedBy)],
    [t.visibility, page.visibility === 'private' ? t.visibilityPrivate : t.visibilityWorkspace],
    [t.pageLocked, page.locked ? t.yes : t.no],
  ];

  return (
    <Screen>
      <ScrollView contentContainerStyle={styles.content}>
        <View style={[styles.card, { backgroundColor: c.surface }]}>
          {rows
            .filter((r): r is [string, string] => r[1] !== null)
            .map(([label, value]) => (
              <View key={label} style={styles.row}>
                <Text style={[styles.label, { color: c.muted }]}>{label}</Text>
                <Text style={[styles.value, { color: c.text }]}>{value}</Text>
              </View>
            ))}
        </View>
        <Text style={[styles.section, { color: c.muted }]}>{t.backlinks}</Text>
        <View style={[styles.card, { backgroundColor: c.surface }]}>
          {backlinks.length === 0 ? (
            <Text style={{ color: c.muted }}>{t.noBacklinks}</Text>
          ) : (
            backlinks.map((b) => (
              <Pressable
                key={b.id}
                accessibilityRole="link"
                style={styles.link}
                onPress={() => {
                  router.back();
                  router.push({ pathname: '/page/[id]', params: { id: b.id, title: b.title } });
                }}
              >
                <RowIcon page={{ icon: b.icon, kind: 'page' }} size={20} />
                <Text numberOfLines={1} style={[styles.value, { color: c.text }]}>
                  {b.title || t.untitled}
                </Text>
              </Pressable>
            ))
          )}
        </View>
      </ScrollView>
    </Screen>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, paddingBottom: 48 },
  section: { fontSize: 13, textTransform: 'uppercase', marginTop: 18, marginBottom: 8 },
  card: { borderRadius: 14, padding: 14, gap: 14 },
  row: { flexDirection: 'row', justifyContent: 'space-between', gap: 16 },
  label: { fontSize: 15 },
  value: { fontSize: 15, flexShrink: 1, textAlign: 'right' },
  link: { flexDirection: 'row', alignItems: 'center', gap: 10 },
});
