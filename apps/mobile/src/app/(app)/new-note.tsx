import type { Workspace } from '@novio/shared';
import { router } from 'expo-router';
import { useShareIntentContext } from 'expo-share-intent';
import { useEffect, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Button, ErrorText, Field, OfflineBanner, Screen } from '@/components/ui';
import { t } from '@/lib/i18n';
import { noteFromShare } from '@/lib/logic';
import { errorText, useAuthed } from '@/lib/session';
import { loadSettings, saveSettings } from '@/lib/storage';
import { usePalette } from '@/lib/theme';

/** New note, typed in the app or received from the system share sheet. */
export default function NewNote() {
  const { api, cache, online } = useAuthed();
  const { hasShareIntent, shareIntent, resetShareIntent } = useShareIntentContext();
  const c = usePalette();
  const [workspaces, setWorkspaces] = useState<Workspace[]>(() =>
    (cache.workspaces.get() ?? []).filter((w) => w.role !== 'guest'),
  );
  const [workspaceId, setWorkspaceId] = useState(
    () => loadSettings().lastWorkspaceId ?? workspaces[0]?.id ?? null,
  );
  const [title, setTitle] = useState('');
  const [content, setContent] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!hasShareIntent) return;
    const note = noteFromShare(
      { text: shareIntent.text, webUrl: shareIntent.webUrl, title: shareIntent.meta?.title },
      t.sharedNote,
    );
    setTitle(note.title);
    setContent(note.markdown);
    resetShareIntent();
  }, [hasShareIntent, shareIntent, resetShareIntent]);

  useEffect(() => {
    if (!online) return;
    api.workspaces.list().then(
      (list) => {
        cache.workspaces.set(list);
        const writable = list.filter((w) => w.role !== 'guest');
        setWorkspaces(writable);
        setWorkspaceId((id) =>
          writable.some((w) => w.id === id) ? id : (writable[0]?.id ?? null),
        );
      },
      () => {},
    );
  }, [api, cache, online]);

  const create = async () => {
    if (!workspaceId) return;
    setBusy(true);
    setError('');
    try {
      const page = await api.pages.create(workspaceId, {
        title: title.trim(),
        ...(content.trim() ? { markdown: content } : {}),
      });
      saveSettings({ lastWorkspaceId: workspaceId });
      router.replace({ pathname: '/page/[id]', params: { id: page.id, title: page.title } });
    } catch (err) {
      setError(errorText(err, t.error));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Screen>
      {!online && <OfflineBanner text={t.createOffline} />}
      <ScrollView contentContainerStyle={styles.wrap} keyboardShouldPersistTaps="handled">
        {workspaces.length > 1 && (
          <View style={styles.chips}>
            {workspaces.map((w) => (
              <Pressable
                key={w.id}
                onPress={() => setWorkspaceId(w.id)}
                accessibilityState={{ selected: w.id === workspaceId }}
                style={[styles.chip, { borderColor: w.id === workspaceId ? c.primary : c.border }]}
              >
                <Text style={{ color: w.id === workspaceId ? c.primary : c.text }}>
                  {`${w.icon ?? ''} ${w.name}`.trim()}
                </Text>
              </Pressable>
            ))}
          </View>
        )}
        <Field label={t.title} value={title} onChangeText={setTitle} placeholder={t.untitled} />
        <Field
          label={t.content}
          value={content}
          onChangeText={setContent}
          multiline
          textAlignVertical="top"
          style={styles.content}
        />
        <Button
          title={t.create}
          onPress={() => void create()}
          busy={busy}
          disabled={!online || !workspaceId}
        />
        <ErrorText>{error}</ErrorText>
      </ScrollView>
    </Screen>
  );
}

const styles = StyleSheet.create({
  wrap: { padding: 16 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 14 },
  chip: { borderWidth: 1, borderRadius: 16, paddingHorizontal: 12, paddingVertical: 6 },
  content: { minHeight: 180 },
});
