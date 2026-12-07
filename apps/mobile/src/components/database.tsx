// Database pages in the app: list of rows (first view's filters and sorts) and row properties.
// Read-only on mobile: values are edited from the web app.
import {
  applyView,
  cellValue,
  dayOf,
  valueToText,
  type Database,
  type DbColor,
  type DbProperty,
  type DbRow,
} from '@novio/shared';
import { router } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { FlatList, Pressable, RefreshControl, StyleSheet, Text, View } from 'react-native';
import { t } from '@/lib/i18n';
import { useAuthed } from '@/lib/session';
import { usePalette } from '@/lib/theme';

const TAG_COLORS: Record<DbColor, [string, string]> = {
  gray: ['#e3e2e0', '#5a5a5a'],
  brown: ['#eee0da', '#603b2c'],
  orange: ['#fadec9', '#854c1d'],
  yellow: ['#fdecc8', '#89632a'],
  green: ['#dbeddb', '#2b593f'],
  blue: ['#d3e5ef', '#28456c'],
  purple: ['#e8deee', '#492f64'],
  pink: ['#f5e0e9', '#69314c'],
  red: ['#ffe2dd', '#6e3630'],
};

export function useDatabaseData(databaseId: string) {
  const { api, cache, online } = useAuthed();
  const [data, setData] = useState(() => cache.database.get(databaseId));
  const [refreshing, setRefreshing] = useState(false);
  const load = useCallback(async () => {
    if (!online) return;
    setRefreshing(true);
    try {
      const [schema, rows] = await Promise.all([
        api.databases.get(databaseId),
        api.databases.rows(databaseId),
      ]);
      cache.database.set(databaseId, { schema, rows });
      setData({ schema, rows });
    } catch {
      /* keep the cached copy */
    } finally {
      setRefreshing(false);
    }
  }, [api, cache, databaseId, online]);
  useEffect(() => {
    void load();
  }, [load]);
  return { data, refreshing, load };
}

function displayValue(prop: DbProperty, row: DbRow): string {
  const value = cellValue(row, prop.id, prop);
  if (value === null || prop.type === 'person') return '';
  if (prop.type === 'checkbox') return value === true ? '✓' : '';
  if (prop.type === 'date' || prop.type === 'created_time' || prop.type === 'updated_time') {
    const day = dayOf(String(value));
    return new Date(`${day}T00:00:00`).toLocaleDateString();
  }
  return valueToText(prop, value);
}

function Tag({ prop, row }: { prop: DbProperty; row: DbRow }) {
  const c = usePalette();
  const value = row.values[prop.id];
  const ids = Array.isArray(value) ? value : typeof value === 'string' ? [value] : [];
  return (
    <>
      {ids.map((id) => {
        const option = prop.options?.find((o) => o.id === id);
        if (!option) return null;
        const [bg, fg] = TAG_COLORS[option.color];
        return (
          <Text
            key={id}
            style={[
              styles.tag,
              {
                backgroundColor: c.scheme === 'light' ? bg : fg,
                color: c.scheme === 'light' ? fg : bg,
              },
            ]}
          >
            {option.name}
          </Text>
        );
      })}
    </>
  );
}

export function DatabaseRows({ databaseId }: { databaseId: string }) {
  const c = usePalette();
  const { data, refreshing, load } = useDatabaseData(databaseId);
  const schema: Database | undefined = data?.schema;
  const view = schema?.views[0];
  const rows = schema && view ? applyView(data!.rows, schema.properties, view) : (data?.rows ?? []);
  const visible = (schema?.properties ?? []).filter((p) => !view?.hiddenProperties.includes(p.id));
  return (
    <FlatList
      data={rows}
      keyExtractor={(r) => r.id}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void load()} />}
      ListEmptyComponent={<Text style={[styles.empty, { color: c.muted }]}>{t.noRows}</Text>}
      renderItem={({ item }) => (
        <Pressable
          accessibilityRole="link"
          onPress={() =>
            router.push({ pathname: '/page/[id]', params: { id: item.id, title: item.title } })
          }
          style={({ pressed }) => [
            styles.row,
            { borderColor: c.border },
            pressed && { backgroundColor: c.surface },
          ]}
        >
          <Text style={[styles.title, { color: c.text }]} numberOfLines={1}>
            {item.icon ? `${item.icon} ` : ''}
            {item.title || t.untitled}
          </Text>
          <View style={styles.meta}>
            {visible.slice(0, 4).map((p) =>
              p.type === 'select' || p.type === 'multi_select' ? (
                <Tag key={p.id} prop={p} row={item} />
              ) : displayValue(p, item) ? (
                <Text key={p.id} style={[styles.value, { color: c.muted }]} numberOfLines={1}>
                  {displayValue(p, item)}
                </Text>
              ) : null,
            )}
          </View>
        </Pressable>
      )}
    />
  );
}

/** Properties of a row, above its document. */
export function RowValues({ databaseId, rowId }: { databaseId: string; rowId: string }) {
  const { data } = useDatabaseData(databaseId);
  const row = data?.rows.find((r) => r.id === rowId);
  if (!data || !row) return null;
  return <PropertyValues properties={data.schema.properties} row={row} />;
}

/** Read-only list of the filled properties of a row or page. */
export function PropertyValues({ properties, row }: { properties: DbProperty[]; row: DbRow }) {
  const c = usePalette();
  const props = properties.filter((p) => p.type !== 'person' && cellValue(row, p.id, p) !== null);
  if (props.length === 0) return null;
  return (
    <View style={[styles.props, { borderColor: c.border }]}>
      {props.map((p) => (
        <View key={p.id} style={styles.propRow}>
          <Text style={[styles.propName, { color: c.muted }]} numberOfLines={1}>
            {p.name}
          </Text>
          <View style={styles.propValue}>
            {p.type === 'select' || p.type === 'multi_select' ? (
              <Tag prop={p} row={row} />
            ) : (
              <Text style={{ color: c.text }}>{displayValue(p, row)}</Text>
            )}
          </View>
        </View>
      ))}
    </View>
  );
}

export function OptionChip({
  name,
  color,
  onPress,
}: {
  name: string;
  color: DbColor;
  onPress?: () => void;
}) {
  const c = usePalette();
  const [bg, fg] = TAG_COLORS[color];
  return (
    <Pressable onPress={onPress} accessibilityRole={onPress ? 'link' : undefined}>
      <Text
        style={[
          styles.chip,
          {
            backgroundColor: c.scheme === 'light' ? bg : fg,
            color: c.scheme === 'light' ? fg : bg,
          },
        ]}
      >
        {name}
      </Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  row: { paddingHorizontal: 16, paddingVertical: 12, borderBottomWidth: StyleSheet.hairlineWidth },
  title: { fontSize: 16, fontWeight: '500' },
  meta: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 4 },
  value: { fontSize: 13 },
  tag: {
    fontSize: 12,
    paddingHorizontal: 6,
    paddingVertical: 1,
    borderRadius: 4,
    overflow: 'hidden',
  },
  chip: {
    fontSize: 14,
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 12,
    overflow: 'hidden',
  },
  empty: { textAlign: 'center', marginTop: 48 },
  props: {
    paddingHorizontal: 16,
    paddingVertical: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
    gap: 4,
  },
  propRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  propName: { width: 110, fontSize: 13 },
  propValue: { flex: 1, flexDirection: 'row', flexWrap: 'wrap', gap: 4 },
});
