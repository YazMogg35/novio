import { Ionicons } from '@expo/vector-icons';
import type { PageSummary } from '@novio/shared';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { locale, t } from '@/lib/i18n';
import { usePalette } from '@/lib/theme';

/** Icon of a page in lists: its own emoji, else a glyph by kind (folder, database, note). */
export function RowIcon({
  page,
  size = 24,
}: {
  page: Pick<PageSummary, 'icon' | 'kind'>;
  size?: number;
}) {
  const c = usePalette();
  if (page.icon) return <Text style={{ fontSize: size - 2 }}>{page.icon}</Text>;
  const name =
    page.kind === 'folder'
      ? 'folder-outline'
      : page.kind === 'database'
        ? 'grid-outline'
        : page.kind === 'whiteboard'
          ? 'shapes-outline'
          : 'document-text-outline';
  return <Ionicons name={name} size={size} color={c.text} />;
}

const relativeDate = (iso: string) =>
  new Date(iso).toLocaleDateString(locale, { day: 'numeric', month: 'short' });

/** Card of a page (title + last update), used for the recent pages and the docs grid. */
export function PageCard({
  page,
  width,
  onPress,
  onLongPress,
}: {
  page: PageSummary;
  width?: number;
  onPress: () => void;
  onLongPress?: () => void;
}) {
  const c = usePalette();
  return (
    <Pressable
      accessibilityRole="link"
      onPress={onPress}
      onLongPress={onLongPress}
      style={({ pressed }) => [
        styles.card,
        { backgroundColor: c.card, borderColor: c.border, width },
        pressed && { opacity: 0.7 },
      ]}
    >
      <View style={styles.head}>
        <RowIcon page={page} size={20} />
        <Text numberOfLines={2} style={[styles.title, { color: c.text }]}>
          {page.title || t.untitled}
        </Text>
      </View>
      <Text style={[styles.date, { color: c.muted }]}>{relativeDate(page.updatedAt)}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  card: {
    minHeight: 130,
    borderRadius: 16,
    borderWidth: StyleSheet.hairlineWidth,
    padding: 14,
    justifyContent: 'space-between',
  },
  head: { gap: 8 },
  title: { fontSize: 18, fontWeight: '700' },
  date: { fontSize: 13 },
});
