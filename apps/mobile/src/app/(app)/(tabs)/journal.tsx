import { toDay, type JournalEntry } from '@novio/shared';
import { router } from 'expo-router';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Alert, Pressable, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { Button, OfflineBanner } from '@/components/ui';
import { locale, t } from '@/lib/i18n';
import { shiftDay, weekOf } from '@/lib/logic';
import { errorText, useAuthed } from '@/lib/session';
import { loadSettings } from '@/lib/storage';
import { usePalette } from '@/lib/theme';

const longDate = (day: string) => {
  const text = new Date(`${day}T00:00:00`).toLocaleDateString(locale, {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  });
  return text.charAt(0).toUpperCase() + text.slice(1);
};

/** Daily journal: a week at a time; opening a day creates its note when needed. */
export default function Journal() {
  const { api, cache, online, user } = useAuthed();
  const c = usePalette();
  const workspaceId = loadSettings().lastWorkspaceId;
  const today = toDay(new Date());
  const [anchor, setAnchor] = useState(today);
  const [selected, setSelected] = useState(today);
  const days = useMemo(() => weekOf(anchor), [anchor]);
  const cacheKey = `journal-${workspaceId}`;
  const [entries, setEntries] = useState<JournalEntry[]>(
    () => cache.json.get<JournalEntry[]>(cacheKey) ?? [],
  );
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!online || !workspaceId) return;
    try {
      const list = await api.journal.list(workspaceId, days[0]!, days[6]!);
      setEntries((prev) => {
        const next = [
          ...prev.filter((e) => e.date < days[0]! || e.date > days[6]!),
          ...list.entries,
        ];
        cache.json.set(cacheKey, next);
        return next;
      });
    } catch {
      /* cached entries */
    }
  }, [api, cache, cacheKey, days, online, workspaceId]);
  useEffect(() => {
    void load();
  }, [load]);

  const open = async (day: string) => {
    const existing = entries.find((e) => e.date === day);
    if (existing)
      return router.push({
        pathname: '/page/[id]',
        params: { id: existing.pageId, title: longDate(day) },
      });
    if (!online || !workspaceId) return Alert.alert(t.createOffline);
    setBusy(day);
    try {
      const entry = await api.journal.open(workspaceId, day, {
        title: longDate(day),
        templateId: user.preferences.journalTemplates?.[workspaceId] ?? null,
      });
      setEntries((prev) => [...prev, entry]);
      router.push({ pathname: '/page/[id]', params: { id: entry.pageId, title: longDate(day) } });
    } catch (err) {
      Alert.alert(errorText(err, t.error));
    } finally {
      setBusy(null);
    }
  };

  const entry = entries.find((e) => e.date === selected);
  const weekday = (day: string) =>
    new Date(`${day}T00:00:00`).toLocaleDateString(locale, { weekday: 'narrow' });
  const dayNumber = (day: string) => Number(day.slice(8, 10));
  const shift = (n: number) => {
    setAnchor(shiftDay(anchor, n));
    setSelected(shiftDay(selected, n));
  };

  return (
    <SafeAreaView edges={['top']} style={[styles.screen, { backgroundColor: c.background }]}>
      {!online && <OfflineBanner text={t.offlineCached} />}
      <View style={styles.nav}>
        <Pressable hitSlop={12} onPress={() => shift(-7)} accessibilityLabel="‹">
          <Ionicons name="chevron-back" size={22} color={c.text} />
        </Pressable>
        <Text style={[styles.month, { color: c.text }]}>
          {new Date(`${days[3]}T00:00:00`).toLocaleDateString(locale, {
            month: 'short',
            year: 'numeric',
          })}
        </Text>
        <Pressable hitSlop={12} onPress={() => shift(7)} accessibilityLabel="›">
          <Ionicons name="chevron-forward" size={22} color={c.text} />
        </Pressable>
      </View>
      <View style={[styles.week, { borderColor: c.border }]}>
        {days.map((day) => {
          const on = day === selected;
          return (
            <Pressable
              key={day}
              accessibilityRole="button"
              accessibilityLabel={longDate(day)}
              onPress={() => setSelected(day)}
              style={styles.dayCell}
            >
              <Text style={[styles.weekday, { color: c.muted }]}>{weekday(day)}</Text>
              <View style={[styles.dayBubble, on && { backgroundColor: c.primary }]}>
                <Text
                  style={[
                    styles.dayNumber,
                    { color: on ? '#fff' : day === today ? c.primary : c.text },
                  ]}
                >
                  {dayNumber(day)}
                </Text>
              </View>
              {entries.some((e) => e.date === day) && (
                <View style={[styles.dot, { backgroundColor: c.primary }]} />
              )}
            </Pressable>
          );
        })}
      </View>
      <View style={styles.body}>
        <Text style={[styles.title, { color: c.text }]}>
          {longDate(selected)}
          {selected === today ? `  ${t.today}` : ''}
        </Text>
        <View style={[styles.empty, { borderColor: c.border }]}>
          {busy === selected ? (
            <ActivityIndicator color={c.primary} />
          ) : entry ? (
            <Button title={t.journalOpen} onPress={() => void open(selected)} />
          ) : (
            <>
              <Ionicons name="calendar-outline" size={28} color={c.muted} />
              <Text style={{ color: c.muted, fontSize: 17 }}>{t.noJournal}</Text>
              <Button
                title={selected === today ? t.createJournal : t.createJournalDay}
                onPress={() => void open(selected)}
              />
            </>
          )}
        </View>
        {anchor !== today && (
          <Button
            title={t.today}
            variant="secondary"
            onPress={() => {
              setAnchor(today);
              setSelected(today);
            }}
          />
        )}
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  nav: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 20,
    paddingVertical: 14,
  },
  month: { fontSize: 18, fontWeight: '700', textTransform: 'capitalize' },
  week: {
    flexDirection: 'row',
    paddingHorizontal: 8,
    paddingBottom: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  dayCell: { flex: 1, alignItems: 'center', gap: 6 },
  weekday: { fontSize: 18 },
  dayBubble: {
    width: 44,
    height: 44,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  dayNumber: { fontSize: 20 },
  dot: { width: 5, height: 5, borderRadius: 3 },
  body: { padding: 20, gap: 20 },
  title: { fontSize: 30, fontWeight: '800' },
  empty: {
    borderWidth: 1,
    borderStyle: 'dashed',
    borderRadius: 14,
    padding: 28,
    alignItems: 'center',
    gap: 12,
  },
});
