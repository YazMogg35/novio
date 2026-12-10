// Sharing a page: public link (read-only, no account), link for members, people with access.
import { Ionicons } from '@expo/vector-icons';
import type { Page, PagePermission, PagePermissionRole, PublicLink } from '@novio/shared';
import { useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Pressable,
  ScrollView,
  Share,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
} from 'react-native';
import { Button, Centered, ErrorText, Screen } from '@/components/ui';
import { t } from '@/lib/i18n';
import { pageWebUrl } from '@/lib/logic';
import { errorText, useAuthed } from '@/lib/session';
import { usePalette } from '@/lib/theme';
import { withPageId } from '@/lib/route-guard';

export default withPageId(PageShare);

function PageShare() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { api, serverUrl, online } = useAuthed();
  const c = usePalette();
  const [page, setPage] = useState<Page | null>(null);
  const [link, setLink] = useState<PublicLink | null>(null);
  const [people, setPeople] = useState<PagePermission[]>([]);
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<PagePermissionRole>('read');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    try {
      const p = await api.pages.get(id);
      setPage(p);
      const [l, perms] = await Promise.all([
        api.pages.publicLink(id).catch(() => null),
        api.pages.permissions(id).catch(() => [] as PagePermission[]),
      ]);
      setLink(l);
      setPeople(perms);
    } catch (err) {
      setError(errorText(err, t.error));
    }
  }, [api, id]);

  useEffect(() => {
    if (online) void load();
  }, [load, online]);

  const run = async (action: () => Promise<unknown>) => {
    setBusy(true);
    setError('');
    try {
      await action();
      await load();
    } catch (err) {
      setError(errorText(err, t.error));
    } finally {
      setBusy(false);
    }
  };

  const shareUrl = (url: string) => void Share.share({ url, message: url });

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

  const canEdit = page.access === 'edit';
  const invite = () => {
    const address = email.trim();
    if (!address) return;
    void run(async () => {
      const result = await api.pages.share(id, { email: address, role });
      setEmail('');
      if (result.status === 'invited' && result.inviteUrl) {
        const url = result.inviteUrl;
        Alert.alert(t.invited(address), undefined, [
          { text: t.shareInvite, onPress: () => shareUrl(url) },
          { text: 'OK', style: 'cancel' },
        ]);
      } else {
        Alert.alert(t.granted(address));
      }
    });
  };

  return (
    <Screen>
      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        <Text style={[styles.section, { color: c.muted }]}>{t.publicLink}</Text>
        <View style={[styles.card, { backgroundColor: c.surface }]}>
          <View style={styles.row}>
            <Ionicons name="globe-outline" size={22} color={c.text} />
            <Text style={[styles.rowText, { color: c.text }]}>{t.publicLink}</Text>
            <Switch
              accessibilityLabel={t.publicLink}
              value={link?.enabled ?? false}
              disabled={!canEdit || busy}
              onValueChange={(on) =>
                void run(() =>
                  on
                    ? api.pages.enablePublicLink(id, link?.includeSubpages ?? true)
                    : api.pages.disablePublicLink(id),
                )
              }
            />
          </View>
          <Text style={[styles.hint, { color: c.muted }]}>{t.publicLinkHint}</Text>
          {link?.enabled && link.url ? (
            <>
              <View style={styles.row}>
                <Text style={[styles.rowText, { color: c.text }]}>{t.includeSubpages}</Text>
                <Switch
                  accessibilityLabel={t.includeSubpages}
                  value={link.includeSubpages}
                  disabled={!canEdit || busy}
                  onValueChange={(on) => void run(() => api.pages.enablePublicLink(id, on))}
                />
              </View>
              <Text selectable numberOfLines={1} style={[styles.url, { color: c.muted }]}>
                {link.url}
              </Text>
              <Button title={t.shareLink} onPress={() => shareUrl(link.url!)} />
            </>
          ) : null}
        </View>

        <Text style={[styles.section, { color: c.muted }]}>{t.pageLink}</Text>
        <View style={[styles.card, { backgroundColor: c.surface }]}>
          <Text style={[styles.hint, { color: c.muted }]}>{t.pageLinkHint}</Text>
          <Button
            variant="secondary"
            title={t.shareLink}
            onPress={() => shareUrl(pageWebUrl(serverUrl, page))}
          />
        </View>

        <Text style={[styles.section, { color: c.muted }]}>{t.generalAccess}</Text>
        <View style={[styles.card, { backgroundColor: c.surface }]}>
          <View style={styles.row}>
            <Ionicons
              name={page.visibility === 'private' ? 'lock-closed-outline' : 'people-outline'}
              size={22}
              color={c.text}
            />
            <Text style={[styles.rowText, { color: c.text }]}>
              {page.visibility === 'private' ? t.visibilityPrivate : t.visibilityWorkspace}
            </Text>
          </View>
        </View>

        <Text style={[styles.section, { color: c.muted }]}>{t.people}</Text>
        <View style={[styles.card, { backgroundColor: c.surface }]}>
          {people.map((p) => (
            <View key={p.userId} style={styles.person}>
              <View style={[styles.avatar, { backgroundColor: c.primary }]}>
                <Text style={styles.avatarText}>{(p.name || p.email).charAt(0).toUpperCase()}</Text>
              </View>
              <View style={styles.personText}>
                <Text numberOfLines={1} style={{ color: c.text, fontSize: 16 }}>
                  {p.name || p.email}
                </Text>
                <Text numberOfLines={1} style={{ color: c.muted, fontSize: 13 }}>
                  {p.inherited ? `${p.email} · ${t.inherited}` : p.email}
                </Text>
              </View>
              {canEdit && !p.inherited ? (
                <>
                  <Pressable
                    accessibilityRole="button"
                    disabled={busy}
                    onPress={() =>
                      void run(() =>
                        api.pages.updatePermission(
                          id,
                          p.userId,
                          p.role === 'read' ? 'edit' : 'read',
                        ),
                      )
                    }
                  >
                    <Text style={{ color: c.primary, fontSize: 15 }}>
                      {p.role === 'read' ? t.canRead : t.canEdit}
                    </Text>
                  </Pressable>
                  <Pressable
                    hitSlop={8}
                    accessibilityRole="button"
                    accessibilityLabel={t.removeAccess}
                    disabled={busy}
                    onPress={() => void run(() => api.pages.removePermission(id, p.userId))}
                  >
                    <Ionicons name="close-circle-outline" size={22} color={c.muted} />
                  </Pressable>
                </>
              ) : (
                <Text style={{ color: c.muted, fontSize: 15 }}>
                  {p.role === 'read' ? t.canRead : t.canEdit}
                </Text>
              )}
            </View>
          ))}
          {canEdit ? (
            <View style={styles.invite}>
              <TextInput
                value={email}
                onChangeText={setEmail}
                placeholder={t.inviteEmail}
                placeholderTextColor={c.muted}
                accessibilityLabel={t.inviteEmail}
                keyboardType="email-address"
                autoCapitalize="none"
                autoCorrect={false}
                onSubmitEditing={invite}
                style={[styles.input, { color: c.text, borderColor: c.border }]}
              />
              <Pressable
                accessibilityRole="button"
                onPress={() => setRole(role === 'read' ? 'edit' : 'read')}
              >
                <Text style={{ color: c.primary, fontSize: 15 }}>
                  {role === 'read' ? t.canRead : t.canEdit}
                </Text>
              </Pressable>
            </View>
          ) : null}
          {canEdit ? (
            <Button title={t.invite} onPress={invite} busy={busy} disabled={!email.trim()} />
          ) : null}
        </View>
        <ErrorText>{error}</ErrorText>
      </ScrollView>
    </Screen>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, paddingBottom: 48 },
  section: { fontSize: 13, textTransform: 'uppercase', marginTop: 18, marginBottom: 8 },
  card: { borderRadius: 14, padding: 14, gap: 10 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  rowText: { flex: 1, fontSize: 16 },
  hint: { fontSize: 13 },
  url: { fontSize: 13 },
  person: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  personText: { flex: 1 },
  avatar: {
    width: 34,
    height: 34,
    borderRadius: 17,
    alignItems: 'center',
    justifyContent: 'center',
  },
  avatarText: { color: '#fff', fontWeight: '700' },
  invite: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  input: {
    flex: 1,
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 9,
    fontSize: 16,
  },
});
